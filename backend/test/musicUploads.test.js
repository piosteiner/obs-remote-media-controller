// Uploaded music (services/musicUploads.js): files made with ffmpeg here, sent to a server of its own — the sound
// taken out of a video, what can't be used refused, trimming, playing, deleting. And trims of the Grimoire's links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer } = require('./helpers');
const { cleanTrim, startVideo, setLength, advance, defaultState } = require('../../shared/player.mjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-music-'));
const make = (name, ...args) => { const f = path.join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, f]); return f; };
const tone = (seconds) => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`];
const picture = (seconds) => ['-f', 'lavfi', '-i', `color=c=red:s=64x64:d=${seconds}`];

const entry = { slug: 'tavern', name: 'Tavern', createdAt: '2026-11-20T10:00:00Z', data: { youtube: 'https://www.youtube.com/watch?v=abcdefghijk' } };
let away = false;
const grimoire = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (away) return json(500, { error: 'away' });
    if (req.url === '/api/kinds') return json(200, { kinds: { music: { fields: [{ key: 'sound', options: ['Music'] }] } } });
    if (req.url === '/api/music') return json(200, { entries: [entry] });
    if (req.method === 'PUT') Object.assign(entry, { name: JSON.parse(body).name });
    return json(200, { entry });
  });
});

let server;
test.before(async () => {
  await new Promise((r) => grimoire.listen(0, r));
  server = await startServer({ GRIMOIRE_URL: `http://127.0.0.1:${grimoire.address().port}`, MAX_MUSIC_SIZE: '3000000' });
});
test.after(async () => { await server.stop(); grimoire.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const send = (file, { name, as = path.basename(file), key } = {}) => {
  const form = new FormData();
  if (name) form.append('name', name);
  form.append('file', new Blob([fs.readFileSync(file)]), as);
  return server.api('POST', '/player/uploads', form, key === undefined ? {} : { key });
};
const library = async (opts) => (await server.api('GET', '/player/library?fresh=1', null, opts)).body.data;
async function settled(id) {
  for (let i = 0; i < 100; i++) {
    const t = (await library()).tracks.find((x) => x.id === id);
    if (t.status !== 'processing') return t;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('never ready');
}

test('a video: only its sound is kept, as .m4a, with its length and waveform; for key holders only', async () => {
  const video = make('Märchenwald.mkv', ...picture(6), ...tone(6), '-c:v', 'mpeg4', '-c:a', 'flac');
  const r = await send(video);
  assert.equal(r.status, 201);
  assert.equal(r.body.data.status, 'processing');
  assert.equal(r.body.data.name, 'Märchenwald');
  const t = await settled(r.body.data.id);
  assert.equal(t.status, 'ready');
  assert.ok(Math.abs(t.seconds - 6) < 0.2, `${t.seconds}`);
  assert.equal(t.peaks.length, 300);
  assert.equal(Math.max(...t.peaks), 100);
  const file = path.join(server.uploadsDir, 'music', `${t.id}.m4a`);
  const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]).toString().trim();
  assert.equal(streams, 'aac');
  const part = await fetch(t.audio, { headers: { Range: 'bytes=0-9' } });
  assert.equal(part.status, 206); // seeking needs ranges
  assert.deepEqual(fs.readdirSync(path.join(server.dataDir, 'music-tmp')), []); // the video is gone
  assert.deepEqual((await library({ key: null })).tracks.map((x) => x.id), ['tavern']);
});

test('a music file: title and artist from its tags; a name given wins', async () => {
  const song = make('01.mp3', ...tone(3), '-metadata', 'title=Old Road', '-metadata', 'artist=The Bards');
  const t = await settled((await send(song)).body.data.id);
  assert.deepEqual([t.name, t.channel], ['Old Road', 'The Bards']);
  const named = await settled((await send(song, { name: 'Mine' })).body.data.id);
  assert.equal(named.name, 'Mine');
});

test('refused: no key, no sound, not media, a playlist posing as music, too large', async () => {
  const silent = make('silent.mp4', ...picture(2), '-c:v', 'mpeg4');
  assert.equal((await send(silent, { key: null })).status, 401);
  const t = await settled((await send(silent)).body.data.id);
  assert.deepEqual([t.status, t.error], ['failed', 'There is no sound in this file']);
  const secret = make('secret.wav', ...tone(2));
  for (const [name, text] of [['text.mp3', 'not music'], ['list.mp3', `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile://${secret}\n#EXT-X-ENDLIST\n`], ['concat.mp3', `ffconcat version 1.0\nfile ${secret}\n`]]) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, text);
    const x = await settled((await send(f)).body.data.id);
    assert.equal(x.status, 'failed', name);
    assert.equal((await server.api('POST', '/player/load', { trackId: x.id })).status, 409);
  }
  const large = path.join(dir, 'large.wav');
  fs.writeFileSync(large, Buffer.alloc(3000001));
  assert.equal((await send(large)).status, 413);
  assert.deepEqual(fs.readdirSync(path.join(server.dataDir, 'music-tmp')), []);
});

