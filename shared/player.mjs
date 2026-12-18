// The shared player's rules, used by the server (backend/src/services/playerService.js) and the browser demo
// (frontend/src/demo): the timeline (position + time since updatedAt while playing), starting a video, what comes
// after one ends (repeat one / all, the queue).
// An item is a YouTube video (videoId) or an uploaded track (audio: the file's address, trackId, seconds: the whole
// file's length). Either can be trimmed: start and end, in seconds of the whole; only what differs from the whole is
// kept. position and duration are the trimmed part's: 0 is its start.
const REPEAT_MODES = ['off', 'one', 'all'];

// Two players side by side, each with its own track, queue, repeat and volume (0–100, the same on every device):
// music, and ambience below it — quieter and repeating unless changed. event: how its state is announced
const DECKS = {
  music: { event: 'player:state', repeat: 'off', volume: 100 },
  ambience: { event: 'ambience:state', repeat: 'one', volume: 50 },
};
const deckOf = (name) => (Object.hasOwn(DECKS, name) ? name : 'music');
// a volume as asked → 0–100, or null
const cleanVolume = (v) => (typeof v === 'number' && v >= 0 && v <= 100 ? Math.round(v) : null);

const defaultState = (deck = 'music') => ({
  current: null,      // { sessionId, title, duration, ...source }
  playing: false,
  position: 0,        // seconds at updatedAt
  updatedAt: Date.now(),
  repeat: DECKS[deck].repeat,
  volume: DECKS[deck].volume,
  queue: [],          // [{ id, title, ...source }]
  saved: []           // [{ id, name, videoId, title }]
});

// 12 hex characters (Web Crypto: in browsers and in Node)
const newId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');

// Accepts watch/short/embed/live/youtu.be links or a bare 11-character id
function parseVideoId(input) {
  const value = String(input || '').trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  let url;
  try {
    url = new URL(value.startsWith('http') ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1);
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ||
      url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/)?.[1];
  }
  return id && /^[\w-]{11}$/.test(id.slice(0, 11)) ? id.slice(0, 11) : null;
}

function currentPosition(state, now = Date.now()) {
  if (!state.current) return 0;
  const position = state.position + (state.playing ? (now - state.updatedAt) / 1000 : 0);
  const duration = state.current.duration;
  return Math.max(0, duration ? Math.min(position, duration) : position);
}

const SOURCE = ['videoId', 'audio', 'trackId', 'seconds', 'start', 'end'];
const sourceOf = (item) => Object.fromEntries(SOURCE.filter((k) => item[k] != null).map((k) => [k, item[k]]));

// { start, end } as asked → what to keep ({}: the whole), or null when it makes no sense. seconds: the whole's length,
// if known
const MIN_PART = 1;
function cleanTrim({ start, end } = {}, seconds) {
  const number = (v) => (v == null || v === '' ? null : Math.round(Number(v) * 100) / 100);
  const from = number(start) ?? 0;
  let to = number(end);
  if (!Number.isFinite(from) || from < 0 || (to !== null && !Number.isFinite(to))) return null;
  if (seconds && to !== null && to >= seconds - 0.05) to = null;
  const stop = to ?? seconds ?? Infinity;
  if (stop - from < MIN_PART && (from > 0 || to !== null)) return null;
  return { ...(from > 0 ? { start: from } : {}), ...(to !== null ? { end: to } : {}) };
}

// the whole's length is known (an upload: from the start; YouTube: once a player tells it) → the part's duration
function setLength(state, seconds) {
  const c = state.current;
  if (!c || c.duration) return;
  const part = Math.min(c.end ?? seconds, seconds) - (c.start ?? 0);
  if (part > 0) c.duration = part;
  else { delete c.start; delete c.end; c.duration = seconds; } // a trim beyond the video: the whole
}

// a moment for the slowest device to reach the end; none where the end was chosen — what follows is cut off
const endGrace = (state) => (state.current?.end ? 0 : 750);

function startVideo(state, item) {
  state.current = { sessionId: newId(), title: item.title, duration: null, ...sourceOf(item) };
  if (item.seconds) setLength(state, item.seconds);
  state.playing = true;
  state.position = 0;
  state.updatedAt = Date.now();
}

// Called when the current video reaches its end
function advance(state) {
  if (!state.current) return;
  if (state.repeat === 'one') {
    startVideo(state, state.current);
    return;
  }
  const finished = state.current;
  const next = state.queue.shift();
  if (state.repeat === 'all') {
    state.queue.push({ id: newId(), title: finished.title, ...sourceOf(finished) });
  }
  if (next) {
    startVideo(state, next);
  } else if (state.repeat === 'all') {
    startVideo(state, state.queue.shift());
  } else {
    // Nothing left: stay on the finished video, paused at the start
    state.playing = false;
    state.position = 0;
    state.updatedAt = Date.now();
  }
}

export { REPEAT_MODES, DECKS, deckOf, cleanVolume, defaultState, newId, parseVideoId, currentPosition, cleanTrim, setLength, endGrace, startVideo, advance };
