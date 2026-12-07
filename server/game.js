import crypto from 'node:crypto';
import {
  MAX_GUESS_LENGTH,
  levenshtein,
  maskWord,
  normalizeGuess,
  sanitizeText,
} from './text.js';

export const ROOM_ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_ID_LENGTH = 6;
export const ROOM_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
export const DEFAULT_ROUND_MS = 60000;
export const DEFAULT_INTERMISSION_MS = 5000;
export const VALID_ROUNDS = new Set([3, 6, 10]);

export const MAX_PLAYERS = 50;
export const MAX_PLAYER_NAME_LEN = 20;
export const MAX_ROOM_NAME_LEN = 40;
export const MAX_STROKE_ID_LEN = 32;
export const MAX_POINTS_PER_MSG = 200;
export const MAX_POINTS_PER_STROKE = 2000;
export const MAX_STROKES_PER_ROUND = 5000;

export const PALETTE = Object.freeze([
  '#1C1B1F',
  '#E53935',
  '#FB8C00',
  '#FDD835',
  '#43A047',
  '#1E88E5',
  '#8E24AA',
  '#6D4C41',
]);
const PALETTE_SET = new Set(PALETTE);

export const BRUSH_SIZES = Object.freeze([0.006, 0.014, 0.03]);
const BRUSH_SIZE_SET = new Set(BRUSH_SIZES);

export const defaultClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export function defaultRng(max) {
  return crypto.randomInt(max);
}

export function generateRoomId(existingRooms, rng = defaultRng) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let id = '';
    for (let i = 0; i < ROOM_ID_LENGTH; i++) {
      const idx = Math.floor(Math.max(0, Math.min(ROOM_ID_ALPHABET.length - 1, rng(ROOM_ID_ALPHABET.length))));
      id += ROOM_ID_ALPHABET[idx];
    }
    if (!existingRooms || !existingRooms.has(id)) {
      return id;
    }
  }
  throw new Error('Failed to generate unique room ID');
}

