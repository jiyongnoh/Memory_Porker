import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../server.js';
import { compare, deal, decide, score } from '../poker.js';

const cards = (ranks, suits) => ranks.map((rank, i) => ({ rank, suit: suits[i] }));

test('scores wheel straights, ranked pairs, kickers, and incomplete hands', () => {
  assert.deepEqual(score(cards([14, 2, 3, 4, 5], '♣♣♣♣♣')), [8, 5]);
  assert.deepEqual(score(cards([14, 14, 10, 10, 2], '♣♦♣♦♣')), [2, 14, 10, 2]);
  assert.deepEqual(score(cards([14, 14, 14, 10, 10], '♣♦♠♦♣')), [6, 14, 10]);
  assert.deepEqual(score(cards([6, 7, 8, 9], '♣♣♣♣')), [0, 9, 8, 7, 6]);
  assert.deepEqual(score(cards([8, 8, 8], '♣♥♠')), [3, 8]);
  assert.equal(compare([1, 8, 14], [1, 8, 14, 3]), -1);
  assert.equal(compare([2, 14, 2], [2, 13, 10, 9]), 1);
  const { board, shared } = deal();
  assert.equal(new Set([...board, ...shared].map(card => card.rank + card.suit)).size, 19);
});

test('identifies the first decisive rank and its role in the hand', () => {
  const comparisons = [
    [[1, 12, 10, 8, 2], [1, 11, 14, 8, 2], '페어', [12, 11], 0],
    [[1, 8, 14, 9, 3], [1, 8, 14, 10, 3], '두 번째 키커', [9, 10], 1],
    [[2, 14, 6, 9], [2, 14, 7, 9], '낮은 페어', [6, 7], 1],
    [[6, 12, 7], [6, 12, 6], '페어', [7, 6], 0],
    [[5, 14, 12, 8, 6, 2], [5, 14, 12, 9, 6, 2], '세 번째 플러시 카드', [8, 9], 1],
    [[8, 14], [8, 13], '스트레이트 플러시의 끝 카드', [14, 13], 0],
    [[4, 5], [4, 6], '스트레이트의 끝 카드', [5, 6], 1],
    [[7, 6, 13], [7, 6], '키커', [13, null], 0],
  ];
  for (const [a, b, field, ranks, winner] of comparisons) {
    assert.deepEqual(decide(a, b), { winner, tieBreak: { field, ranks } });
  }
  assert.deepEqual(decide([2, 7, 6, 9], [1, 14, 12, 10, 9]), { winner: 0, tieBreak: null });
  assert.deepEqual(decide([4, 5], [4, 5]), { winner: null, tieBreak: null });
});

function observe(socket) {
  const sessions = [];
  const states = [];
  socket.on('room:session', session => sessions.push(session));
  socket.on('room:state', state => states.push(state));
  return { socket, states, sessions };
}

async function nextState(client, predicate) {
  const known = client.states.findLast(predicate);
  if (known) return known;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      client.socket.off('room:state', onState);
      reject(new Error('Expected room state did not arrive'));
    }, 2_000);

    function onState(state) {
      if (!predicate(state)) return;
      clearTimeout(timeout);
      client.socket.off('room:state', onState);
      resolve(state);
    }
    client.socket.on('room:state', onState);
  });
}

