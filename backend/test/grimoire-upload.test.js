// Uploads go into the Grimoire's image library (routes/images.js): with this server's media key, in no campaign,
// players only; this library keeps an entry, the display gets the files through this server (routes/adenaiMedia.js),
// deleting the entry leaves the picture in the Grimoire — here against a stand-in Grimoire
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const sharp = require('sharp');
const { startServer } = require('./helpers');

const received = [];
const grimoire = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1');
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers['x-media-key'] !== 'test-media-key') return json(401, { error: 'Login required' });
    if (req.method === 'POST' && req.url === '/api/media/upload') {
      received.push({ credits: /name="credits"\r\n\r\n([^\r]*)/.exec(body)?.[1], filename: /filename="([^"]*)"/.exec(body)?.[1], hasPng: body.includes('PNG') });
      const size = (n, w) => ({ file: `g1-${n}.webp`, url: `https://grimoire.example/api/media/files/g1-${n}.webp`, width: w, height: Math.round(w * 0.75) });
      return json(201, { images: [{ id: 'g1', open: false, credits: 'Uploaded via the OBS controller', sizes: { thumbnail: size('thumb', 150), small: size('small', 300), large: size('large', 1200) } }] });
    }
    if (req.method === 'GET' && /^\/api\/media\/files\/g1-[a-z]+\.webp$/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end('webp-bytes'); }
    return json(404, { error: 'Not found' });
  });
});

let server;
test.before(async () => {
  await new Promise((r) => grimoire.listen(0, r));
  server = await startServer({ GRIMOIRE_URL: `http://127.0.0.1:${grimoire.address().port}` });
});
test.after(async () => { await server.stop(); grimoire.close(); });

test('an upload goes to the Grimoire: in no campaign, with credits; listed here, shown through this server; deleting the entry leaves it there', async () => {
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#7a3' } }).png().toBuffer();
  const form = new FormData();
  form.append('image', new Blob([png], { type: 'image/png' }), 'Tavern brawl.png');
  const up = await server.api('POST', '/images/upload', form);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.deepEqual(received, [{ credits: 'Uploaded via the OBS controller', filename: 'Tavern brawl.png', hasPng: true }]);

  const image = up.body.data;
  assert.equal(image.type, 'grimoire');
  assert.equal(image.grimoireId, 'g1');
  assert.equal(image.originalName, 'Tavern brawl.png');
  assert.equal(image.url, `${server.url}/api/adenai-media/g1-large.webp`);
  assert.equal(image.thumbnailUrl, `${server.url}/api/adenai-media/g1-small.webp`);
  // in this library → in use: the display gets it without a token
  assert.ok((await server.api('GET', '/images')).body.data.images.some((i) => i.id === image.id));
  const shown = await fetch(image.url);
  assert.equal(shown.status, 200);
  assert.equal(await shown.text(), 'webp-bytes');
  // nothing stored only here
  const fs = require('fs');
  assert.deepEqual(fs.readdirSync(server.uploadsDir), []);

  // the entry deleted: gone from this library — the Grimoire is not asked to delete anything
  const before = received.length;
  assert.equal((await server.api('DELETE', `/images/${image.id}`)).status, 200);
  assert.ok(!(await server.api('GET', '/images')).body.data.images.some((i) => i.id === image.id));
  assert.equal(received.length, before);
});
