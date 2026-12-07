import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  buildClearHostCookie,
  buildHostCookie,
  createAuth,
} from './auth.js';
import {
  DEFAULT_ROUND_MS,
  MAX_ROOM_NAME_LEN,
  Room,
  VALID_ROUNDS,
  defaultClock,
  defaultRng,
  generateRoomId,
} from './game.js';
import { sanitizeText } from './text.js';
import { dealPackWords, getPack, listPacks } from './words.js';
import { attachWebSocketHub } from './ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export function createServer({
  passcode = '',
  rng = defaultRng,
  clock = defaultClock,
  roundMs = DEFAULT_ROUND_MS,
  publicDir = DEFAULT_PUBLIC_DIR,
} = {}) {
  const app = express();
  app.disable('x-powered-by');

  const isProd = process.env.NODE_ENV === 'production';
  const auth = createAuth({ passcode, clock });
  /** @type {Map<string, Room>} */
  const rooms = new Map();

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
    );
    next();
  });

  app.use(express.json({ limit: '16kb' }));
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'BAD_REQUEST', message: 'Invalid JSON body.' });
      return;
    }
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'Request body too large.' });
      return;
    }
    next(err);
  });

  function requireHost(req, res) {
    const session = auth.getSessionFromCookieHeader(req.headers.cookie || '');
    if (!session) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Host authentication required.' });
      return null;
    }
    return session;
  }

  // Health check
  app.get('/healthz', (req, res) => {
    res.json({ ok: true });
  });

  // Public pack metadata (labels only, NEVER words)
  app.get('/api/packs', (req, res) => {
    res.json(listPacks());
  });

  // Host authentication
  app.post('/api/host/login', (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    if (!auth.checkLoginRateLimit(ip)) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many login attempts. Try again later.',
      });
      return;
    }

    const candidate = req.body?.passcode;
    if (!auth.verify(candidate)) {
      res.status(401).json({ error: 'BAD_PASSCODE', message: 'Invalid host passcode.' });
      return;
    }

    const session = auth.createSession();
    res.setHeader('Set-Cookie', buildHostCookie(session.token, { secure: isProd }));
    res.json({ ok: true });
  });

  app.post('/api/host/logout', (req, res) => {
    const session = requireHost(req, res);
    if (!session) return;
    auth.deleteSession(session.token);
    res.setHeader('Set-Cookie', buildClearHostCookie({ secure: isProd }));
    res.json({ ok: true });
  });

  app.get('/api/host/me', (req, res) => {
    const session = auth.getSessionFromCookieHeader(req.headers.cookie || '');
    res.json({ authenticated: Boolean(session) });
  });

  // Rooms
  app.post('/api/rooms', (req, res) => {
    const session = requireHost(req, res);
    if (!session) return;

    const rawName = req.body?.name;
    if (typeof rawName !== 'string') {
      res.status(400).json({ error: 'INVALID_NAME', message: 'Game name must be 1 to 40 characters.' });
      return;
    }
    const cleanName = sanitizeText(rawName);
    if (cleanName.length < 1 || cleanName.length > MAX_ROOM_NAME_LEN) {
      res.status(400).json({ error: 'INVALID_NAME', message: 'Game name must be 1 to 40 characters.' });
      return;
    }

    const packId = req.body?.packId;
    const pack = getPack(packId);
    if (!pack) {
      res.status(400).json({ error: 'INVALID_PACK', message: 'Please choose a valid word pack.' });
      return;
    }

    const rawRounds = req.body?.rounds === undefined ? 6 : req.body.rounds;
    if (typeof rawRounds !== 'number' || !Number.isInteger(rawRounds) || !VALID_ROUNDS.has(rawRounds)) {
      res.status(400).json({ error: 'INVALID_ROUNDS', message: 'Rounds must be 3, 6, or 10.' });
      return;
    }

    const roomId = generateRoomId(rooms, rng);
    const room = new Room({
      id: roomId,
      name: cleanName,
      packId,
      words: dealPackWords(packId, rawRounds, rng),
      totalRounds: rawRounds,
      hostToken: session.token,
      clock,
      rng,
      roundMs,
    });
    wsHub.bindRoomEvents(room);
    rooms.set(roomId, room);

    console.info(`[sketchrush] room created id=${roomId} pack=${packId} rounds=${rawRounds}`);
    res.status(201).json({ roomId });
  });

  // Public self-serve room creation (skribbl.io-style: no host passcode, auto-advancing rounds)
  app.post('/api/rooms/public', (req, res) => {
    const rawName = typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name
      : 'SketchRush Room';
    const cleanName = sanitizeText(rawName);
    if (cleanName.length < 1 || cleanName.length > MAX_ROOM_NAME_LEN) {
      res.status(400).json({ error: 'INVALID_NAME', message: 'Room name must be 1 to 40 characters.' });
      return;
    }

    const packId = typeof req.body?.packId === 'string' ? req.body.packId : 'everyday';
    const pack = getPack(packId);
    if (!pack) {
      res.status(400).json({ error: 'INVALID_PACK', message: 'Please choose a valid word pack.' });
      return;
    }

    const rawRounds = req.body?.rounds === undefined ? 6 : Number(req.body.rounds);
    if (!Number.isInteger(rawRounds) || !VALID_ROUNDS.has(rawRounds)) {
      res.status(400).json({ error: 'INVALID_ROUNDS', message: 'Rounds must be 3, 6, or 10.' });
      return;
    }

    const roomId = generateRoomId(rooms, rng);
    const room = new Room({
      id: roomId,
      name: cleanName,
      packId,
      words: dealPackWords(packId, rawRounds, rng),
      totalRounds: rawRounds,
      hostToken: null,
      autoAdvance: true,
      clock,
      rng,
      roundMs,
    });
    wsHub.bindRoomEvents(room);
    rooms.set(roomId, room);

    console.info(`[sketchrush] public room created id=${roomId} pack=${packId} rounds=${rawRounds}`);
    res.status(201).json({ roomId });
  });

  app.get('/api/rooms/:id', (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim().toUpperCase() : '';
    const room = rooms.get(id);
    if (!room) {
      res.json({ exists: false, phase: null, name: null });
      return;
    }
    res.json({
      exists: true,
      phase: room.phase,
      name: room.name,
    });
  });

  // Page routes (serve if present)
  function sendPageIfPresent(filename) {
    const filePath = path.join(publicDir, filename);
    return (req, res) => {
      if (fs.existsSync(filePath)) {
        res.sendFile(filePath);
      } else {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Page not found.' });
      }
    };
  }

  app.get('/host', sendPageIfPresent('host.html'));
  app.get('/play', sendPageIfPresent('play.html'));
  app.get('/wall/:roomId', sendPageIfPresent('wall.html'));

  // Static files (serves public/index.html for / and assets)
  app.use(express.static(publicDir));

  // Fallback for unknown API routes
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint not found.' });
  });

  const server = http.createServer(app);
  const wsHub = attachWebSocketHub({ server, rooms, auth, clock });

  // Periodic room expiration sweeper (3h inactivity TTL)
  let sweepTimer = null;
  let closed = false;
  function scheduleSweep() {
    if (closed) return;
    sweepTimer = clock.setTimeout(() => {
      if (closed) return;
      const now = clock.now();
      for (const [id, room] of rooms.entries()) {
        if (room.isExpired(now)) {
          room.destroy();
          wsHub.removeRoomSockets(id);
          rooms.delete(id);
          console.info(`[sketchrush] room expired id=${id}`);
        }
      }
      scheduleSweep();
    }, SWEEP_INTERVAL_MS);
    if (sweepTimer && typeof sweepTimer.unref === 'function') {
      sweepTimer.unref();
    }
  }
  scheduleSweep();

  async function close() {
    if (closed) return;
    closed = true;
    if (sweepTimer !== null) {
      clock.clearTimeout(sweepTimer);
      sweepTimer = null;
    }
    for (const room of rooms.values()) {
      room.destroy();
    }
    rooms.clear();
    await wsHub.closeAll();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  }

  return {
    server,
    app,
    wss: wsHub.wss,
    rooms,
    close,
  };
}
