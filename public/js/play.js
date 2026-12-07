import { createCanvasController } from './canvas.js';
import {
  PALETTE,
  clearChildren,
  createSnackbar,
  createTimerController,
  createWsClient,
  el,
  formatMask,
  friendlyError,
  generateRandomName,
  renderLeaderboard,
} from './common.js';

const PLAYER_SESSION_KEY = 'sr_player_session';

const viewCreate = document.getElementById('view-create');
const viewJoin = document.getElementById('view-join');
const viewLobby = document.getElementById('view-lobby');
const viewRound = document.getElementById('view-round');
const viewFinal = document.getElementById('view-final');

const createForm = document.getElementById('create-form');
const createNameInput = document.getElementById('create-name-input');
const createPackSelect = document.getElementById('create-pack-select');
const createRoundsSelect = document.getElementById('create-rounds-select');
const createError = document.getElementById('create-error');
const createSubmit = document.getElementById('create-submit');
const switchToJoinBtn = document.getElementById('switch-to-join');
const switchToCreateBtn = document.getElementById('switch-to-create');

const playRoomChip = document.getElementById('play-room-chip');
const playNameChip = document.getElementById('play-name-chip');
const playLeaveBtn = document.getElementById('play-leave-btn');

const joinForm = document.getElementById('join-form');
const joinRoomInput = document.getElementById('join-room-input');
const joinNameInput = document.getElementById('join-name-input');
const joinError = document.getElementById('join-error');

const lobbyGreeting = document.getElementById('lobby-greeting');
const lobbyRoomName = document.getElementById('lobby-room-name');
const lobbyRoomCode = document.getElementById('lobby-room-code');
const lobbyCopyLinkBtn = document.getElementById('lobby-copy-link');
const lobbyPlayersEl = document.getElementById('lobby-players');
const lobbyLeaderActions = document.getElementById('lobby-leader-actions');
const lobbyStartBtn = document.getElementById('lobby-start-btn');
const lobbyStatus = document.getElementById('lobby-status');
const playPlayerCount = document.getElementById('play-player-count');

const playRoundLabel = document.getElementById('play-round-label');
const playDrawerName = document.getElementById('play-drawer-name');
const playTimerEl = document.getElementById('play-timer');
const drawerBanner = document.getElementById('drawer-banner');
const drawerWordEl = document.getElementById('drawer-word');

const playEndedBanner = document.getElementById('play-ended-banner');
const playRevealedWrap = document.getElementById('play-revealed-wrap');
const playRevealedWord = document.getElementById('play-revealed-word');
const playEndedWaiting = document.getElementById('play-ended-waiting');

const playCanvasEl = document.getElementById('play-canvas');
const playMaskEl = document.getElementById('play-mask');
const drawerToolbar = document.getElementById('drawer-toolbar');
const colorSwatchesEl = document.getElementById('color-swatches');
const toolEraserBtn = document.getElementById('tool-eraser');
const toolUndoBtn = document.getElementById('tool-undo');
const toolClearBtn = document.getElementById('tool-clear');

const guesserControls = document.getElementById('guesser-controls');
const privateMsgEl = document.getElementById('private-msg');
const guessForm = document.getElementById('guess-form');
const guessInput = document.getElementById('guess-input');
const guessSubmit = document.getElementById('guess-submit');
const playFeed = document.getElementById('play-feed');

const playLeaderboard = document.getElementById('play-leaderboard');
const finalRestartBtn = document.getElementById('final-restart-btn');

const snackbar = createSnackbar(document.getElementById('snackbar'));
const timerCtrl = createTimerController(playTimerEl);

let wsClient = null;
let joined = false;
let roomId = '';
let playerId = null;
let playerToken = null;
let myDisplayName = '';
let lastRoundNumber = 0;
let solvedPoints = null;
let intermissionTimer = null;

const canvasCtrl = createCanvasController(playCanvasEl, {
  interactive: false,
  onStrokeStart: (payload) => {
    if (wsClient) wsClient.send({ t: 'stroke:start', ...payload });
  },
  onStrokePoints: (payload) => {
    if (wsClient) wsClient.send({ t: 'stroke:points', ...payload });
  },
  onStrokeEnd: (payload) => {
    if (wsClient) wsClient.send({ t: 'stroke:end', ...payload });
  },
});

