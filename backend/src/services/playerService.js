const path = require('path');
const storage = require('./storage');
// the rules (timeline, queue, repeat) are shared with the browser demo
const { REPEAT_MODES, DECKS, deckOf, cleanVolume, defaultState, newId, parseVideoId, currentPosition, cleanTrim, setLength, endGrace, startVideo, advance } = require('../../../shared/player.mjs');

// Shared player (YouTube and uploaded tracks). The server owns the timeline: clients play
// `current` at position + (now - updatedAt) while `playing`, so every
// device (and late joiners) land on the same spot. The server also advances
// the queue when a video ends, so it works with any number of open clients.
// There are two (DECKS in the shared rules): music and ambience, played at the same time.

let io = null;

// Title and channel via YouTube oEmbed (no API key needed); the title falls back to the id
async function fetchInfo(videoId) {
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (!response.ok) return { title: videoId };
    const data = await response.json();
    return { title: data.title || videoId, channel: data.author_name || undefined };
  } catch {
    return { title: videoId };
  }
}

// the saved links are the Grimoire's now (services/musicLibrary.js); an old list in the file is not sent
const publicState = ({ saved, ...state }) => ({ volume: 100, ...state, serverTime: Date.now() });

function makeDeck(name, file) {
  const playerFile = path.join(storage.dataDir, file);
  const { event } = DECKS[name];
  let endTimer = null;

  function scheduleEnd(state) {
    clearTimeout(endTimer);
    if (!state.playing || !state.current?.duration) return;
    const remainingMs = (state.current.duration - currentPosition(state)) * 1000;
    const sessionId = state.current.sessionId;
    endTimer = setTimeout(() => {
      update((s) => {
        if (s.current?.sessionId === sessionId && s.playing) advance(s);
      }).catch((error) => console.error('Player advance failed:', error));
    }, Math.max(0, remainingMs) + endGrace(state));
  }

  // Serialized read-modify-write of the player state, then broadcast it
  async function update(fn) {
    let result;
    const state = await storage.update(playerFile, defaultState(name), async (s) => {
      result = await fn(s);
      return s;
    });
    const snapshot = JSON.parse(JSON.stringify(state));
    scheduleEnd(snapshot);
    if (io) io.emit(event, publicState(snapshot));
    return { state: publicState(snapshot), result };
  }

  const getState = async () => publicState(await storage.readJson(playerFile, defaultState(name)));

  return { event, update, getState, resume: () => getState().then(scheduleEnd) };
}

const decks = { music: makeDeck('music', 'player.json'), ambience: makeDeck('ambience', 'player-ambience.json') };

function init(socketServer) {
  io = socketServer;

  io.on('connection', (socket) => {
    // New clients start from the current state
    for (const deck of Object.values(decks)) {
      deck.getState()
        .then((state) => socket.emit(deck.event, state))
        .catch((error) => console.error('Failed to send player state:', error));
    }

    // Clients estimate their clock offset to the server with this
    socket.on('player:time', (ack) => {
      if (typeof ack === 'function') ack(Date.now());
    });

    // Any client may report the duration once the YouTube player knows it;
    // only the first sane value per video session is kept
    socket.on('player:duration', ({ sessionId, duration, deck } = {}) => {
      if (!(duration > 0 && duration < 24 * 3600)) return;
      decks[deckOf(deck)].update((s) => {
        if (s.current?.sessionId === sessionId) setLength(s, duration);
      }).catch((error) => console.error('Player duration update failed:', error));
    });
  });

  // Resume the end timers after a restart
  for (const deck of Object.values(decks)) deck.resume().catch((error) => console.error('Failed to read player state:', error));
}

module.exports = {
  REPEAT_MODES,
  parseVideoId,
  fetchInfo,
  currentPosition,
  cleanTrim,
  startVideo,
  advance,
  cleanVolume,
  decks,
  init,
  newId
};
