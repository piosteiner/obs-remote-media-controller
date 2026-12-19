// One name for a picture in every place (2026-12-19): it belongs to the picture in the Grimoire's image library.
// Renamed there or in a campaign's CMS, the name comes here — to this library, the quick images, rotations and scenes
// (syncNames: at start, every 2 minutes and when the library is listed); renamed here, it goes there (rename).
// Which picture an entry is: its grimoireId, or the address of the file (/api/adenai-media/<id>-large.webp). Entries
// without one (a link only kept as a link) have a name of their own.
const storage = require('./storage');

const GRIMOIRE = (process.env.GRIMOIRE_URL || 'https://grimoire.piogino.ch').replace(/\/+$/, '');
const headers = () => ({ 'X-Media-Key': process.env.ADENAI_MEDIA_KEY || '' });
const FRESH_MS = 10 * 1000;

const idInUrl = (url) => /\/adenai-media\/([a-z0-9]+)-[a-z]+\.\w+$/.exec(url || '')?.[1] || null;
const pictureOf = (image) => image?.grimoireId || idInUrl(image?.url);
// names that say nothing (many old pictures there are named by their file's hash) do not replace one here
const MEANINGLESS = /^([0-9a-f]{12,}|unnamed|(img|image|dsc|pxl|photo)[_ -]?\d+)(\.\w+)?$/i;

let renames = 0; // names asked for before a rename are old after it

async function fetchNames() {
  const r = await fetch(`${GRIMOIRE}/api/media`, { headers: headers(), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`the Grimoire answered ${r.status}`);
  return new Map((await r.json()).images.filter((i) => i.title && !MEANINGLESS.test(i.title.trim())).map((i) => [i.id, i.title]));
}

// the names put into a list of library entries / into slots; how many changed
function nameImages(images, names) {
  let n = 0;
  for (const image of images) {
    const name = names.get(pictureOf(image));
    if (name && image.originalName !== name) { image.originalName = name; n += 1; }
  }
  return n;
}
// byImage: library entry id → picture id (a quick image from this library)
function nameSlot(slot, names, byImage) {
  let n = 0;
  for (const item of [...(slot?.quick || []), ...(slot?.rotation?.items || [])]) {
    const name = item && names.get(idInUrl(item.url) || byImage.get(item.imageId));
    if (name && item.name !== name) { item.name = name; n += 1; }
  }
  return n;
}

// read first, and written only when a name differs
async function applyNames(names, io) {
  const images = await storage.getImages();
  const byImage = new Map(images.map((i) => [i.id, pictureOf(i)]).filter(([, id]) => id));
  let changed = 0;
  if (nameImages(images, names)) changed += await storage.update(storage.imagesFile, [], (now) => nameImages(now, names));
  for (const [id, slot] of Object.entries(await storage.getSlots())) {
    if (!nameSlot(slot, names, byImage)) continue;
    const saved = await storage.updateSlot(id, (now) => { changed += nameSlot(now, names, byImage); return now; });
    io?.emit('slot:updated', { slot: id, ...saved, timestamp: saved.updatedAt || new Date().toISOString() });
  }
  const nameScenes = (scenes) => scenes.reduce((n, s) => n + Object.values(s.slots || {}).reduce((m, slot) => m + nameSlot(slot, names, byImage), 0), 0);
  if (nameScenes(await storage.getScenes())) changed += await storage.update(storage.scenesFile, [], nameScenes);
  return changed;
}

let io = null;
let running = null;
let syncedAt = 0;
async function run() {
  const before = renames;
  const names = await fetchNames();
  if (before !== renames) return; // renamed here meanwhile: the next one brings it
  const n = await applyNames(names, io);
  if (n) console.log(`🏷️  ${n} picture names brought in step with the Grimoire`);
}
// one at a time; never throws (the Grimoire away: the names stay as they are)
function syncNames() {
  running ||= run().catch((e) => console.error('Picture names not in step with the Grimoire:', e.message))
    .finally(() => { running = null; syncedAt = Date.now(); });
  return running;
}
// before the library is listed: in step, unless just done — waiting 3 s at most
async function inStep() {
  if (Date.now() - syncedAt < FRESH_MS) return;
  await Promise.race([syncNames(), new Promise((r) => setTimeout(r, 3000))]);
}

// an entry renamed here: in the Grimoire first (false: it is no picture of the Grimoire's), then everywhere here
async function rename(image, title) {
  const id = pictureOf(image);
  if (!id) return false;
  renames += 1;
  try {
    const r = await fetch(`${GRIMOIRE}/api/media/${id}`, {
      method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ title }), signal: AbortSignal.timeout(15000),
    }).catch(() => { throw Object.assign(new Error('the Grimoire can\'t be reached'), { status: 502 }); });
    if (r.status === 404) return false; // deleted there: only a name here
    if (!r.ok) throw Object.assign(new Error(`the Grimoire answered ${r.status}`), { status: 502 });
  } finally { renames += 1; }
  await applyNames(new Map([[id, title]]), io);
  return true;
}

function init(socketServer) {
  io = socketServer;
  syncNames();
  setInterval(syncNames, 2 * 60 * 1000).unref();
}

module.exports = { init, inStep, rename };