function showOnly(targetView) {
  for (const v of [viewCreate, viewJoin, viewLobby, viewRound, viewFinal]) {
    v.classList.toggle('hidden', v !== targetView);
  }
}

function stopIntermissionCountdown() {
  if (intermissionTimer !== null) {
    window.clearInterval(intermissionTimer);
    intermissionTimer = null;
  }
}

function saveSession() {
  if (roomId && playerToken) {
    sessionStorage.setItem(PLAYER_SESSION_KEY, JSON.stringify({ roomId, playerToken }));
  }
}

function clearSession() {
  sessionStorage.removeItem(PLAYER_SESSION_KEY);
}

function loadSavedSession() {
  try {
    const raw = sessionStorage.getItem(PLAYER_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.roomId === 'string' && typeof parsed.playerToken === 'string') {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

// Build 8 palette swatches with required data-testid="color-<HEX>"
const swatchButtons = [];
for (let i = 0; i < PALETTE.length; i++) {
  const hex = PALETTE[i];
  const btn = el('button', {
    type: 'button',
    className: i === 0 ? 'swatch-btn active' : 'swatch-btn',
    'data-testid': `color-${hex.slice(1)}`,
    'aria-label': `Color ${hex}`,
    style: { backgroundColor: hex },
  });
  btn.addEventListener('click', () => {
    canvasCtrl.setColor(hex);
    for (const s of swatchButtons) s.classList.toggle('active', s === btn);
    toolEraserBtn.classList.remove('active');
  });
  swatchButtons.push(btn);
  colorSwatchesEl.appendChild(btn);
}

const sizeButtons = Array.from(drawerToolbar.querySelectorAll('[data-size]'));
for (const btn of sizeButtons) {
  btn.addEventListener('click', () => {
    const val = Number.parseFloat(btn.dataset.size);
    if (Number.isFinite(val)) {
      canvasCtrl.setSize(val);
      for (const b of sizeButtons) b.classList.toggle('active', b === btn);
    }
  });
}

toolEraserBtn.addEventListener('click', () => {
  canvasCtrl.setTool('eraser');
  toolEraserBtn.classList.add('active');
  for (const s of swatchButtons) s.classList.remove('active');
});

toolUndoBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'undo' });
});

toolClearBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'clear' });
});

function appendFeed(msg) {
  if (msg.kind === 'system') {
    playFeed.appendChild(el('li', { className: 'feed-item feed-item-system', textContent: msg.text }));
  } else {
    playFeed.appendChild(
      el(
        'li',
        { className: 'feed-item' },
        el('span', { className: 'feed-sender', textContent: `${msg.name}:` }),
        document.createTextNode(msg.text),
      ),
    );
  }
  playFeed.scrollTop = playFeed.scrollHeight;
}

function showPrivateNudge(text, { solved = false } = {}) {
  privateMsgEl.textContent = text;
  privateMsgEl.classList.remove('hidden', 'solved-nudge');
  if (solved) privateMsgEl.classList.add('solved-nudge');
}

function clearPrivateNudge() {
  privateMsgEl.textContent = '';
  privateMsgEl.classList.add('hidden');
  privateMsgEl.classList.remove('solved-nudge');
}

