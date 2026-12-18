// The two players (shared/player.mjs DECKS): music and ambience side by side, each with its own track, queue and volume
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');
const { startServer } = require('./helpers');

let server;
test.before(async () => { server = await startServer(); });
test.after(() => server.stop());
const get = async (p) => (await server.api('GET', p, null, { key: null })).body.data;

test('both play at once and neither changes the other', async () => {
  await server.api('POST', '/player/load', { url: 'abcdefghijk', title: 'Song' });
  await server.api('POST', '/player/ambience/load', { url: 'zyxwvutsrqp', title: 'Rain' });
  await server.api('POST', '/player/ambience/queue', { url: 'zyxwvutsrqq', title: 'Wind' });
  let [m, a] = [await get('/player'), await get('/player/ambience')];
  assert.deepEqual([m.current.title, m.playing, m.queue.length, m.repeat, m.volume], ['Song', true, 0, 'off', 100]);
  assert.deepEqual([a.current.title, a.playing, a.queue.length, a.repeat, a.volume], ['Rain', true, 1, 'one', 50]);
  await server.api('POST', '/player/pause');
  await server.api('PUT', '/player/ambience/volume', { volume: 30 });
  [m, a] = [await get('/player'), await get('/player/ambience')];
  assert.deepEqual([m.playing, m.volume, a.playing, a.volume], [false, 100, true, 30]);
  for (const volume of [-1, 101, 'x', null]) assert.equal((await server.api('PUT', '/player/volume', { volume })).status, 400);
  assert.equal((await server.api('POST', '/player/ambience/stop', null, { key: null })).status, 401);
  assert.equal((await server.api('POST', '/player/ambience/load', { url: 'nothing' })).status, 400); // answered, not a crash
});

test('over the socket: both states on connecting, a duration for the right one', async () => {
  const socket = io(server.url);
  try {
    const states = {};
    await Promise.all(['player:state', 'ambience:state'].map((e) => new Promise((r) => socket.once(e, (s) => { states[e] = s; r(); }))));
    assert.deepEqual([states['player:state'].current.title, states['ambience:state'].current.title], ['Song', 'Rain']);
    const next = new Promise((r) => socket.once('ambience:state', r));
    socket.emit('player:duration', { sessionId: states['ambience:state'].current.sessionId, duration: 600, deck: 'ambience' });
    assert.equal((await next).current.duration, 600);
    assert.equal((await get('/player')).current.duration, null);
  } finally { socket.disconnect(); }
});

test('a player saved before there were volumes plays at full', async () => {
  const f = path.join(server.dataDir, 'player.json');
  const { volume, ...old } = JSON.parse(fs.readFileSync(f));
  fs.writeFileSync(f, JSON.stringify(old));
  assert.equal((await get('/player')).volume, 100);
});
