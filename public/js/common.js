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

export const BRUSH_SIZES = Object.freeze([
  { label: 'S', value: 0.006 },
  { label: 'M', value: 0.014 },
  { label: 'L', value: 0.03 },
]);

const ANIMALS = [
  'Fox', 'Owl', 'Panda', 'Koala', 'Otter', 'Lynx', 'Hawk', 'Bear',
  'Seal', 'Wolf', 'Deer', 'Wren', 'Hare', 'Duck', 'Swan', 'Frog',
];

export function generateRandomName() {
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  const num = 10 + Math.floor(Math.random() * 90);
  return `Sketch-${animal}-${num}`;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className') {
        node.className = val;
      } else if (key === 'textContent') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          node.dataset[dk] = String(dv);
        }
      } else if (key === 'style' && typeof val === 'object') {
        for (const [sk, sv] of Object.entries(val)) {
          node.style[sk] = sv;
        }
      } else if (key === 'disabled' && val === true) {
        node.disabled = true;
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

export function clearChildren(node) {
  if (node) node.replaceChildren();
}

export function formatMask(mask) {
  if (typeof mask !== 'string') return '';
  return mask
    .split(' ')
    .map((word) => word.split('').join(' '))
    .join('   ');
}

const ERROR_MESSAGES = {
  BAD_PASSCODE: 'Incorrect passcode',
  UNAUTHORIZED: 'Host sign-in is required.',
  NOT_HOST: 'Only the room host can perform this action.',
  NEED_TWO_PLAYERS: 'At least 2 players are needed to start.',
  ROOM_NOT_FOUND: 'Room not found. Check the code.',
  ROOM_STARTED: 'This game has already started.',
  ROOM_FULL: 'This room is full.',
  INVALID_NAME: 'Please enter a valid name.',
  INVALID_PACK: 'Please select a valid word pack.',
  INVALID_ROUNDS: 'Please select 3, 6, or 10 rounds.',
  NOT_DRAWER: 'Only the active drawer can draw.',
  ROUND_LOCKED: 'This round has ended.',
  DRAWER_CANNOT_GUESS: 'The active drawer cannot guess.',
  ALREADY_SOLVED: 'You already guessed the word!',
  EMPTY_GUESS: 'Type a guess first.',
  GUESS_TOO_LONG: 'Guess must be 60 characters or fewer.',
  DUPLICATE_GUESS: 'You already tried that guess.',
  RATE_LIMITED: 'Too many requests. Please slow down.',
  INVALID_TOKEN: 'Session expired. Please join again.',
};

export function friendlyError(code, fallback) {
  if (code && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code)) {
    return ERROR_MESSAGES[code];
  }
  return fallback || 'Something went wrong.';
}

export function createSnackbar(node) {
  let timerId = null;
  function show(message, { isError = false, durationMs = 3500 } = {}) {
    if (!node) return;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    node.textContent = message;
    node.classList.remove('hidden', 'snackbar-error');
    if (isError) node.classList.add('snackbar-error');
    timerId = window.setTimeout(() => {
      node.classList.add('hidden');
      timerId = null;
    }, durationMs);
  }
  return { show };
}