function clamp01(n) {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function err(code, message) {
  return { ok: false, code, message };
}

export class Room {
  constructor({
    id,
    name,
    packId,
    words,
    totalRounds,
    hostToken,
    clock = defaultClock,
    rng = defaultRng,
    roundMs = DEFAULT_ROUND_MS,
    autoAdvance = false,
    intermissionMs = DEFAULT_INTERMISSION_MS,
    onEvent = null,
  }) {
    this.id = id;
    this.name = name;
    this.packId = packId;
    this.words = Array.from(words);
    this.totalRounds = totalRounds;
    this.hostToken = hostToken;
    this.autoAdvance = Boolean(autoAdvance);
    this.intermissionMs = intermissionMs;
    this.leaderId = null;

    this.clock = clock;
    this.rng = rng;
    this.roundMs = roundMs;
    this.onEvent = onEvent;

    /** @type {'lobby'|'live'|'ended'|'revealed'|'final'} */
    this.phase = 'lobby';
    /** @type {Map<string, { id: string, token: string, name: string, joinOrder: number, connected: boolean, score: number, wordsGuessed: number }>} */
    this.players = new Map();
    /** @type {Map<string, string>} token -> playerId */
    this._playerByToken = new Map();
    this.joinSeq = 0;

    this.round = null;
    this.roundIndex = 0;
    this.wordCursor = 0;
    this.drawerCursor = 0;

    const now = this.clock.now();
    this.createdAt = now;
    this.lastActivity = now;
  }

  touch() {
    this.lastActivity = this.clock.now();
  }

  isExpired(now = this.clock.now()) {
    return now - this.lastActivity >= ROOM_TTL_MS;
  }

  getOrderedPlayers() {
    return Array.from(this.players.values()).sort((a, b) => a.joinOrder - b.joinOrder);
  }

  joinPlayer(rawName) {
    if (this.phase === 'final' || (!this.autoAdvance && this.phase !== 'lobby')) {
      return err('ROOM_STARTED', 'This game has already started.');
    }
    if (this.players.size >= MAX_PLAYERS) {
      return err('ROOM_FULL', 'Room is full.');
    }
    const baseName = sanitizeText(rawName, MAX_PLAYER_NAME_LEN);
    if (!baseName) {
      return err('INVALID_NAME', 'Display name must be 1 to 20 characters.');
    }

    const existingLower = new Set(
      Array.from(this.players.values(), (p) => p.name.toLowerCase()),
    );
    let finalName = baseName;
    let suffix = 2;
    while (existingLower.has(finalName.toLowerCase())) {
      const tag = `-${suffix}`;
      const prefix = baseName.slice(0, Math.max(1, MAX_PLAYER_NAME_LEN - tag.length));
      finalName = `${prefix}${tag}`;
      suffix++;
    }

    const joinOrder = ++this.joinSeq;
    const id = `p_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(24).toString('base64url');
    const player = {
      id,
      token,
      name: finalName,
      joinOrder,
      connected: true,
      score: 0,
      wordsGuessed: 0,
    };

    this.players.set(id, player);
    this._playerByToken.set(token, id);
    this._ensureLeader();
    this.touch();
    return { ok: true, player };
  }

  _ensureLeader() {
    if (this.leaderId) {
      const current = this.players.get(this.leaderId);
      if (current && current.connected) return;
    }
    const connected = this._getConnectedPlayers();
    this.leaderId = connected.length > 0 ? connected[0].id : null;
  }

  reconnectPlayer(playerToken) {
    if (typeof playerToken !== 'string' || playerToken.length === 0) {
      return err('INVALID_TOKEN', 'Invalid player token.');
    }
    const playerId = this._playerByToken.get(playerToken);
    if (!playerId) {
      return err('INVALID_TOKEN', 'Invalid player token.');
    }
    const player = this.players.get(playerId);
    if (!player) {
      return err('INVALID_TOKEN', 'Player not found.');
    }
    player.connected = true;
    this._ensureLeader();
    this.touch();
    return { ok: true, player };
  }

  disconnectPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return { ok: false, roundEnded: false };
    player.connected = false;
    this._ensureLeader();
    this.touch();
    let roundEnded = false;
    if (this.phase === 'live') {
      roundEnded = this._checkAllSolved();
    }
    return { ok: true, roundEnded };
  }

  leavePlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return { ok: false, roundEnded: false, playerName: null };
    const playerName = player.name;
    this._playerByToken.delete(player.token);
    let roundEnded = false;

    if (this.phase === 'lobby') {
      this.players.delete(playerId);
    } else {
      player.connected = false;
      if (this.phase === 'live' && this.round) {
        if (this.round.drawerId === playerId) {
          this._lockRound('drawer_left', false);
          roundEnded = true;
        } else {
          roundEnded = this._checkAllSolved();
        }
      }
    }

    this._ensureLeader();
    this.touch();
    return { ok: true, roundEnded, playerName };
  }

  restart() {
    if (this.phase !== 'final') {
      return err('INVALID_PHASE', 'Game can only be restarted after finishing.');
    }
    this._clearRoundTimers();
    for (const [id, p] of Array.from(this.players.entries())) {
      if (!p.connected) {
        this._playerByToken.delete(p.token);
        this.players.delete(id);
      } else {
        p.score = 0;
        p.wordsGuessed = 0;
      }
    }
    this.round = null;
    this.roundIndex = 0;
    this.drawerCursor = 0;
    this.phase = 'lobby';
    this._ensureLeader();
    this.touch();
    return { ok: true };
  }

  start() {
    if (this.phase !== 'lobby') {
      return err('INVALID_PHASE', 'Game has already started.');
    }
    const connectedCount = this._getConnectedPlayers().length;
    if (connectedCount < 2) {
      return err('NEED_TWO_PLAYERS', 'At least 2 players are needed to start.');
    }
    this.roundIndex = 0;
    this.drawerCursor = 0;
    this._startRound();
    return { ok: true };
  }

  reveal() {
    if (this.phase !== 'ended' || !this.round) {
      return err('INVALID_PHASE', 'Word can only be revealed after a round ends.');
    }
    this.round.revealed = true;
    this.phase = 'revealed';
    this.touch();
    return { ok: true };
  }

  next() {
    if ((this.phase !== 'ended' && this.phase !== 'revealed') || !this.round) {
      return err('INVALID_PHASE', 'Cannot advance right now.');
    }
    if (this.round.number >= this.totalRounds) {
      this._clearRoundTimers();
      this.round = null;
      this.phase = 'final';
      this.touch();
      return { ok: true, phase: 'final' };
    }
    this.roundIndex += 1;
    this._startRound();
    return { ok: true, phase: 'live' };
  }

  startStroke(playerId, msg) {
    const guard = this._guardDrawerLive(playerId);
    if (guard) return guard;
    const round = this.round;

    if (round.strokes.length >= MAX_STROKES_PER_ROUND) {
      return err('STROKE_LIMIT', 'Maximum strokes per round reached.');
    }
    if (!msg || typeof msg !== 'object') {
      return err('INVALID_STROKE', 'Invalid stroke payload.');
    }
    const { id, tool, size, x, y } = msg;
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_STROKE_ID_LEN) {
      return err('INVALID_STROKE', 'Invalid stroke id.');
    }
    if (tool !== 'pen' && tool !== 'eraser') {
      return err('INVALID_STROKE', 'Invalid drawing tool.');
    }

    let color;
    if (tool === 'eraser' && (msg.color === undefined || msg.color === null)) {
      color = PALETTE[0];
    } else if (typeof msg.color === 'string' && PALETTE_SET.has(msg.color.toUpperCase())) {
      color = msg.color.toUpperCase();
    } else {
      return err('INVALID_COLOR', 'Invalid color.');
    }

    if (typeof size !== 'number' || !Number.isFinite(size) || !BRUSH_SIZE_SET.has(size)) {
      return err('INVALID_SIZE', 'Invalid brush size.');
    }
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      return err('INVALID_COORDS', 'Invalid stroke coordinates.');
    }

    // Prevent duplicate stroke IDs in the same round
    for (let i = round.strokes.length - 1; i >= 0; i--) {
      if (round.strokes[i].id === id) {
        return err('INVALID_STROKE', 'Duplicate stroke id.');
      }
    }

    const cx = clamp01(x);
    const cy = clamp01(y);
    const stroke = {
      id,
      tool,
      color,
      size,
      points: [[cx, cy]],
    };
    round.strokes.push(stroke);
    this.touch();

    return {
      ok: true,
      stroke,
      relay: { t: 'stroke:start', id, tool, color, size, x: cx, y: cy },
    };
  }

  addStrokePoints(playerId, msg) {
    const guard = this._guardDrawerLive(playerId);
    if (guard) return guard;
    const round = this.round;

    if (!msg || typeof msg !== 'object') {
      return err('INVALID_STROKE', 'Invalid stroke points payload.');
    }
    const { id, points } = msg;
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_STROKE_ID_LEN) {
      return err('INVALID_STROKE', 'Invalid stroke id.');
    }
    if (!Array.isArray(points) || points.length === 0 || points.length > MAX_POINTS_PER_MSG) {
      return err('INVALID_STROKE', 'Invalid points batch.');
    }

    let stroke = null;
    for (let i = round.strokes.length - 1; i >= 0; i--) {
      if (round.strokes[i].id === id) {
        stroke = round.strokes[i];
        break;
      }
    }
    if (!stroke) {
      return err('INVALID_STROKE', 'Unknown stroke id.');
    }
    if (stroke.points.length + points.length > MAX_POINTS_PER_STROKE) {
      return err('POINT_LIMIT', 'Maximum points per stroke exceeded.');
    }

    const clamped = [];
    for (const pt of points) {
      if (
        !Array.isArray(pt) ||
        pt.length !== 2 ||
        typeof pt[0] !== 'number' ||
        !Number.isFinite(pt[0]) ||
        typeof pt[1] !== 'number' ||
        !Number.isFinite(pt[1])
      ) {
        return err('INVALID_COORDS', 'Invalid point coordinates.');
      }
      clamped.push([clamp01(pt[0]), clamp01(pt[1])]);
    }

    for (const pt of clamped) {
      stroke.points.push(pt);
    }
    this.touch();

    return {
      ok: true,
      relay: { t: 'stroke:points', id, points: clamped },
    };
  }

  endStroke(playerId, msg) {
    const guard = this._guardDrawerLive(playerId);
    if (guard) return guard;
    const round = this.round;

    if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string' || msg.id.length === 0) {
      return err('INVALID_STROKE', 'Invalid stroke id.');
    }
    let found = false;
    for (let i = round.strokes.length - 1; i >= 0; i--) {
      if (round.strokes[i].id === msg.id) {
        found = true;
        break;
      }
    }
    if (!found) {
      return err('INVALID_STROKE', 'Unknown stroke id.');
    }
    this.touch();
    return { ok: true, relay: { t: 'stroke:end', id: msg.id } };
  }

  undo(playerId) {
    const guard = this._guardDrawerLive(playerId);
    if (guard) return guard;
    const round = this.round;
    if (round.strokes.length === 0) {
      return { ok: true, strokeId: null, relay: null };
    }
    const popped = round.strokes.pop();
    this.touch();
    return {
      ok: true,
      strokeId: popped.id,
      relay: { t: 'undo', strokeId: popped.id },
    };
  }

  clear(playerId) {
    const guard = this._guardDrawerLive(playerId);
    if (guard) return guard;
    this.round.strokes = [];
    this.touch();
    return { ok: true, relay: { t: 'clear' } };
  }

  submitGuess(playerId, rawText) {
    // 1. Phase must be live
    if (this.phase !== 'live' || !this.round) {
      return err('ROUND_LOCKED', 'Round is not active.');
    }
    const round = this.round;

    // 2. Sender must be a player and not the drawer
    const player = this.players.get(playerId);
    if (!player) {
      return err('UNKNOWN_PLAYER', 'Player not found.');
    }
    if (playerId === round.drawerId) {
      return err('DRAWER_CANNOT_GUESS', 'The active drawer cannot submit guesses.');
    }

    // 3. Already solved
    if (round.solved.has(playerId)) {
      return err('ALREADY_SOLVED', 'You have already guessed the word.');
    }

    // 4. Normalize and check empty / max length
    const normalized = normalizeGuess(rawText);
    if (!normalized) {
      return err('EMPTY_GUESS', 'Guess cannot be empty.');
    }
    if (normalized.length > MAX_GUESS_LENGTH) {
      return err('GUESS_TOO_LONG', `Guess must be ${MAX_GUESS_LENGTH} characters or fewer.`);
    }

    // 5. Duplicate guess check
    let playerGuesses = round.guesses.get(playerId);
    if (!playerGuesses) {
      playerGuesses = new Set();
      round.guesses.set(playerId, playerGuesses);
    }
    if (playerGuesses.has(normalized)) {
      return err('DUPLICATE_GUESS', 'You already guessed that.');
    }
    playerGuesses.add(normalized);
    this.touch();

    // 6. Exact match
    if (normalized === round.word) {
      const now = this.clock.now();
      const remainingMs = Math.max(0, round.endsAt - now);
      // Points formula uses the canonical 60000 ms denominator:
      //   Math.max(20, Math.round(20 + 80 * (remainingMs / 60000)))
      // When roundMs is overridden in tests, scale remainingMs proportionally
      // onto the 60000 ms timeline: scaledRemainingMs = remainingMs * 60000 / roundMs.
      const scaledRemainingMs =
        this.roundMs === DEFAULT_ROUND_MS
          ? remainingMs
          : (remainingMs * DEFAULT_ROUND_MS) / this.roundMs;
      const points = Math.max(20, Math.round(20 + 80 * (scaledRemainingMs / DEFAULT_ROUND_MS)));

      round.solved.set(playerId, { points, at: now });
      player.score += points;
      player.wordsGuessed += 1;

      round.drawerBonus += 25;
      const drawer = this.players.get(round.drawerId);
      if (drawer) {
        drawer.score += 25;
      }

      const roundEnded = this._checkAllSolved();
      return {
        ok: true,
        outcome: 'solved',
        points,
        systemText: `${player.name} guessed the word!`,
        roundEnded,
      };
    }

    // 7. Close guess (Levenshtein === 1)
    if (levenshtein(normalized, round.word) === 1) {
      return {
        ok: true,
        outcome: 'close',
        privateText: 'So close!',
      };
    }

    // 8. Wrong guess (broadcast normalized text)
    return {
      ok: true,
      outcome: 'wrong',
      name: player.name,
      text: normalized,
    };
  }

  /**
   * Reveals 1 unrevealed non-space letter index if at least 2 unrevealed letters remain.
   */
  revealHint() {
    if (this.phase !== 'live' || !this.round) {
      return { revealed: false, mask: null };
    }
    const round = this.round;
    const unrevealed = [];
    for (let i = 0; i < round.word.length; i++) {
      if (round.word[i] !== ' ' && !round.revealedIdx.has(i)) {
        unrevealed.push(i);
      }
    }
    if (unrevealed.length < 2) {
      return { revealed: false, mask: maskWord(round.word, round.revealedIdx) };
    }
    const pick = Math.floor(Math.max(0, Math.min(unrevealed.length - 1, this.rng(unrevealed.length))));
    const idx = unrevealed[pick];
    round.revealedIdx.add(idx);
    const mask = maskWord(round.word, round.revealedIdx);
    this._emit({ type: 'hint', mask });
    return { revealed: true, index: idx, mask };
  }

  getLeaderboard() {
    const sorted = Array.from(this.players.values()).sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.joinOrder - b.joinOrder;
    });
    return sorted.slice(0, 10).map((p, index) => ({
      rank: index + 1,
      name: p.name,
      wordsGuessed: p.wordsGuessed,
      score: p.score,
    }));
  }

  destroy() {
    this._clearRoundTimers();
  }

  _guardDrawerLive(playerId) {
    if (!this.round) {
      return err('ROUND_LOCKED', 'No active round.');
    }
    if (playerId !== this.round.drawerId) {
      return err('NOT_DRAWER', 'Only the active drawer can draw.');
    }
    if (this.phase !== 'live') {
      return err('ROUND_LOCKED', 'Round is locked.');
    }
    return null;
  }

  _getConnectedPlayers() {
    return this.getOrderedPlayers().filter((p) => p.connected);
  }

  _pickNextDrawer() {
    const connected = this._getConnectedPlayers();
    const pool = connected.length > 0 ? connected : this.getOrderedPlayers();
    if (pool.length === 0) {
      throw new Error('Cannot pick drawer with no players');
    }
    let next = pool.find((p) => p.joinOrder > this.drawerCursor);
    if (!next) {
      next = pool[0];
    }
    this.drawerCursor = next.joinOrder;
    return next;
  }

  _drawNextWord() {
    if (this.wordCursor >= this.words.length) {
      // Exhausted full deck — reshuffle so words only repeat after seeing the entire pack
      for (let i = this.words.length - 1; i > 0; i--) {
        const j = Math.floor(Math.max(0, Math.min(i, this.rng(i + 1))));
        [this.words[i], this.words[j]] = [this.words[j], this.words[i]];
      }
      this.wordCursor = 0;
    }
    return this.words[this.wordCursor++];
  }

  _startRound() {
    this._clearRoundTimers();
    const drawer = this._pickNextDrawer();
    const number = this.roundIndex + 1;
    const word = this._drawNextWord();
    const now = this.clock.now();
    const endsAt = now + this.roundMs;

    const round = {
      number,
      word,
      drawerId: drawer.id,
      startedAt: now,
      endsAt,
      revealedIdx: new Set(),
      strokes: [],
      solved: new Map(),
      guesses: new Map(),
      drawerBonus: 0,
      revealed: false,
      nextAt: null,
      timers: {
        end: null,
        hint1: null,
        hint2: null,
        tick: null,
        next: null,
      },
    };

    this.round = round;
    this.phase = 'live';
    this.touch();

    // Schedule progressive hints at 50% and 75% elapsed (30s and 15s remaining for 60s rounds).
    const hint1Delay = Math.round(this.roundMs * 0.5);
    const hint2Delay = Math.round(this.roundMs * 0.75);

    round.timers.hint1 = this.clock.setTimeout(() => {
      if (this.phase === 'live' && this.round === round) {
        this.revealHint();
      }
    }, hint1Delay);

    round.timers.hint2 = this.clock.setTimeout(() => {
      if (this.phase === 'live' && this.round === round) {
        this.revealHint();
      }
    }, hint2Delay);

    round.timers.end = this.clock.setTimeout(() => {
      if (this.phase === 'live' && this.round === round) {
        this._lockRound('timeout', true);
      }
    }, this.roundMs);

    const scheduleTick = () => {
      round.timers.tick = this.clock.setTimeout(() => {
        if (this.phase !== 'live' || this.round !== round) return;
        const serverNow = this.clock.now();
        const remainingMs = Math.max(0, round.endsAt - serverNow);
        if (remainingMs > 0) {
          this._emit({ type: 'tick', remainingMs, serverNow });
          scheduleTick();
        }
      }, 1000);
    };
    if (this.roundMs > 1000) {
      scheduleTick();
    }
  }

  _checkAllSolved() {
    if (this.phase !== 'live' || !this.round) return false;
    const round = this.round;
    const connectedGuessers = this._getConnectedPlayers().filter((p) => p.id !== round.drawerId);
    if (connectedGuessers.length === 0) return false;
    const allSolved = connectedGuessers.every((p) => round.solved.has(p.id));
    if (allSolved) {
      this._lockRound('all_solved', false);
      return true;
    }
    return false;
  }

  _lockRound(reason, emitEvent) {
    if (this.phase !== 'live') return;
    this._clearRoundTimers();
    if (this.autoAdvance && this.round) {
      const round = this.round;
      round.revealed = true;
      this.phase = 'revealed';
      round.nextAt = this.clock.now() + this.intermissionMs;
      round.timers.next = this.clock.setTimeout(() => {
        if (this.phase === 'revealed' && this.round === round) {
          round.timers.next = null;
          const res = this.next();
          if (res.ok) {
            this._emit({ type: 'autoAdvanced', phase: res.phase });
          }
        }
      }, this.intermissionMs);
    } else {
      this.phase = 'ended';
    }
    this.touch();
    if (emitEvent) {
      this._emit({ type: 'roundEnded', reason });
    }
  }

  _clearRoundTimers() {
    if (!this.round || !this.round.timers) return;
    const { timers } = this.round;
    if (timers.end !== null) {
      this.clock.clearTimeout(timers.end);
      timers.end = null;
    }
    if (timers.hint1 !== null) {
      this.clock.clearTimeout(timers.hint1);
      timers.hint1 = null;
    }
    if (timers.hint2 !== null) {
      this.clock.clearTimeout(timers.hint2);
      timers.hint2 = null;
    }
    if (timers.tick !== null) {
      this.clock.clearTimeout(timers.tick);
      timers.tick = null;
    }
    if (timers.next !== null) {
      this.clock.clearTimeout(timers.next);
      timers.next = null;
    }
  }

  _emit(event) {
    if (typeof this.onEvent === 'function') {
      this.onEvent(event);
    }
  }
}