test('trimmed, played, queued and deleted', async () => {
  const id = (await settled((await send(make('long.wav', ...tone(10)))).body.data.id)).id;
  for (const trim of [{ start: 5, end: 5.5 }, { start: -1 }, { start: 20 }, { start: 'x' }]) assert.equal((await server.api('PUT', `/player/saved/${id}`, trim)).status, 400);
  const changed = await server.api('PUT', `/player/saved/${id}`, { name: 'Long', start: 2, end: 8.5, sound: 'Music' });
  assert.deepEqual([changed.body.data.start, changed.body.data.end, changed.body.data.sound], [2, 8.5, 'Music']);
  const { current } = (await server.api('POST', '/player/load', { trackId: id })).body.data;
  assert.deepEqual([current.title, current.start, current.end, current.duration], ['Long', 2, 8.5, 6.5]);
  const { queue } = (await server.api('POST', '/player/queue', { trackId: id })).body.data;
  assert.equal(queue[0].trackId, id);
  const whole = await server.api('PUT', `/player/saved/${id}`, { start: null, end: null });
  assert.equal('start' in whole.body.data || 'end' in whole.body.data, false);
  assert.equal((await server.api('DELETE', `/player/saved/${id}`)).status, 200);
  const state = (await server.api('GET', '/player')).body.data;
  assert.deepEqual([state.current, state.queue], [null, []]);
  assert.equal(fs.existsSync(path.join(server.uploadsDir, 'music', `${id}.m4a`)), false);
  assert.equal((await server.api('POST', '/player/load', { trackId: id })).status, 404);
});

test('the trim of a Grimoire link is kept here; the Grimoire away: the uploads are still there', async () => {
  await server.api('PUT', '/player/saved/tavern', { name: 'Tavern', start: 12, end: 90 });
  const find = async () => (await library()).tracks.find((t) => t.id === 'tavern');
  assert.deepEqual([(await find()).start, (await find()).end], [12, 90]);
  await server.api('PUT', '/player/saved/tavern', { name: 'Inn' }); // a change of something else keeps it
  assert.deepEqual([(await find()).name, (await find()).start], ['Inn', 12]);
  away = true;
  const r = await library();
  away = false;
  assert.ok(r.warning && r.tracks.length && r.tracks.every((t) => t.upload));
});

test('the rules: lengths of trimmed videos, repeats keep the trim', () => {
  assert.deepEqual(cleanTrim({ start: 0, end: 10 }, 10), {});
  assert.deepEqual(cleanTrim({ start: 3 }), { start: 3 });
  const s = { ...defaultState(), repeat: 'one' };
  startVideo(s, { videoId: 'a', title: 'A', start: 10, end: 40 });
  assert.equal(s.current.duration, null);
  setLength(s, 100);
  assert.equal(s.current.duration, 30);
  advance(s);
  assert.deepEqual([s.current.start, s.current.end], [10, 40]);
  s.repeat = 'all';
  advance(s);
  assert.equal(s.current.start, 10);
  startVideo(s, { videoId: 'b', title: 'B', start: 50 });
  setLength(s, 20); // shorter than the trim: the whole
  assert.deepEqual([s.current.duration, s.current.start], [20, undefined]);
});
