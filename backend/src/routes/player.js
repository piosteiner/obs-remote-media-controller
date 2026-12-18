const express = require('express');
const router = express.Router();
const player = require('../services/playerService');
const library = require('../services/musicLibrary');
const uploads = require('../services/musicUploads');
const { hasKey } = require('../middleware/auth');
const wrapAsyncRoutes = require('../middleware/asyncRoutes');

const badRequest = (res, message) =>
  res.status(400).json({ success: false, error: { message } });
const notFound = (res, message) =>
  res.status(404).json({ success: false, error: { message } });

// Resolve { url | videoId, title?, start?, end? } into a video item, fetching the title if needed — or { trackId },
// an uploaded track, with the trim it has
async function resolveItem(body) {
  if (body.trackId) return uploads.item(String(body.trackId));
  const videoId = player.parseVideoId(body.url || body.videoId);
  if (!videoId) throw Object.assign(new Error('Not a valid YouTube link'), { status: 400 });
  const trim = player.cleanTrim(body);
  if (!trim) throw Object.assign(new Error(uploads.BAD_TRIM), { status: 400 });
  const info = await player.fetchInfo(videoId);
  return { videoId, title: (body.title || '').trim() || info.title, channel: info.channel, ...trim };
}

const send = (res, { state }) => res.json({ success: true, data: state });

// What can be done with a player — the same for both
function playback(deck) {
  const router = express.Router();

  // Current state (public, so anyone can follow along)
  router.get('/', async (req, res) => {
    res.json({ success: true, data: await deck.getState() });
  });

  // Play a link now (replaces the current video; the queue is kept)
  router.post('/load', async (req, res) => {
    const video = await resolveItem(req.body);
    send(res, await deck.update((s) => player.startVideo(s, video)));
  });

  router.post('/play', async (req, res) => {
    send(res, await deck.update((s) => {
      if (!s.current) return;
      s.position = player.currentPosition(s);
      // Pressing play on a finished video starts it over
      if (s.current.duration && s.position >= s.current.duration - 0.5) s.position = 0;
      s.playing = true;
      s.updatedAt = Date.now();
    }));
  });

  router.post('/pause', async (req, res) => {
    send(res, await deck.update((s) => {
      if (!s.current) return;
      s.position = player.currentPosition(s);
      s.playing = false;
      s.updatedAt = Date.now();
    }));
  });

  router.post('/seek', async (req, res) => {
    const position = Number(req.body.position);
    if (!Number.isFinite(position) || position < 0) return badRequest(res, 'Invalid position');
    send(res, await deck.update((s) => {
      if (!s.current) return;
      s.position = s.current.duration ? Math.min(position, s.current.duration) : position;
      s.updatedAt = Date.now();
    }));
  });

  // Skip to the next queued video (repeat-one does not apply to a manual skip)
  router.post('/next', async (req, res) => {
    send(res, await deck.update((s) => {
      const repeat = s.repeat;
      if (repeat === 'one') s.repeat = 'off';
      player.advance(s);
      s.repeat = repeat;
    }));
  });

  router.post('/stop', async (req, res) => {
    send(res, await deck.update((s) => {
      s.current = null;
      s.playing = false;
      s.position = 0;
      s.updatedAt = Date.now();
    }));
  });

  router.put('/repeat', async (req, res) => {
    const { mode } = req.body;
    if (!player.REPEAT_MODES.includes(mode)) return badRequest(res, 'Repeat must be off, one or all');
    send(res, await deck.update((s) => { s.repeat = mode; }));
  });

  // Its volume on every device, 0–100
  router.put('/volume', async (req, res) => {
    const volume = player.cleanVolume(req.body.volume);
    if (volume === null) return badRequest(res, 'Volume must be 0 to 100');
    send(res, await deck.update((s) => { s.volume = volume; }));
  });

  // Queue
  router.post('/queue', async (req, res) => {
    const video = await resolveItem(req.body);
    send(res, await deck.update((s) => {
      // With nothing playing, a queued video starts right away
      if (!s.current) player.startVideo(s, video);
      else s.queue.push({ id: player.newId(), ...video });
    }));
  });

  router.post('/queue/:id/play', async (req, res) => {
    const { state, result } = await deck.update((s) => {
      const index = s.queue.findIndex(item => item.id === req.params.id);
      if (index === -1) return false;
      player.startVideo(s, s.queue.splice(index, 1)[0]);
      return true;
    });
    if (!result) return notFound(res, 'Queue item not found');
    send(res, { state });
  });

  router.post('/queue/:id/move', async (req, res) => {
    const offset = req.body.direction === 'up' ? -1 : 1;
    send(res, await deck.update((s) => {
      const index = s.queue.findIndex(item => item.id === req.params.id);
      const target = index + offset;
      if (index === -1 || target < 0 || target >= s.queue.length) return;
      [s.queue[index], s.queue[target]] = [s.queue[target], s.queue[index]];
    }));
  });

  router.delete('/queue/:id', async (req, res) => {
    send(res, await deck.update((s) => {
      s.queue = s.queue.filter(item => item.id !== req.params.id);
    }));
  });

  router.delete('/queue', async (req, res) => {
    send(res, await deck.update((s) => { s.queue = []; }));
  });

  return wrapAsyncRoutes(router);
}

router.use('/ambience', playback(player.decks.ambience));
router.use('/', playback(player.decks.music));

// The library: the Grimoire's music section (services/musicLibrary.js) — read, saved to, changed, deleted
const libraryError = (res, err) => res.status(err.status || 502).json({ success: false, error: { message: err.message } });

router.get('/library', async (req, res) => {
  try { res.json({ success: true, data: await library.list({ fresh: req.query.fresh === '1', withUploads: hasKey(req) }) }); } catch (err) { libraryError(res, err); }
});

router.post('/saved', async (req, res) => {
  const video = await resolveItem({ ...req.body, trackId: undefined });
  try { res.status(201).json({ success: true, data: await library.save(video, req.body) }); } catch (err) { libraryError(res, err); }
});

router.put('/saved/:id', async (req, res) => {
  try { res.json({ success: true, data: await library.update(req.params.id, req.body) }); } catch (err) { libraryError(res, err); }
});

router.delete('/saved/:id', async (req, res) => {
  try { await library.remove(req.params.id); } catch (err) { return libraryError(res, err); }
  // an uploaded track's file is gone with it: out of the queue, and stopped if it plays
  if (uploads.isUpload(req.params.id)) {
    for (const deck of Object.values(player.decks)) {
      await deck.update((s) => {
        s.queue = s.queue.filter((item) => item.trackId !== req.params.id);
        if (s.current?.trackId !== req.params.id) return;
        Object.assign(s, { current: null, playing: false, position: 0, updatedAt: Date.now() });
      });
    }
  }
  res.json({ success: true });
});

// A music file, or a video whose sound is taken out (services/musicUploads.js): into the library
router.post('/uploads', uploads.receive, async (req, res) => {
  if (!req.file) return badRequest(res, 'No file uploaded');
  res.status(201).json({ success: true, data: await library.upload(req.file, req.body) });
});

module.exports = router;