export function createTimerController(timerEl) {
  let endsAt = 0;
  let clockOffsetMs = 0; // serverNow - Date.now()
  let active = false;
  let rafId = null;
  let lastSeconds = null;

  function render() {
    if (!timerEl) return;
    if (!active) {
      timerEl.textContent = '0s';
      timerEl.classList.remove('timer-urgent');
      return;
    }
    const serverEstNow = Date.now() + clockOffsetMs;
    const remainingMs = Math.max(0, endsAt - serverEstNow);
    const secs = Math.ceil(remainingMs / 1000);
    if (secs !== lastSeconds) {
      lastSeconds = secs;
      timerEl.textContent = `${secs}s`;
    }
    if (remainingMs > 0 && remainingMs < 10000) {
      timerEl.classList.add('timer-urgent');
    } else {
      timerEl.classList.remove('timer-urgent');
    }
    if (remainingMs > 0) {
      rafId = window.requestAnimationFrame(render);
    } else {
      rafId = null;
    }
  }

  function stop() {
    active = false;
    lastSeconds = null;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerEl) {
      timerEl.textContent = '0s';
      timerEl.classList.remove('timer-urgent');
    }
  }

  function sync({ endsAt: nextEndsAt, serverNow, remainingMs, isLive }) {
    if (!isLive) {
      stop();
      return;
    }
    if (typeof serverNow === 'number') {
      clockOffsetMs = serverNow - Date.now();
    }
    if (typeof nextEndsAt === 'number') {
      endsAt = nextEndsAt;
    } else if (typeof remainingMs === 'number') {
      endsAt = Date.now() + clockOffsetMs + remainingMs;
    }
    active = true;
    lastSeconds = null;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    render();
  }

  function tick({ remainingMs, serverNow }) {
    if (!active) return;
    if (typeof serverNow === 'number') {
      clockOffsetMs = serverNow - Date.now();
      if (typeof remainingMs === 'number') {
        endsAt = serverNow + remainingMs;
      }
    } else if (typeof remainingMs === 'number') {
      endsAt = Date.now() + clockOffsetMs + remainingMs;
    }
  }

  return { sync, tick, stop };
}

export function createWsClient({ getHello, onMessage, onOpen, onClose }) {
  let ws = null;
  let closedManually = false;
  let reconnectTimer = null;
  let backoffMs = 500;

  function wsUrl() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }

  function connect() {
    closedManually = false;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    ws = new WebSocket(wsUrl());

    ws.addEventListener('open', () => {
      backoffMs = 500;
      const hello = getHello();
      if (hello) {
        send(hello);
      }
      if (typeof onOpen === 'function') onOpen();
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (typeof onMessage === 'function') onMessage(msg);
    });

    ws.addEventListener('close', () => {
      ws = null;
      if (typeof onClose === 'function') onClose();
      if (!closedManually) {
        const delay = backoffMs;
        backoffMs = Math.min(5000, backoffMs * 2);
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delay);
      }
    });
  }

  function send(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function close() {
    closedManually = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
  }

  return { connect, send, close };
}

export function renderLeaderboard(containerEl, rows, { highlightName = null, showPodium = false } = {}) {
  clearChildren(containerEl);
  if (!Array.isArray(rows) || rows.length === 0) {
    containerEl.appendChild(el('p', { className: 'helper-note', textContent: 'No players scored yet.' }));
    return;
  }

  if (showPodium) {
    const top3 = rows.slice(0, 3);
    const podium = el('div', { className: 'podium-grid' });
    for (const row of top3) {
      podium.appendChild(
        el(
          'div',
          { className: `podium-card podium-${row.rank}` },
          el('div', { className: 'podium-rank', textContent: `#${row.rank}` }),
          el('div', { className: 'podium-name', textContent: row.name }),
          el('div', { className: 'podium-score', textContent: `${row.score} pts` }),
        ),
      );
    }
    containerEl.appendChild(podium);
  }

  const tbody = el('tbody');
  for (const row of rows) {
    const classes = [];
    if (row.rank <= 3) classes.push(`rank-${row.rank}`);
    if (highlightName && row.name === highlightName) classes.push('row-you');
    tbody.appendChild(
      el(
        'tr',
        { className: classes.join(' ') },
        el('td', { textContent: `#${row.rank}` }),
        el('td', { textContent: row.name }),
        el('td', { textContent: String(row.wordsGuessed) }),
        el('td', { textContent: `${row.score}` }),
      ),
    );
  }

  const table = el(
    'table',
    { className: 'leaderboard-table' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { textContent: 'Rank' }),
        el('th', { textContent: 'Display Name' }),
        el('th', { textContent: 'Words Guessed' }),
        el('th', { textContent: 'Total Score' }),
      ),
    ),
    tbody,
  );
  containerEl.appendChild(table);
}
