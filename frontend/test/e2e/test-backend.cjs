// The server for the browser tests: backend/src/server.js on port 3113 with its own data and uploads in a fresh
// folder (never the live ones), seeded with a library of six small coloured images, and a stand-in Grimoire for
// uploads (port 3114). Admin key: test-key.
const fs = require('fs')
const os = require('os')
const path = require('path')
const sharp = require('../../../backend/node_modules/sharp')

const PORT = 3113
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-e2e-'))
const dataDir = path.join(dir, 'data')
const uploadsDir = path.join(dir, 'uploads')
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(uploadsDir, { recursive: true })

const COLOURS = ['#c0392b', '#2980b9', '#27ae60', '#8e44ad', '#f39c12', '#16a085']

;(async () => {
  const images = []
  for (const [i, colour] of COLOURS.entries()) {
    const filename = `fixture-${i + 1}.png`
    await sharp({ create: { width: 640, height: 360, channels: 3, background: colour } }).png().toFile(path.join(uploadsDir, filename))
    images.push({
      id: 1000 + i, filename, originalName: `Fixture ${i + 1}`, mimeType: 'image/png', width: 640, height: 360,
      url: `http://localhost:${PORT}/uploads/${filename}`, thumbnailUrl: `http://localhost:${PORT}/uploads/${filename}`,
      createdAt: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
    })
  }
  fs.writeFileSync(path.join(dataDir, 'images.json'), JSON.stringify(images, null, 2))
  fs.writeFileSync(path.join(dataDir, 'slots.json'), '{}')
  fs.writeFileSync(path.join(dataDir, 'scenes.json'), '[]')

  // a stand-in Grimoire (never the real one): it takes uploads with the media key — each becomes a picture whose
  // files are the upload's bytes — and serves the files with the key
  const GRIMOIRE_PORT = PORT + 1
  const uploaded = new Map() // file name → bytes
  let n = 0
  await new Promise((resolve) => require('http').createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
      if (req.headers['x-media-key'] !== 'test-media-key') return json(401, { error: 'Login required' })
      if (req.method === 'POST' && req.url === '/api/media/upload') {
        const raw = Buffer.concat(chunks)
        const start = raw.indexOf('\r\n\r\n', raw.indexOf('filename=')) + 4
        const end = raw.indexOf(Buffer.from('\r\n--'), start)
        const id = `g${++n}`
        const size = (k, w) => { const file = `${id}-${k}.png`; uploaded.set(file, raw.subarray(start, end)); return { file, width: w, height: Math.round(w * 0.5625) } }
        return json(201, { images: [{ id, open: false, sizes: { thumbnail: size('thumb', 150), small: size('small', 300), large: size('large', 1200) } }] })
      }
      const m = /^\/api\/media\/files\/([\w-]+\.png)$/.exec(req.url)
      if (req.method === 'GET' && m && uploaded.has(m[1])) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(uploaded.get(m[1])) }
      if (req.method === 'GET' && req.url === '/api/media') return json(200, { images: [], projects: [] })
      return json(404, { error: 'Not found' })
    })
  }).listen(GRIMOIRE_PORT, '127.0.0.1', resolve))

  Object.assign(process.env, {
    PORT: String(PORT), OBS_DATA_DIR: dataDir, OBS_UPLOADS_DIR: uploadsDir, ADMIN_API_KEY: 'test-key',
    API_BASE_URL: `http://localhost:${PORT}`, ALLOWED_ORIGINS: 'http://localhost:4192',
    GRIMOIRE_URL: `http://127.0.0.1:${GRIMOIRE_PORT}`, ADENAI_MEDIA_KEY: 'test-media-key',
  })
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0) })
  require('../../../backend/src/server.js')
})()
