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

const viewError = document.getElementById('view-error');
const viewLobby = document.getElementById('view-lobby');
const viewRound = document.getElementById('view-round');
const viewFinal = document.getElementById('view-final');

const wallTitle = document.getElementById('wall-title');
const wallRoomChip = document.getElementById('wall-room-chip');
const wallErrorText = document.getElementById('wall-error-text');

const wallGameName = document.getElementById('wall-game-name');
const wallRoomIdEl = document.getElementById('wall-room-id');
const wallJoinUrl = document.getElementById('wall-join-url');
const wallPlayerCount = document.getElementById('wall-player-count');

const wallRoundLabel = document.getElementById('wall-round-label');
const wallDrawerName = document.getElementById('wall-drawer-name');
const wallTimerEl = document.getElementById('wall-timer');
const wallEndedBanner = document.getElementById('wall-ended-banner');
const wallRevealedWrap = document.getElementById('wall-revealed-wrap');
const wallRevealedWord = document.getElementById('wall-revealed-word');
const wallCanvasEl = document.getElementById('wall-canvas');
const wallMaskEl = document.getElementById('wall-mask');
const wallSolvedBadges = document.getElementById('wall-solved-badges');
const wallLeaderboard = document.getElementById('wall-leaderboard');

const snackbar = createSnackbar(document.getElementById('snackbar'));
const timerCtrl = createTimerController(wallTimerEl);
const canvasCtrl = createCanvasController(wallCanvasEl, { interactive: false });

function showOnly(targetView) {
  for (const v of [viewError, viewLobby, viewRound, viewFinal]) {
    v.classList.toggle('hidden', v !== targetView);
  }
}

function getRoomIdFromPath() {
  const match = window.location.pathname.match(/^\/wall\/([^/]+)/);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]).trim().toUpperCase();
  } catch {
    return match[1].trim().toUpperCase();
  }
}

function renderSolvedBadges(players) {
  clearChildren(wallSolvedBadges);
  const solved = players.filter((p) => p.solved);
  if (solved.length === 0) {
    wallSolvedBadges.appendChild(el('span', { className: 'helper-note', textContent: 'Waiting for guesses…' }));
    return;
  }
  for (const p of solved) {
    wallSolvedBadges.appendChild(
      el('span', { className: 'chip chip-success', textContent: p.name }),
    );
  }
}

function renderState(state) {
  wallTitle.textContent = state.name || 'SketchRush';
  wallRoomChip.textContent = `Room ${state.roomId}`;
  wallRoomChip.classList.remove('hidden');

  if (state.phase === 'lobby') {
    timerCtrl.stop();
    showOnly(viewLobby);
    wallGameName.textContent = state.name;
    wallRoomIdEl.textContent = state.roomId;
    wallJoinUrl.textContent = `Join at ${window.location.origin}/play`;
    const connectedCount = state.players.filter((p) => p.connected).length;
    wallPlayerCount.textContent = String(connectedCount);
    return;
  }

  if (state.phase === 'live' || state.phase === 'ended' || state.phase === 'revealed') {
    showOnly(viewRound);
    const round = state.round;
    wallRoundLabel.textContent = `Round ${state.roundNumber} / ${state.totalRounds}`;
    wallDrawerName.textContent = round ? round.drawerName : '';
    wallMaskEl.textContent = round ? formatMask(round.mask) : '';

    timerCtrl.sync({
      endsAt: round?.endsAt,
      serverNow: round?.serverNow,
      remainingMs: round?.remainingMs,
      isLive: state.phase === 'live',
    });

    canvasCtrl.renderAll(round ? round.strokes : []);
    renderSolvedBadges(state.players);

    if (state.phase === 'ended' || state.phase === 'revealed') {
      wallEndedBanner.classList.remove('hidden');
      if (state.phase === 'revealed' && round && round.word) {
        wallRevealedWrap.classList.remove('hidden');
        wallRevealedWord.textContent = round.word;
      } else {
        wallRevealedWrap.classList.add('hidden');
        wallRevealedWord.textContent = '';
      }
    } else {
      wallEndedBanner.classList.add('hidden');
      wallRevealedWrap.classList.add('hidden');
      wallRevealedWord.textContent = '';
    }
    return;
  }

  if (state.phase === 'final') {
    timerCtrl.stop();
    showOnly(viewFinal);
    renderLeaderboard(wallLeaderboard, state.leaderboard || [], { showPodium: true });
  }
}

function init() {
  const roomId = getRoomIdFromPath();
  if (!roomId) {
    wallErrorText.textContent = 'Missing room code.';
    showOnly(viewError);
    return;
  }

  const wsClient = createWsClient({
    getHello: () => ({ t: 'hello', role: 'wall', roomId }),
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
          wallMaskEl.textContent = formatMask(msg.mask);
          break;
        case 'error': {
          const text = friendlyError(msg.code, msg.message);
          if (msg.code === 'ROOM_NOT_FOUND') {
            wallErrorText.textContent = text;
            showOnly(viewError);
            wsClient.close();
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

init();