function renderState(state, { fromWelcome = false } = {}) {
  const me = state.players.find((p) => p.id === (state.you?.id || playerId));
  if (me) {
    myDisplayName = me.name;
    playNameChip.textContent = me.name;
    playNameChip.classList.remove('hidden');
  }
  playRoomChip.textContent = `Room ${state.roomId}`;
  playRoomChip.classList.remove('hidden');
  playLeaveBtn.classList.remove('hidden');

  const roundChanged = state.roundNumber !== lastRoundNumber;
  if (roundChanged) {
    lastRoundNumber = state.roundNumber;
    solvedPoints = null;
    clearChildren(playFeed);
    clearPrivateNudge();
    guessInput.value = '';
    guessInput.disabled = false;
    guessSubmit.disabled = false;
  }

  if (state.phase === 'lobby') {
    timerCtrl.stop();
    stopIntermissionCountdown();
    canvasCtrl.setInteractive(false);
    showOnly(viewLobby);
    lobbyGreeting.textContent = `You're in, ${myDisplayName || 'Player'}!`;
    lobbyRoomName.textContent = state.name;
    lobbyRoomCode.textContent = state.roomId;

    const connectedPlayers = state.players.filter((p) => p.connected);
    const connectedCount = connectedPlayers.length;
    playPlayerCount.textContent = String(connectedCount);

    clearChildren(lobbyPlayersEl);
    for (const p of connectedPlayers) {
      const li = el('li', { className: 'feed-item' });
      const label = p.id === state.leaderId && state.autoAdvance
        ? `${p.name} (Room Leader)`
        : p.name;
      li.appendChild(el('span', { textContent: label }));
      if (p.id === (state.you?.id || playerId)) {
        li.appendChild(el('span', { className: 'chip', textContent: 'You' }));
      }
      lobbyPlayersEl.appendChild(li);
    }

    const isLeader = Boolean(state.autoAdvance && state.you?.isLeader);
    if (isLeader) {
      lobbyLeaderActions.classList.remove('hidden');
      lobbyStartBtn.disabled = connectedCount < 2;
      lobbyStatus.textContent = connectedCount < 2
        ? 'Share the Room ID or invite link — need at least 2 players to start.'
        : 'Ready! Tap Start Game when everyone has joined.';
    } else {
      lobbyLeaderActions.classList.add('hidden');
      if (state.autoAdvance) {
        const leader = connectedPlayers.find((p) => p.id === state.leaderId);
        lobbyStatus.textContent = leader
          ? `Waiting for ${leader.name} to start the game…`
          : 'Waiting for room leader to start…';
      } else {
        lobbyStatus.textContent = 'Waiting for host to start…';
      }
    }
    return;
  }

  if (state.phase === 'live' || state.phase === 'ended' || state.phase === 'revealed') {
    showOnly(viewRound);
    const round = state.round;
    const isDrawer = Boolean(state.you?.isDrawer);
    const isLive = state.phase === 'live';
    const isSolved = Boolean(state.you?.solved);

    playRoundLabel.textContent = `Round ${state.roundNumber} / ${state.totalRounds}`;
    playDrawerName.textContent = round ? round.drawerName : '';

    timerCtrl.sync({
      endsAt: round?.endsAt,
      serverNow: round?.serverNow,
      remainingMs: round?.remainingMs,
      isLive,
    });

    canvasCtrl.setInteractive(isDrawer && isLive);

    // Avoid clobbering the active drawer's in-progress local stroke on routine score snapshots.
    if (fromWelcome || roundChanged || !isDrawer || !isLive) {
      canvasCtrl.renderAll(round ? round.strokes : []);
    }

    // Drawer banner & toolbar
    if (isDrawer && isLive) {
      drawerBanner.classList.remove('hidden');
      drawerWordEl.textContent = round && round.word ? round.word : '';
      drawerToolbar.classList.remove('hidden');
      playMaskEl.classList.add('hidden');
      playMaskEl.textContent = '';
    } else {
      drawerBanner.classList.add('hidden');
      drawerWordEl.textContent = '';
      drawerToolbar.classList.add('hidden');
      playMaskEl.classList.remove('hidden');
      playMaskEl.textContent = round ? formatMask(round.mask) : '';
    }

    // Guesser input box
    if (!isDrawer && isLive) {
      guesserControls.classList.remove('hidden');
      guessInput.disabled = isSolved;
      guessSubmit.disabled = isSolved;
      if (isSolved) {
        const msg = solvedPoints !== null ? `You got it! +${solvedPoints}` : 'You got it!';
        showPrivateNudge(msg, { solved: true });
      }
    } else {
      guesserControls.classList.add('hidden');
    }

    // Ended / Revealed banner
    stopIntermissionCountdown();
    if (state.phase === 'ended' || state.phase === 'revealed') {
      playEndedBanner.classList.remove('hidden');
      if (state.phase === 'revealed' && round && round.word) {
        playRevealedWrap.classList.remove('hidden');
        playRevealedWord.textContent = round.word;
        if (state.autoAdvance && round.nextAt) {
          const isFinalNext = state.roundNumber >= state.totalRounds;
          const prefix = isFinalNext ? 'Final leaderboard in' : 'Next round starting in';
          const skew = (round.serverNow || Date.now()) - Date.now();
          const updateIntermission = () => {
            const remSec = Math.max(1, Math.ceil((round.nextAt - (Date.now() + skew)) / 1000));
            playEndedWaiting.textContent = `${prefix} ${remSec}s…`;
          };
          playEndedWaiting.classList.remove('hidden');
          updateIntermission();
          intermissionTimer = window.setInterval(updateIntermission, 250);
        } else {
          playEndedWaiting.classList.add('hidden');
        }
      } else {
        playRevealedWrap.classList.add('hidden');
        playRevealedWord.textContent = '';
        playEndedWaiting.textContent = 'Waiting for host…';
        playEndedWaiting.classList.remove('hidden');
      }
    } else {
      playEndedBanner.classList.add('hidden');
      playRevealedWrap.classList.add('hidden');
      playRevealedWord.textContent = '';
    }
    return;
  }

  if (state.phase === 'final') {
    timerCtrl.stop();
    stopIntermissionCountdown();
    canvasCtrl.setInteractive(false);
    showOnly(viewFinal);
    renderLeaderboard(playLeaderboard, state.leaderboard || [], {
      highlightName: myDisplayName,
    });
    const canRestart = Boolean(state.autoAdvance && state.you?.isLeader);
    finalRestartBtn.classList.toggle('hidden', !canRestart);
  }
}

