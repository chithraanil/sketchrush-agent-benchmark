import { createCanvasController } from './canvas.js';
import {
  clearChildren,
  createSnackbar,
  createTimerController,
  createWsClient,
  el,
  formatMask,
  friendlyError,
  renderLeaderboard,
} from './common.js';

const HOST_ROOM_KEY = 'sr_host_room';

const viewLogin = document.getElementById('view-login');
const viewCreate = document.getElementById('view-create');
const viewLobby = document.getElementById('view-lobby');
const viewRound = document.getElementById('view-round');
const viewFinal = document.getElementById('view-final');

const hostRoomChip = document.getElementById('host-room-chip');
const hostLogoutBtn = document.getElementById('host-logout-btn');

const loginForm = document.getElementById('login-form');
const passcodeInput = document.getElementById('host-passcode-input');
const hostError = document.getElementById('host-error');

const createForm = document.getElementById('create-form');
const gameNameInput = document.getElementById('game-name-input');
const packSelect = document.getElementById('pack-select');
const roundsSelect = document.getElementById('rounds-select');
const createError = document.getElementById('create-error');

const lobbyGameName = document.getElementById('lobby-game-name');
const lobbyRoomId = document.getElementById('lobby-room-id');
const lobbyPlayerCount = document.getElementById('lobby-player-count');
const lobbyPlayerList = document.getElementById('lobby-player-list');
const showWallLink = document.getElementById('show-wall-link');
const startGameBtn = document.getElementById('start-game-btn');
const lobbyStartHint = document.getElementById('lobby-start-hint');

const hostRoundLabel = document.getElementById('host-round-label');
const hostDrawerName = document.getElementById('host-drawer-name');
const hostTimerEl = document.getElementById('host-timer');
const hostSecretWord = document.getElementById('host-secret-word');
const hostCanvasEl = document.getElementById('host-canvas');
const hostMaskEl = document.getElementById('host-mask');
const hostSummaryCard = document.getElementById('host-summary-card');
const hostSummaryWord = document.getElementById('host-summary-word');
const hostSummarySolvers = document.getElementById('host-summary-solvers');
const hostSummaryBonus = document.getElementById('host-summary-bonus');
const revealWordBtn = document.getElementById('reveal-word-btn');
const nextRoundBtn = document.getElementById('next-round-btn');
const showLeaderboardBtn = document.getElementById('show-leaderboard-btn');
const hostSolvedBadges = document.getElementById('host-solved-badges');
const hostFeed = document.getElementById('host-feed');

const hostLeaderboard = document.getElementById('host-leaderboard');
const hostNewGameBtn = document.getElementById('host-new-game-btn');

const snackbar = createSnackbar(document.getElementById('snackbar'));
const timerCtrl = createTimerController(hostTimerEl);
const canvasCtrl = createCanvasController(hostCanvasEl, { interactive: false });

let activeRoomId = null;
let lastRoundNumber = 0;
let wsClient = null;
let packsLoaded = false;

function showOnly(targetView) {
  for (const v of [viewLogin, viewCreate, viewLobby, viewRound, viewFinal]) {
    v.classList.toggle('hidden', v !== targetView);
  }
}

async function loadPacks() {
  if (packsLoaded) return;
  const res = await fetch('/api/packs');
  if (!res.ok) return;
  const packs = await res.json();
  clearChildren(packSelect);
  for (const pack of packs) {
    packSelect.appendChild(el('option', { value: pack.id, textContent: pack.label }));
  }
  packsLoaded = true;
}

function appendFeed(msg) {
  if (msg.kind === 'system') {
    hostFeed.appendChild(el('li', { className: 'feed-item feed-item-system', textContent: msg.text }));
  } else {
    hostFeed.appendChild(
      el(
        'li',
        { className: 'feed-item' },
        el('span', { className: 'feed-sender', textContent: `${msg.name}:` }),
        document.createTextNode(msg.text),
      ),
    );
  }
  hostFeed.scrollTop = hostFeed.scrollHeight;
}