test('room lifecycle, hidden hands, partial submissions, and mutual rematches', async context => {
  const { http, io } = createGameServer({ countdown: 90, memorize: 150, cover: 60, choose: 380, reconnect: 500 });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const clients = [];
  context.after(async () => {
    for (const client of clients) client.socket.disconnect();
    await io.close();
  });

  async function joinServer() {
    const socket = connect(`http://127.0.0.1:${http.address().port}`, { transports: ['websocket'] });
    const client = observe(socket);
    clients.push(client);
    await once(socket, 'connect');
    return client;
  }

  const [host, guest, stranger] = await Promise.all([joinServer(), joinServer(), joinServer()]);
  const missing = once(stranger.socket, 'room:error');
  stranger.socket.emit('room:join', 'AAAAAA');
  assert.match((await missing)[0], /찾을 수 없어요/);

  host.socket.emit('room:create');
  const { code } = await nextState(host, state => state.phase === 'waiting');
  guest.socket.emit('room:join', code);
  const countdown = await nextState(host, state => state.phase === 'countdown');
  assert.equal(countdown.board, null);
  assert.equal(countdown.shared, null);
  const full = once(stranger.socket, 'room:error');
  stranger.socket.emit('room:join', code);
  assert.match((await full)[0], /두 사람이 입장/);

  const [hostBoard, guestBoard] = await Promise.all([host, guest].map(client =>
    nextState(client, state => state.phase === 'memorize')));
  assert.deepEqual(hostBoard.board, guestBoard.board);
  assert.equal(hostBoard.duration, 150);
  assert.equal(hostBoard.shared, null);
  const covered = await nextState(host, state => state.phase === 'cover');
  assert.equal(covered.board, null);
  assert.equal(covered.shared, null);
  assert.ok(covered.now >= hostBoard.deadline);
  const [hostChoose, guestChoose] = await Promise.all([host, guest].map(client =>
    nextState(client, state => state.phase === 'choose')));
  assert.equal(hostChoose.board, null);
  assert.ok(hostChoose.now >= covered.deadline);
  assert.deepEqual(hostChoose.shared, guestChoose.shared);

  host.socket.emit('hand:pick', { round: 1, pick: [0] });
  const invalid = await guest.socket.emitWithAck('hand:lock', { round: 1, pick: [0, 0] });
  assert.match(invalid.error, /서로 다른/);
  const [hostResult, guestResult] = await Promise.all([host, guest].map(client =>
    nextState(client, state => state.phase === 'result' && state.round === 1)));
  assert.deepEqual(hostResult.result, guestResult.result);
  assert.ok(hostResult.result.revealedAt >= hostChoose.deadline);
  assert.equal(hostResult.result.timeout, true);
  assert.deepEqual(hostResult.result.hands.map(hand => hand.pick), [[0], []]);

  host.socket.emit('match:rematch', { round: 1, agree: true });
  await nextState(guest, state => state.phase === 'result' && state.players[0].rematch);
  assert.equal(guest.states.at(-1).round, 1);
  guest.socket.emit('match:rematch', { round: 1, agree: true });
  await nextState(guest, state => state.phase === 'countdown' && state.round === 2);

  guest.socket.disconnect();
  await nextState(host, state => state.round === 2 && !state.players[1].online);
  const resumed = await joinServer();
  resumed.socket.emit('room:resume', guest.sessions[0]);
  await nextState(resumed, state => state.round === 2 && state.you === 1 && state.players[1].online);

  await Promise.all([host, resumed].map(client =>
    nextState(client, state => state.round === 2 && state.phase === 'choose')));
  assert.deepEqual(await host.socket.emitWithAck('hand:lock', { round: 2, pick: [0, 1] }), { ok: true });
  const hidden = await nextState(resumed, state => state.round === 2 && state.phase === 'choose' && state.players[0].locked);
  assert.deepEqual(hidden.selection, []);
  assert.equal(hidden.board, null);
  assert.equal(hidden.result, null);
  assert.deepEqual(await resumed.socket.emitWithAck('hand:lock', { round: 2, pick: [0, 1] }), { ok: true });
  const tie = await nextState(host, state => state.round === 2 && state.phase === 'result');
  assert.equal(tie.result.winner, null);
  assert.equal(tie.result.tieBreak, null);
  assert.equal(tie.result.timeout, false);

  const closed = once(resumed.socket, 'room:closed');
  host.socket.emit('room:leave');
  const [departure] = await closed;
  assert.equal(departure.reason, 'opponent_left');
  assert.match(departure.message, /나갔어요/);
});
