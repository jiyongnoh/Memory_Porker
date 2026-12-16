import { randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { compare, deal, handNames, score } from './poker.js';

const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createGameServer({
  countdown = 3_000, memorize = 20_000, cover = 400, choose = 60_000, reconnect = 30_000,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));
  const http = createServer(app);
  const io = new Server(http, { maxHttpBufferSize: 4096 });
  const rooms = new Map();

  function getCode() {
    let code;
    do {
      code = Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join('');
    } while (rooms.has(code));
    return code;
  }

  function publish(room) {
    const { code, phase, round, deadline, duration, players, cards, result } = room;
    const now = Date.now();
    const state = {
      code, phase, round, deadline, duration, now, result,
      board: phase === 'memorize' && now < deadline ? cards.board : null,
      shared: ['choose', 'result'].includes(phase) ? cards.shared : null,
      players: players.map(({ socket, locked, rematch }) => ({
        online: Boolean(socket), locked, rematch,
      })),
    };
    for (const [you, player] of players.entries()) {
      player.socket?.emit('room:state', { ...state, you, selection: player.pick });
    }
  }

  function phase(room, name, duration, next) {
    clearTimeout(room.timer);
    room.phase = name;
    room.duration = duration;
    room.deadline = duration ? Date.now() + duration : null;
    room.timer = duration ? setTimeout(() => next(room), duration) : null;
    publish(room);
  }

  function start(room) {
    room.round++;
    room.cards = deal();
    room.result = null;
    for (const player of room.players) {
      player.pick = [];
      player.locked = false;
      player.rematch = false;
    }
    phase(room, 'countdown', countdown, current => {
      phase(current, 'memorize', memorize, live => {
        phase(live, 'cover', cover, hidden => phase(hidden, 'choose', choose, finish));
      });
    });
  }

  function finish(room) {
    const hands = room.players.map(({ pick }) => {
      const cards = pick.map(index => room.cards.board[index]);
      const value = score([...cards, ...room.cards.shared]);
      const name = value[0] === 8 && value[1] === 14 ? '로열 플러시' : handNames[value[0]];
      return { pick, cards, name, value };
    });
    const [first, second] = hands;
    const order = compare(first.value, second.value);
    const winner = order === 0 ? null : order > 0 ? 0 : 1;
    room.result = { hands, winner, revealedAt: Date.now(), timeout: room.players.some(player => !player.locked) };
    phase(room, 'result');
  }

  function bind(socket, room, player) {
    clearTimeout(player.expiry);
    player.socket = socket;
    socket.data.room = room;
    socket.data.player = player;
    socket.emit('room:session', { code: room.code, token: player.token });
  }

  function enter(socket, room) {
    const player = { token: randomUUID(), socket: null, pick: [], locked: false, rematch: false };
    room.players.push(player);
    bind(socket, room, player);
    if (room.players.length === 2 && room.players.every(member => member.socket)) start(room);
    else publish(room);
  }

  function close(room, initiator) {
    if (!rooms.delete(room.code)) return;
    clearTimeout(room.timer);
    for (const player of room.players) {
      clearTimeout(player.expiry);
      if (!player.socket) continue;
      delete player.socket.data.room;
      delete player.socket.data.player;
      player.socket.emit('room:closed', {
        reason: player === initiator ? 'left' : 'opponent_left',
        message: player === initiator ? '' : '상대가 방을 나갔어요.',
      });
    }
  }

  io.on('connection', socket => {
    socket.on('room:create', () => {
      if (socket.data.room) return;
      const code = getCode();
      const room = { code, players: [], phase: 'waiting', round: 0, deadline: null, result: null };
      rooms.set(code, room);
      enter(socket, room);
    });

    socket.on('room:join', code => {
      if (socket.data.room) return;
      const room = typeof code === 'string' ? rooms.get(code.trim().toUpperCase()) : null;
      if (!room) return socket.emit('room:error', '방을 찾을 수 없어요. 코드를 확인해 주세요.');
      if (room.players.length === 2) return socket.emit('room:error', '이미 두 사람이 입장한 방이에요.');
      enter(socket, room);
    });

    socket.on('room:resume', session => {
      if (socket.data.room) return;
      const room = rooms.get(session?.code);
      const player = room?.players.find(member => member.token === session?.token);
      if (!player || player.socket) {
        return socket.emit('room:closed', { message: '이전 방에 다시 연결할 수 없어요.' });
      }
      bind(socket, room, player);
      if (room.players.length === 2 && room.players.every(member => member.socket) &&
          (room.phase === 'waiting' || room.phase === 'result' && room.players.every(member => member.rematch))) {
        start(room);
      } else {
        publish(room);
      }
    });

    function chooseCards(payload, lock, acknowledge = () => {}) {
      if (typeof acknowledge !== 'function') return;
      const { room, player } = socket.data;
      if (room?.phase !== 'choose' || payload?.round !== room.round || Date.now() >= room.deadline) {
        return acknowledge({ error: '카드 선택 시간이 끝났어요.' });
      }
      if (player.locked) return acknowledge({ ok: true });
      const { pick } = payload;
      if (!Array.isArray(pick) || pick.length > 2 || lock && pick.length !== 2 ||
          new Set(pick).size !== pick.length ||
          !pick.every(index => Number.isInteger(index) && index >= 0 && index < 16)) {
        return acknowledge({ error: '서로 다른 카드 두 장까지 선택할 수 있어요.' });
      }
      player.pick = pick;
      acknowledge({ ok: true });
      if (!lock) return;
      player.locked = true;
      if (room.players.every(member => member.locked)) finish(room);
      else publish(room);
    }

    socket.on('hand:pick', payload => chooseCards(payload, false));
    socket.on('hand:lock', (payload, acknowledge) => chooseCards(payload, true, acknowledge));

    socket.on('match:rematch', payload => {
      const { room, player } = socket.data;
      if (room?.phase !== 'result' || payload?.round !== room.round ||
          typeof payload.agree !== 'boolean') return;
      player.rematch = payload.agree;
      if (room.players.every(member => member.rematch && member.socket)) start(room);
      else publish(room);
    });

    socket.on('room:leave', () => {
      if (socket.data.room) close(socket.data.room, socket.data.player);
    });

    socket.on('disconnect', () => {
      const { room, player } = socket.data;
      if (!room || player.socket !== socket) return;
      player.socket = null;
      player.expiry = setTimeout(() => close(room, player), reconnect);
      publish(room);
    });
  });

  http.on('close', () => {
    for (const room of rooms.values()) {
      clearTimeout(room.timer);
      for (const player of room.players) clearTimeout(player.expiry);
    }
  });

  return { http, io };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  const { http } = createGameServer();
  http.listen(port, '0.0.0.0', () => console.log(`Memory Poker listening on ${port}`));
}