function renderSolvedBadges(players) {
  clearChildren(hostSolvedBadges);
  const solved = players.filter((p) => p.solved);
  if (solved.length === 0) {
    hostSolvedBadges.appendChild(el('span', { className: 'helper-note', textContent: 'No one yet' }));
    return;
  }
  for (const p of solved) {
    hostSolvedBadges.appendChild(el('span', { className: 'chip chip-success', textContent: p.name }));
  }
}

function renderState(state) {
  hostRoomChip.textContent = `Room ${state.roomId}`;
  hostRoomChip.classList.remove('hidden');

  if (state.roundNumber !== lastRoundNumber) {
    lastRoundNumber = state.roundNumber;
    clearChildren(hostFeed);
  }

  if (state.phase === 'lobby') {
    timerCtrl.stop();
    showOnly(viewLobby);
    lobbyGameName.textContent = state.name;
    lobbyRoomId.textContent = state.roomId;
    showWallLink.href = `/wall/${encodeURIComponent(state.roomId)}`;

    const connectedCount = state.players.filter((p) => p.connected).length;
    lobbyPlayerCount.textContent = String(connectedCount);

    clearChildren(lobbyPlayerList);
    for (const p of state.players) {
      const cls = p.connected ? 'player-item' : 'player-item disconnected';
      lobbyPlayerList.appendChild(el('li', { className: cls, textContent: p.name }));
    }

    lobbyStartHint.textContent =
      connectedCount < 2
        ? 'At least 2 players are needed to start.'
        : 'Ready to start when everyone is in.';
    return;
  }

  if (state.phase === 'live' || state.phase === 'ended' || state.phase === 'revealed') {
    showOnly(viewRound);
    const round = state.round;
    hostRoundLabel.textContent = `Round ${state.roundNumber} / ${state.totalRounds}`;
    hostDrawerName.textContent = round ? round.drawerName : '';
    hostSecretWord.textContent = round && round.word ? round.word : '';
    hostMaskEl.textContent = round ? formatMask(round.mask) : '';

    timerCtrl.sync({
      endsAt: round?.endsAt,
      serverNow: round?.serverNow,
      remainingMs: round?.remainingMs,
      isLive: state.phase === 'live',
    });

    canvasCtrl.renderAll(round ? round.strokes : []);
    renderSolvedBadges(state.players);

    if (state.phase === 'ended' || state.phase === 'revealed') {
      hostSummaryCard.classList.remove('hidden');
      const summary = state.summary;
      hostSummaryWord.textContent =
        summary && summary.word ? `Word: ${summary.word}` : '';

      clearChildren(hostSummarySolvers);
      if (summary && summary.solvers.length > 0) {
        for (const s of summary.solvers) {
          hostSummarySolvers.appendChild(
            el(
              'li',
              { className: 'summary-row' },
              el('span', { textContent: s.name }),
              el('span', { textContent: `+${s.points} pts` }),
            ),
          );
        }
      } else {
        hostSummarySolvers.appendChild(
          el('li', { className: 'helper-note', textContent: 'No players solved this round.' }),
        );
      }
      hostSummaryBonus.textContent = summary
        ? `Drawer bonus (${summary.drawerName}): +${summary.drawerBonus} pts`
        : '';

      revealWordBtn.classList.toggle('hidden', state.phase === 'revealed');
      const isFinalRound = state.roundNumber >= state.totalRounds;
      nextRoundBtn.classList.toggle('hidden', isFinalRound);
      showLeaderboardBtn.classList.toggle('hidden', !isFinalRound);
    } else {
      hostSummaryCard.classList.add('hidden');
    }
    return;
  }

  if (state.phase === 'final') {
    timerCtrl.stop();
    showOnly(viewFinal);
    renderLeaderboard(hostLeaderboard, state.leaderboard || []);
  }
}