function connectPlayerWs({ targetRoomId, name = null, token = null }) {
  if (wsClient) {
    wsClient.close();
    wsClient = null;
  }
  roomId = targetRoomId;
  playerToken = token;

  wsClient = createWsClient({
    getHello: () => {
      if (playerToken) {
        return { t: 'hello', role: 'player', roomId, playerToken };
      }
      return { t: 'hello', role: 'player', roomId, name };
    },
    onMessage: (msg) => {
      switch (msg.t) {
        case 'welcome':
          joined = true;
          joinError.textContent = '';
          playerId = msg.playerId;
          playerToken = msg.playerToken;
          saveSession();
          renderState(msg.state, { fromWelcome: true });
          break;
        case 'state':
          renderState(msg.state);
          break;
        case 'stroke:start':
          canvasCtrl.applyRemoteStart(msg);
          break;
        case 'stroke:points':
          canvasCtrl.applyRemotePoints(msg);
          break;
        case 'stroke:end':
          canvasCtrl.applyRemoteEnd(msg);
          break;
        case 'undo':
          canvasCtrl.undo(msg.strokeId);
          break;
        case 'clear':
          canvasCtrl.clear();
          break;
        case 'round:tick':
          timerCtrl.tick(msg);
          break;
        case 'hint':
          playMaskEl.textContent = formatMask(msg.mask);
          break;
        case 'feed':
          appendFeed(msg);
          break;
        case 'private':
          if (msg.kind === 'close') {
            showPrivateNudge(msg.text || 'So close!', { solved: false });
          } else if (msg.kind === 'solved') {
            solvedPoints = msg.points;
            showPrivateNudge(`You got it! +${msg.points}`, { solved: true });
            guessInput.disabled = true;
            guessSubmit.disabled = true;
          }
          break;
        case 'error': {
          const text = friendlyError(msg.code, msg.message);
          if (!joined) {
            if (wsClient) {
              wsClient.close();
              wsClient = null;
            }
            if (msg.code === 'INVALID_TOKEN' || msg.code === 'ROOM_NOT_FOUND') {
              clearSession();
              playerToken = null;
            }
            if (token) {
              // Silent fallback to join form if stored session expired
              showOnly(viewJoin);
            } else {
              joinError.textContent = text;
            }
          } else {
            snackbar.show(text, { isError: true });
          }
          break;
        }
        default:
          break;
      }
    },
  });

  wsClient.connect();
}

joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  joinError.textContent = '';
  const cleanRoom = joinRoomInput.value.trim().toUpperCase();
  const cleanName = joinNameInput.value.trim();

  if (!cleanRoom) {
    joinError.textContent = 'Please enter a Room ID.';
    return;
  }
  if (!cleanName) {
    joinError.textContent = 'Please enter a display name.';
    return;
  }

  joinRoomInput.value = cleanRoom;
  joined = false;
  clearSession();
  connectPlayerWs({ targetRoomId: cleanRoom, name: cleanName });
});

guessForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (guessInput.disabled || !wsClient) return;
  const text = guessInput.value.trim();
  if (!text) return;
  if (!privateMsgEl.classList.contains('solved-nudge')) {
    clearPrivateNudge();
  }
  wsClient.send({ t: 'guess', text });
  guessInput.value = '';
});

function leaveGame() {
  if (wsClient) {
    wsClient.send({ t: 'player:leave' });
    wsClient.close();
    wsClient = null;
  }
  clearSession();
  joined = false;
  roomId = '';
  playerId = null;
  playerToken = null;
  myDisplayName = '';
  lastRoundNumber = 0;
  solvedPoints = null;
  timerCtrl.stop();
  stopIntermissionCountdown();
  canvasCtrl.setInteractive(false);
  canvasCtrl.clear();
  clearChildren(playFeed);
  clearPrivateNudge();
  playRoomChip.textContent = '';
  playRoomChip.classList.add('hidden');
  playNameChip.textContent = '';
  playNameChip.classList.add('hidden');
  playLeaveBtn.classList.add('hidden');
  joinError.textContent = '';
  joinRoomInput.value = '';
  showOnly(viewJoin);
  snackbar.show('You left the game.');
}

playLeaveBtn.addEventListener('click', leaveGame);

lobbyCopyLinkBtn.addEventListener('click', async () => {
  if (!roomId) return;
  const inviteUrl = `${window.location.origin}/play?room=${encodeURIComponent(roomId)}`;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    snackbar.show('Invite link copied! Share it with friends.');
  } catch {
    snackbar.show(`Share this code: ${roomId}`);
  }
});

lobbyStartBtn.addEventListener('click', () => {
  if (wsClient) {
    wsClient.send({ t: 'player:start' });
  }
});

finalRestartBtn.addEventListener('click', () => {
  if (wsClient) {
    wsClient.send({ t: 'player:restart' });
  }
});

switchToJoinBtn.addEventListener('click', () => {
  createError.textContent = '';
  showOnly(viewJoin);
});

switchToCreateBtn.addEventListener('click', () => {
  joinError.textContent = '';
  showOnly(viewCreate);
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  createError.textContent = '';
  const cleanName = createNameInput.value.trim();
  if (!cleanName) {
    createError.textContent = 'Please enter a display name.';
    return;
  }
  const packId = createPackSelect.value || 'everyday';
  const rounds = Number.parseInt(createRoundsSelect.value || '6', 10);

  createSubmit.disabled = true;
  try {
    const resp = await fetch('/api/rooms/public', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `${cleanName}'s Room`,
        packId,
        rounds,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.roomId) {
      createError.textContent = data.message || 'Could not create room. Please try again.';
      return;
    }
    const newRoomId = data.roomId;
    const url = new URL(window.location.href);
    url.searchParams.delete('mode');
    url.searchParams.set('room', newRoomId);
    window.history.replaceState({}, '', url.toString());

    joined = false;
    clearSession();
    connectPlayerWs({ targetRoomId: newRoomId, name: cleanName });
  } catch {
    createError.textContent = 'Network error creating room. Please try again.';
  } finally {
    createSubmit.disabled = false;
  }
});

async function loadPacks() {
  try {
    const resp = await fetch('/api/packs');
    const packs = await resp.json();
    if (!Array.isArray(packs) || packs.length === 0) return;
    clearChildren(createPackSelect);
    for (const p of packs) {
      createPackSelect.appendChild(el('option', { value: p.id, textContent: p.label }));
    }
  } catch {
    // Keep the static default options already rendered in HTML
  }
}

function init() {
  const params = new URLSearchParams(window.location.search);
  const mode = (params.get('mode') || '').trim().toLowerCase();
  const queryRoom = (params.get('room') || '').trim().toUpperCase();
  if (queryRoom) {
    joinRoomInput.value = queryRoom;
  }
  const randomName = generateRandomName();
  joinNameInput.value = randomName;
  createNameInput.value = randomName;
  loadPacks();

  const saved = loadSavedSession();
  if (mode === 'create' && !queryRoom) {
    showOnly(viewCreate);
  } else if (saved && (!queryRoom || queryRoom === saved.roomId)) {
    joinRoomInput.value = saved.roomId;
    connectPlayerWs({ targetRoomId: saved.roomId, token: saved.playerToken });
  } else {
    showOnly(viewJoin);
  }
}

init();
