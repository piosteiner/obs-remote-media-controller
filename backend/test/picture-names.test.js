// One name for a picture here and in the Grimoire (services/pictureNames.js): what is renamed there comes to the
// library, quick images, rotations and scenes; a rename here goes there first — against a stand-in Grimoire
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { startServer } = require('./helpers');

const titles = { g1: 'Barnabaix', g2: '', g3: 'a21778fa82ebac76003964458679d700', g4: 'Moon Garden' };
const puts = [];
let away = false;
const grimoire = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers['x-media-key'] !== 'test-media-key') return json(401, { error: 'Login required' });
    if (away) return json(503, { error: 'away' });
    if (req.method === 'GET' && req.url === '/api/media') return json(200, { images: Object.entries(titles).map(([id, title]) => ({ id, title })) });
    const id = /^\/api\/media\/(\w+)$/.exec(req.url)?.[1];
    if (req.method === 'PUT' && id in titles) { const b = JSON.parse(body); puts.push([id, b]); titles[id] = b.title; return json(200, { image: { id, title: b.title } }); }
    return json(404, { error: 'Not found' });
  });
});

let server;
const url = (id) => `http://localhost/obs/api/adenai-media/${id}-large.webp`;
const names = async () => Object.fromEntries((await server.api('GET', '/images')).body.data.images.map((i) => [i.id, i.originalName]));
const slot = async () => (await server.api('GET', '/slots/1')).body.data;
test.before(async () => {
  await new Promise((r) => grimoire.listen(0, r));
  server = await startServer({ GRIMOIRE_URL: `http://127.0.0.1:${grimoire.address().port}` });
  // from before the server's next look at the names (it looks at most every 10 s when the library is listed)
  fs.writeFileSync(path.join(server.dataDir, 'images.json'), JSON.stringify([
    { id: 1, originalName: 'Glauxus', url: 'http://localhost/obs/uploads/old.webp', type: 'uploaded', grimoireId: 'g1' },
    { id: 2, originalName: 'IMG_0932.jpeg', url: url('g2'), type: 'grimoire', grimoireId: 'g2' },
    { id: 3, originalName: 'Magda', url: 'http://localhost/obs/uploads/magda.webp', type: 'uploaded', grimoireId: 'g3' },
    { id: 4, originalName: 'Only a link', url: 'https://example.com/x.png', type: 'url' },
  ]));
  const item = (u, imageId, name) => ({ url: u, imageId, thumbnailUrl: null, name });
  await server.api('PUT', '/slots/1', { imageUrl: url('g4'), imageId: null });
  await server.api('PUT', '/slots/1', { quick: [item('http://localhost/obs/uploads/old.webp', 1, 'Glauxus'), item(url('g4'), null, 'Old garden'), item('https://example.com/x.png', 4, 'Only a link')],
    rotation: { active: true, intervalSec: 10, items: [item(url('g4'), null, 'Old garden'), item('http://localhost/obs/uploads/old.webp', 1, 'Glauxus')] } });
  await server.api('POST', '/scenes', { name: 'Session', slots: { 1: { quick: [item(url('g4'), null, 'Old garden')] } } });
  await new Promise((r) => setTimeout(r, 10500));
});
test.after(async () => { await server.stop(); grimoire.close(); });

test('the names of the Grimoire come here: library, quick images, rotation and scenes; a running rotation goes on', async () => {
  const before = await slot();
  // no name there, or one that says nothing (a file's hash): the one here stays; a link only: its own
  assert.deepEqual(await names(), { 1: 'Barnabaix', 2: 'IMG_0932.jpeg', 3: 'Magda', 4: 'Only a link' });
  const after = await slot();
  assert.deepEqual(after.quick.slice(0, 3).map((q) => q.name), ['Barnabaix', 'Moon Garden', 'Only a link']);
  assert.deepEqual(after.rotation.items.map((q) => q.name), ['Moon Garden', 'Barnabaix']);
  assert.deepEqual([after.rotation.startedAt, after.imageUrl, after.updatedAt], [before.rotation.startedAt, before.imageUrl, before.updatedAt]);
  assert.equal((await server.api('GET', '/scenes')).body.data.scenes[0].slots[1].quick[0].name, 'Moon Garden');
});

test('renamed here: in the Grimoire too (only the name is sent), and on the quick images', async () => {
  const r = await server.api('PUT', '/images/1', { originalName: ' Barnabaix the Elder ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.originalName, 'Barnabaix the Elder');
  assert.deepEqual(puts, [['g1', { title: 'Barnabaix the Elder' }]]);
  assert.equal((await slot()).quick[0].name, 'Barnabaix the Elder');
  // a link only: a name here, nothing sent
  assert.equal((await server.api('PUT', '/images/4', { originalName: 'A link' })).status, 200);
  assert.equal(puts.length, 1);
  assert.equal((await server.api('PUT', '/images/99', { originalName: 'x' })).status, 404);
});

test('the Grimoire away: not renamed, and it says so; the library is listed all the same', async () => {
  away = true;
  const r = await server.api('PUT', '/images/1', { originalName: 'Lost' });
  assert.equal(r.status, 502);
  assert.match(r.body.error.message, /^Not renamed/);
  assert.equal((await names())[1], 'Barnabaix the Elder');
  away = false;
});
