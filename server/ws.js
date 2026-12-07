import { WebSocket, WebSocketServer } from 'ws';
import { HOST_COOKIE_NAME, parseCookies } from './auth.js';
import { viewFor } from './views.js';

export const WS_MAX_PAYLOAD = 64 * 1024; // 64 KB
const GUESS_RATE_WINDOW_MS = 1000;
const GUESS_RATE_MAX = 5;

const HOST_ACTIONS = new Set(['host:start', 'host:reveal', 'host:next']);

function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function sendError(ws, code, message) {
  sendJson(ws, { t: 'error', code, message });
}

export function attachWebSocketHub({ server, rooms, auth, clock }) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: WS_MAX_PAYLOAD,
  });

  /** @type {Map<string, Set<object>>} roomId -> Set<meta> */
  const roomSockets = new Map();

  function getSocketSet(roomId) {
    let set = roomSockets.get(roomId);
    if (!set) {
      set = new Set();
      roomSockets.set(roomId, set);
    }
    return set;
  }

  function broadcastState(room, excludeMeta = null) {
    const set = roomSockets.get(room.id);
    if (!set || set.size === 0) return;
    for (const meta of set) {
      if (meta === excludeMeta) continue;
      sendJson(meta.ws, {
        t: 'state',
        state: viewFor(room, meta.role, meta.playerId),
      });
    }
  }

  function broadcastAll(room, payload, excludeMeta = null) {
    const set = roomSockets.get(room.id);
    if (!set || set.size === 0) return;
    for (const meta of set) {
      if (meta === excludeMeta) continue;
      sendJson(meta.ws, payload);
    }
  }

  function bindRoomEvents(room) {
    room.onEvent = (event) => {
      if (event.type === 'tick') {
        broadcastAll(room, {
          t: 'round:tick',
          remainingMs: event.remainingMs,
          serverNow: event.serverNow,
        });
      } else if (event.type === 'hint') {
        broadcastAll(room, {
          t: 'hint',
          mask: event.mask,
        });
      } else if (event.type === 'roundEnded') {
        console.info(
          `[sketchrush] room=${room.id} round=${room.round?.number ?? 0} ended reason=${event.reason}`,
        );
        broadcastState(room);
      } else if (event.type === 'autoAdvanced') {
        console.info(
          `[sketchrush] room=${room.id} auto-advanced phase=${event.phase}`,
        );
        broadcastState(room);
      }
    };
  }

  function removeRoomSockets(roomId) {
    const set = roomSockets.get(roomId);
    if (!set) return;
    for (const meta of set) {
      meta.replaced = true;
      if (meta.ws.readyState === WebSocket.OPEN || meta.ws.readyState === WebSocket.CONNECTING) {
        meta.ws.close(1000, 'Room expired');
      }
    }
    roomSockets.delete(roomId);
  }

  function isValidHostForRoom(meta, room) {
    if (!meta.isHost || meta.role !== 'host' || !meta.hostToken) return false;
    const session = auth.getSession(meta.hostToken);
    if (!session) return false;
    return session.token === room.hostToken;
  }

  function checkGuessRateLimit(meta) {
    const now = clock.now();
    const cutoff = now - GUESS_RATE_WINDOW_MS;
    const recent = meta.guessTimestamps.filter((ts) => ts > cutoff);
    if (recent.length >= GUESS_RATE_MAX) {
      meta.guessTimestamps = recent;
      return false;
    }
    recent.push(now);
    meta.guessTimestamps = recent;
    return true;
  }

  wss.on('connection', (ws, req) => {
    const cookies = parseCookies(req.headers.cookie || '');
    const hostCookieToken = cookies[HOST_COOKIE_NAME] || null;

    const meta = {
      ws,
      bound: false,
      role: null,
      roomId: null,
      playerId: null,
      hostToken: hostCookieToken,
      isHost: false,
      replaced: false,
      guessTimestamps: [],
    };

    ws.on('error', () => {
      // Prevent unhandled socket errors (e.g. maxPayload exceeded) from crashing the process.
    });

    ws.on('message', (rawData) => {
      try {
        let msg;
        try {
          msg = JSON.parse(rawData.toString('utf8'));
        } catch {
          sendError(ws, 'BAD_REQUEST', 'Invalid JSON frame.');
          return;
        }
        if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') {
          sendError(ws, 'BAD_REQUEST', 'Invalid message format.');
          return;
        }

        if (!meta.bound) {
          if (HOST_ACTIONS.has(msg.t)) {
            sendError(ws, 'NOT_HOST', 'Host authentication required.');
            return;
          }
          if (msg.t !== 'hello') {
            sendError(ws, 'BAD_REQUEST', 'First message must be hello.');
            return;
          }
          handleHello(meta, msg);
          return;
        }

        const room = rooms.get(meta.roomId);
        if (!room) {
          sendError(ws, 'ROOM_NOT_FOUND', 'Room not found. Check the code.');
          return;
        }

        switch (msg.t) {
          case 'hello':
            sendError(ws, 'BAD_REQUEST', 'Already joined.');
            break;
          case 'host:start':
          case 'host:reveal':
          case 'host:next':
            handleHostAction(meta, room, msg.t);
            break;
          case 'stroke:start':
          case 'stroke:points':
          case 'stroke:end':
          case 'undo':
          case 'clear':
            handleDrawAction(meta, room, msg);
            break;
          case 'guess':
            handleGuess(meta, room, msg);
            break;
          case 'player:leave':
            handlePlayerLeave(meta, room);
            break;
          case 'player:start':
            handlePlayerLeaderAction(meta, room, 'start');
            break;
          case 'player:restart':
            handlePlayerLeaderAction(meta, room, 'restart');
            break;
          default:
            sendError(ws, 'BAD_REQUEST', 'Unknown message type.');
            break;
        }
      } catch {
        sendError(ws, 'BAD_REQUEST', 'Failed to process message.');
      }
    });

    ws.on('close', () => {
      if (!meta.bound || !meta.roomId) return;
      const set = roomSockets.get(meta.roomId);
      if (set) {
        set.delete(meta);
        if (set.size === 0) {
          roomSockets.delete(meta.roomId);
        }
      }
      if (meta.role === 'player' && meta.playerId && !meta.replaced) {
        const room = rooms.get(meta.roomId);
        if (room) {
          room.disconnectPlayer(meta.playerId);
          broadcastState(room);
        }
      }
    });
  });

  function handleHello(meta, msg) {
    const rawRoomId = typeof msg.roomId === 'string' ? msg.roomId.trim().toUpperCase() : '';
    const room = rooms.get(rawRoomId);
    if (!room) {
      sendError(meta.ws, 'ROOM_NOT_FOUND', 'Room not found. Check the code.');
      return;
    }

    if (msg.role === 'host') {
      const session = auth.getSession(meta.hostToken);
      if (!session || session.token !== room.hostToken) {
        sendError(meta.ws, 'NOT_HOST', 'Host authentication required.');
        return;
      }
      meta.bound = true;
      meta.role = 'host';
      meta.roomId = room.id;
      meta.isHost = true;
      getSocketSet(room.id).add(meta);
      sendJson(meta.ws, {
        t: 'welcome',
        role: 'host',
        state: viewFor(room, 'host', null),
      });
      return;
    }

    if (msg.role === 'wall') {
      meta.bound = true;
      meta.role = 'wall';
      meta.roomId = room.id;
      meta.isHost = false;
      getSocketSet(room.id).add(meta);
      sendJson(meta.ws, {
        t: 'welcome',
        role: 'wall',
        state: viewFor(room, 'wall', null),
      });
      return;
    }

    if (msg.role === 'player') {
      const isReconnect = typeof msg.playerToken === 'string' && msg.playerToken.length > 0;
      const res = isReconnect
        ? room.reconnectPlayer(msg.playerToken)
        : room.joinPlayer(msg.name);

      if (!res.ok) {
        sendError(meta.ws, res.code, res.message);
        return;
      }

      const player = res.player;
      const set = getSocketSet(room.id);
      // If an older socket is still attached to this player slot, replace it cleanly.
      for (const existing of set) {
        if (existing.role === 'player' && existing.playerId === player.id) {
          existing.replaced = true;
          set.delete(existing);
          if (
            existing.ws.readyState === WebSocket.OPEN ||
            existing.ws.readyState === WebSocket.CONNECTING
          ) {
            existing.ws.close(1000, 'Reconnected elsewhere');
          }
        }
      }

      meta.bound = true;
      meta.role = 'player';
      meta.roomId = room.id;
      meta.playerId = player.id;
      meta.isHost = false;
      set.add(meta);

      sendJson(meta.ws, {
        t: 'welcome',
        role: 'player',
        playerId: player.id,
        playerToken: player.token,
        state: viewFor(room, 'player', player.id),
      });
      broadcastState(room, meta);
      return;
    }

    sendError(meta.ws, 'BAD_REQUEST', 'Invalid role.');
  }

  function handleHostAction(meta, room, action) {
    if (!isValidHostForRoom(meta, room)) {
      sendError(meta.ws, 'NOT_HOST', 'Only the room host can perform this action.');
      return;
    }

    let res;
    if (action === 'host:start') {
      res = room.start();
    } else if (action === 'host:reveal') {
      res = room.reveal();
    } else {
      res = room.next();
    }

    if (!res.ok) {
      sendError(meta.ws, res.code, res.message);
      return;
    }

    if (action === 'host:start') {
      console.info(`[sketchrush] room=${room.id} started round=1`);
    } else if (action === 'host:next') {
      if (room.phase === 'final') {
        console.info(`[sketchrush] room=${room.id} finished phase=final`);
      } else {
        console.info(`[sketchrush] room=${room.id} started round=${room.round?.number ?? 0}`);
      }
    }

    broadcastState(room);
  }

  function handleDrawAction(meta, room, msg) {
    if (meta.role !== 'player' || !meta.playerId) {
      sendError(meta.ws, 'NOT_DRAWER', 'Only the active drawer can draw.');
      return;
    }

    let res;
    switch (msg.t) {
      case 'stroke:start':
        res = room.startStroke(meta.playerId, msg);
        break;
      case 'stroke:points':
        res = room.addStrokePoints(meta.playerId, msg);
        break;
      case 'stroke:end':
        res = room.endStroke(meta.playerId, msg);
        break;
      case 'undo':
        res = room.undo(meta.playerId);
        break;
      case 'clear':
        res = room.clear(meta.playerId);
        break;
      default:
        sendError(meta.ws, 'BAD_REQUEST', 'Unknown draw action.');
        return;
    }

    if (!res.ok) {
      sendError(meta.ws, res.code, res.message);
      return;
    }

    if (!res.relay) return;

    if (msg.t === 'undo' || msg.t === 'clear') {
      broadcastAll(room, res.relay);
    } else {
      broadcastAll(room, res.relay, meta);
    }
  }

  function handleGuess(meta, room, msg) {
    if (meta.role !== 'player' || !meta.playerId) {
      sendError(meta.ws, 'NOT_PLAYER', 'Only players can submit guesses.');
      return;
    }
    if (!checkGuessRateLimit(meta)) {
      sendError(meta.ws, 'RATE_LIMITED', 'Too many guesses. Please slow down.');
      return;
    }

    const res = room.submitGuess(meta.playerId, msg.text);
    if (!res.ok) {
      sendError(meta.ws, res.code, res.message);
      return;
    }

    if (res.outcome === 'solved') {
      sendJson(meta.ws, { t: 'private', kind: 'solved', points: res.points });
      broadcastAll(room, { t: 'feed', kind: 'system', text: res.systemText });
      if (res.roundEnded) {
        console.info(
          `[sketchrush] room=${room.id} round=${room.round?.number ?? 0} ended reason=all_solved`,
        );
      }
      broadcastState(room);
    } else if (res.outcome === 'close') {
      sendJson(meta.ws, { t: 'private', kind: 'close', text: res.privateText });
    } else if (res.outcome === 'wrong') {
      broadcastAll(room, { t: 'feed', kind: 'guess', name: res.name, text: res.text });
    }
  }

  function handlePlayerLeave(meta, room) {
    if (meta.role !== 'player' || !meta.playerId) {
      sendError(meta.ws, 'FORBIDDEN', 'Only players can leave a room.');
      return;
    }
    const res = room.leavePlayer(meta.playerId);
    meta.replaced = true;
    const set = roomSockets.get(room.id);
    if (set) {
      set.delete(meta);
      if (set.size === 0) {
        roomSockets.delete(room.id);
      }
    }
    if (res.ok && res.playerName && room.phase !== 'lobby') {
      broadcastAll(room, {
        t: 'feed',
        kind: 'system',
        text: `${res.playerName} left the game.`,
      });
    }
    if (res.ok) {
      broadcastState(room);
    }
    if (
      meta.ws.readyState === WebSocket.OPEN ||
      meta.ws.readyState === WebSocket.CONNECTING
    ) {
      meta.ws.close(1000, 'Left room');
    }
  }

  function handlePlayerLeaderAction(meta, room, action) {
    if (!room.autoAdvance || meta.role !== 'player' || !meta.playerId) {
      sendError(meta.ws, 'FORBIDDEN', 'This room is managed by a host.');
      return;
    }
    if (meta.playerId !== room.leaderId) {
      sendError(meta.ws, 'FORBIDDEN', 'Only the room leader can do that.');
      return;
    }
    const res = action === 'start' ? room.start() : room.restart();
    if (!res.ok) {
      sendError(meta.ws, res.code, res.message);
      return;
    }
    broadcastState(room);
  }

  function closeAll() {
    return new Promise((resolve) => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      roomSockets.clear();
      wss.close(() => resolve());
    });
  }

  return {
    wss,
    bindRoomEvents,
    removeRoomSockets,
    closeAll,
  };
}