function connectHostWs(roomId) {
  if (wsClient) {
    wsClient.close();
    wsClient = null;
  }
  activeRoomId = roomId;
  lastRoundNumber = 0;

  wsClient = createWsClient({
    getHello: () => ({ t: 'hello', role: 'host', roomId: activeRoomId }),
    onMessage: (msg) => {
      switch (msg.t) {
        case 'welcome':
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
          hostMaskEl.textContent = formatMask(msg.mask);
          break;
        case 'feed':
          appendFeed(msg);
          break;
        case 'error': {
          const text = friendlyError(msg.code, msg.message);
          if (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'NOT_HOST') {
            sessionStorage.removeItem(HOST_ROOM_KEY);
            activeRoomId = null;
            hostRoomChip.classList.add('hidden');
            if (wsClient) {
              wsClient.close();
              wsClient = null;
            }
            if (msg.code === 'NOT_HOST') {
              hostLogoutBtn.classList.add('hidden');
              showOnly(viewLogin);
            } else {
              showOnly(viewCreate);
            }
          } else if (msg.code === 'NEED_TWO_PLAYERS') {
            lobbyStartHint.textContent = text;
            snackbar.show(text, { isError: true });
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

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  hostError.textContent = '';
  const passcode = passcodeInput.value;
  try {
    const res = await fetch('/api/host/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      hostError.textContent = friendlyError(body.error, body.message);
      return;
    }
    passcodeInput.value = '';
    hostLogoutBtn.classList.remove('hidden');
    await loadPacks();
    showOnly(viewCreate);
  } catch {
    hostError.textContent = 'Unable to reach server.';
  }
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  createError.textContent = '';
  const name = gameNameInput.value.trim();
  const packId = packSelect.value;
  const rounds = Number.parseInt(roundsSelect.value, 10);

  if (!name) {
    createError.textContent = 'Please enter a game name.';
    return;
  }

  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, packId, rounds }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) {
        hostLogoutBtn.classList.add('hidden');
        showOnly(viewLogin);
        return;
      }
      createError.textContent = friendlyError(body.error, body.message);
      return;
    }
    sessionStorage.setItem(HOST_ROOM_KEY, body.roomId);
    connectHostWs(body.roomId);
  } catch {
    createError.textContent = 'Unable to create game.';
  }
});

startGameBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'host:start' });
});

revealWordBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'host:reveal' });
});

nextRoundBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'host:next' });
});

showLeaderboardBtn.addEventListener('click', () => {
  if (wsClient) wsClient.send({ t: 'host:next' });
});

hostNewGameBtn.addEventListener('click', async () => {
  sessionStorage.removeItem(HOST_ROOM_KEY);
  activeRoomId = null;
  hostRoomChip.classList.add('hidden');
  if (wsClient) {
    wsClient.close();
    wsClient = null;
  }
  await loadPacks();
  showOnly(viewCreate);
});

hostLogoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/host/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  sessionStorage.removeItem(HOST_ROOM_KEY);
  activeRoomId = null;
  hostRoomChip.classList.add('hidden');
  hostLogoutBtn.classList.add('hidden');
  if (wsClient) {
    wsClient.close();
    wsClient = null;
  }
  timerCtrl.stop();
  showOnly(viewLogin);
});

async function init() {
  try {
    const res = await fetch('/api/host/me');
    const data = res.ok ? await res.json() : { authenticated: false };
    if (data.authenticated) {
      hostLogoutBtn.classList.remove('hidden');
      await loadPacks();
      const savedRoom = sessionStorage.getItem(HOST_ROOM_KEY);
      if (savedRoom) {
        connectHostWs(savedRoom);
      } else {
        showOnly(viewCreate);
      }
    } else {
      showOnly(viewLogin);
    }
  } catch {
    showOnly(viewLogin);
  }
}

init();
