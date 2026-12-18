// Uploaded music for the player: a music file, or a video whose sound is taken out (ffmpeg). Kept on this server:
// uploads/music/<id>.m4a and data/music.json — { tracks, trims }, trims being those of the Grimoire's links by slug
// (services/musicLibrary.js). Every track becomes AAC in an .m4a, which all browsers (iPads too) play and seek well.
// Trimming cuts nothing: start and end are kept beside the file, so a trim can be changed or undone.
const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const { spawn } = require('child_process');
const multer = require('multer');
const storage = require('./storage');
const { cleanTrim } = require('../../../shared/player.mjs');

const file = path.join(storage.dataDir, 'music.json');
const musicDir = path.join(process.env.OBS_UPLOADS_DIR || path.join(__dirname, '../../uploads'), 'music');
const tmpDir = path.join(storage.dataDir, 'music-tmp'); // arriving files: not served
const MAX_BYTES = parseInt(process.env.MAX_MUSIC_SIZE) || 1024 * 1024 * 1024; // 1 GB, also in nginx
const CONVERT_TIMEOUT_MS = 30 * 60 * 1000;
const PEAKS = 300; // bars of the waveform
const BAD_TRIM = 'The end must be at least a second after the start, and both inside the track';

const bad = (status, message) => Object.assign(new Error(message), { status });
const empty = () => ({ tracks: [], trims: {} });
const read = () => storage.readJson(file, empty());
const change = (fn) => storage.update(file, empty(), fn);
const isUpload = (id) => /^up-[0-9a-f]{16}$/.test(id);
const get = async (id) => (isUpload(id) ? (await read()).tracks.find((t) => t.id === id) : undefined);
const fileOf = (id) => path.join(musicDir, `${id}.m4a`);
const urlOf = (id) => `${process.env.API_BASE_URL || 'https://api.piogino.ch/obs'}/uploads/music/${id}.m4a`;

// a stored track → a track of the player's library
const view = (t) => ({
  id: t.id, upload: true, status: t.status, error: t.error, name: t.name, title: t.name, videoId: null,
  sound: t.sound || null, settings: t.settings || [], moods: t.moods || [], length: null, channel: t.channel || null, addedAt: t.addedAt,
  ...(t.status === 'ready' ? { audio: urlOf(t.id), seconds: t.seconds, peaks: t.peaks } : {}),
  start: t.start, end: t.end,
});

const texts = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const details = (body) => ({
  ...('sound' in body ? { sound: typeof body.sound === 'string' ? body.sound : null } : {}),
  ...('settings' in body ? { settings: texts(body.settings) } : {}),
  ...('moods' in body ? { moods: texts(body.moods) } : {}),
});

// ---- receiving -----------------------------------------------------------------------------------------------------
const single = multer({
  storage: multer.diskStorage({
    destination: tmpDir,
    filename: (req, f, cb) => {
      const name = crypto.randomBytes(16).toString('hex');
      req.on('aborted', () => fs.rm(path.join(tmpDir, name), { force: true }).catch(() => {}));
      cb(null, name);
    },
  }),
  limits: { fileSize: MAX_BYTES, files: 1 },
}).single('file');
const receive = (req, res, next) => single(req, res, (err) => {
  if (!err) return next();
  next(err.code === 'LIMIT_FILE_SIZE' ? bad(413, `The file is too large (at most ${Math.round(MAX_BYTES / 1024 / 1024)} MB)`) : err instanceof multer.MulterError ? bad(400, err.message) : err);
});

// ---- the sound out of the file -------------------------------------------------------------------------------------
// only real media containers, read from the file itself: a playlist posing as music can't make ffmpeg open other
// files or addresses
const INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,mp3,wav,w64,flac,ogg,aac,avi,asf,aiff,caf,mpegts,mpeg,flv,amr,ape,wv,ac3,eac3'];

function run(command, args, onData) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: CONVERT_TIMEOUT_MS, killSignal: 'SIGKILL' });
    let out = '';
    let err = '';
    child.stdout.on('data', onData || ((d) => { out += d; }));
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} (${code}): ${err.trim()}`))));
  });
}

const probe = async (input) => JSON.parse(await run('ffprobe', ['-v', 'error', ...INPUT, '-show_entries',
  'format=duration:format_tags=title,artist:stream=codec_type,codec_name,profile,channels,sample_rate', '-of', 'json', input]));

// the loudest moment of each bar, 0–100
async function waveform(input, seconds) {
  const RATE = 4000;
  const peaks = new Array(PEAKS).fill(0);
  const perBar = Math.max(1, (seconds * RATE) / PEAKS);
  let n = 0;
  let rest = Buffer.alloc(0);
  await run('ffmpeg', ['-nostdin', '-v', 'error', ...INPUT, '-i', input, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], (d) => {
    const data = rest.length ? Buffer.concat([rest, d]) : d;
    const whole = data.length - (data.length % 2);
    for (let i = 0; i < whole; i += 2, n++) {
      const bar = Math.min(PEAKS - 1, Math.floor(n / perBar));
      const v = Math.abs(data.readInt16LE(i));
      if (v > peaks[bar]) peaks[bar] = v;
    }
    rest = data.subarray(whole);
  });
  const top = Math.max(...peaks, 1);
  return peaks.map((p) => Math.round((p / top) * 100));
}

async function extract(input, output) {
  const info = await probe(input).catch((error) => { console.error(error.message); throw bad(400, 'Not a music or video file that can be read'); });
  const sound = (info.streams || []).find((s) => s.codec_type === 'audio');
  if (!sound) throw bad(400, 'There is no sound in this file');
  await fs.mkdir(musicDir, { recursive: true });
  const convert = (codec) => run('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...INPUT, '-i', input, '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
    ...codec, '-movflags', '+faststart', '-f', 'ipod', output]);
  const encode = ['-c:a', 'aac', '-b:a', '192k', '-ac', '2', ...(Number(sound.sample_rate) > 48000 ? ['-ar', '48000'] : [])];
  // already stereo AAC (most videos, .m4a): taken as it is, without loss
  const asIs = sound.codec_name === 'aac' && sound.profile === 'LC' && sound.channels <= 2;
  if (asIs) await convert(['-c:a', 'copy']).catch(() => convert(encode));
  else await convert(encode);
  const seconds = Number((await probe(output)).format?.duration);
  if (!(seconds > 0)) throw bad(400, 'There is no sound in this file');
  return { seconds: Math.round(seconds * 100) / 100, peaks: await waveform(output, seconds), tags: info.format?.tags || {} };
}

// one at a time: the server has other work
let queue = Promise.resolve();
function prepare(id, input, named, done) {
  queue = queue.then(async () => {
    let result;
    try {
      if (!(await get(id))) return; // deleted while waiting
      const { seconds, peaks, tags } = await extract(input, fileOf(id));
      const tag = (k) => Object.entries(tags).find(([key]) => key.toLowerCase() === k)?.[1]?.trim();
      result = { status: 'ready', seconds, peaks, channel: tag('artist') || null, tagTitle: tag('title') };
    } catch (error) {
      if (!error.status) console.error('Uploaded music could not be converted:', error.message);
      result = { status: 'failed', error: error.status ? error.message : 'The sound could not be taken out of this file' };
    } finally {
      await fs.rm(input, { force: true }).catch(() => {});
    }
    const kept = await change(({ tracks }) => {
      const t = tracks.find((x) => x.id === id);
      if (!t) return false;
      const { tagTitle, ...rest } = result;
      // the file's own title, unless a name was given or chosen meanwhile
      if (tagTitle && !named && t.name === t.fileName) t.name = tagTitle;
      Object.assign(t, rest);
      return true;
    });
    if (!kept || result.status === 'failed') await fs.rm(fileOf(id), { force: true });
    if (kept) done();
  }).catch((error) => console.error('Uploaded music failed:', error));
}

// ---- tracks --------------------------------------------------------------------------------------------------------
async function add(upload, body = {}, done = () => {}) {
  // multer reads the file name as latin1; browsers send UTF-8
  const original = Buffer.from(upload.originalname, 'latin1').toString('utf8');
  const fileName = path.parse(original).name.trim() || 'Untitled';
  const given = typeof body.name === 'string' ? body.name.trim() : '';
  const track = { id: `up-${crypto.randomBytes(8).toString('hex')}`, name: given || fileName, fileName, status: 'processing', addedAt: new Date().toISOString() };
  await change(({ tracks }) => { tracks.push(track); });
  prepare(track.id, upload.path, !!given, done);
  return view(track);
}

const update = (id, body) => change(({ tracks }) => {
  const t = tracks.find((x) => x.id === id);
  if (!t) throw bad(404, 'Track not found');
  const name = String(body.name ?? t.name).trim();
  if (!name) throw bad(400, 'Name is required');
  if ('start' in body || 'end' in body) {
    const trim = cleanTrim({ start: t.start, end: t.end, ...body }, t.seconds);
    if (!trim) throw bad(400, BAD_TRIM);
    delete t.start;
    delete t.end;
    Object.assign(t, trim);
  }
  Object.assign(t, { name }, details(body));
  return view(t);
});

async function remove(id) {
  await change((data) => { data.tracks = data.tracks.filter((t) => t.id !== id); });
  await fs.rm(fileOf(id), { force: true });
}

// the trim of a link in the Grimoire's section, by slug; trim undefined: as it was → all trims
const setTrim = async (oldSlug, slug, trim) => {
  if (trim === undefined && oldSlug === slug) return (await read()).trims;
  return change(({ trims }) => {
    const next = trim ?? trims[oldSlug] ?? {};
    delete trims[oldSlug];
    if (Object.keys(next).length) trims[slug] = next;
    return trims;
  });
};

// a track as the player plays it
async function item(id) {
  const t = await get(id);
  if (!t) throw bad(404, 'Track not found');
  if (t.status !== 'ready') throw bad(409, t.status === 'failed' ? t.error : 'This track is still being prepared');
  return { trackId: id, title: t.name, audio: urlOf(id), seconds: t.seconds, ...(t.start ? { start: t.start } : {}), ...(t.end ? { end: t.end } : {}) };
}

// after a start: what was being prepared is lost (its upload was temporary)
async function init() {
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
  if (!(await read()).tracks.some((t) => t.status === 'processing')) return;
  await change(({ tracks }) => {
    for (const t of tracks) if (t.status === 'processing') Object.assign(t, { status: 'failed', error: 'The server restarted while preparing this — please upload it again' });
  });
}

module.exports = { read, get, view, isUpload, receive, add, update, remove, setTrim, item, init, BAD_TRIM };
