import { PALETTE } from './common.js';

const BATCH_MS = 30;
const MAX_BATCH_POINTS = 200;
const MAX_POINTS_PER_STROKE = 2000;

function clamp01(n) {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Shared 4:3 DPR-aware normalized canvas controller for drawer, guesser, host, and wallboard.
 */
export function createCanvasController(
  canvasEl,
  { interactive = false, onStrokeStart = null, onStrokePoints = null, onStrokeEnd = null } = {},
) {
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  canvasEl.style.touchAction = 'none';
  canvasEl.style.userSelect = 'none';

  let isInteractive = Boolean(interactive);
  let tool = 'pen';
  let color = PALETTE[0];
  let size = 0.014;

  /** @type {Array<{ id: string, tool: 'pen'|'eraser', color: string, size: number, points: Array<[number, number]> }>} */
  let strokes = [];
  let strokeSeq = 0;

  // Active local pointer drawing state
  let activePointerId = null;
  let activeStroke = null;
  let pendingPoints = [];
  let batchTimer = null;

  function updateCursorClass() {
    if (isInteractive) {
      canvasEl.classList.add('interactive');
    } else {
      canvasEl.classList.remove('interactive');
    }
  }
  updateCursorClass();

  function syncBackingStore() {
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
      canvasEl.width = targetW;
      canvasEl.height = targetH;
      return true;
    }
    return false;
  }

  function renderStroke(stroke) {
    if (!ctx || canvasEl.width === 0 || canvasEl.height === 0) return;
    const pts = stroke.points;
    if (!pts || pts.length === 0) return;

    const w = canvasEl.width;
    const h = canvasEl.height;
    const lineWidth = Math.max(1, stroke.size * w);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    if (stroke.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.fillStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
    }

    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * w, pts[0][1] * h, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (pts.length === 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
      ctx.lineTo(pts[1][0] * w, pts[1][1] * h);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
      for (let i = 1; i < pts.length - 1; i++) {
        const cx = pts[i][0] * w;
        const cy = pts[i][1] * h;
        const nx = pts[i + 1][0] * w;
        const ny = pts[i + 1][1] * h;
        const mx = (cx + nx) / 2;
        const my = (cy + ny) / 2;
        ctx.quadraticCurveTo(cx, cy, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0] * w, last[1] * h);
      ctx.stroke();
    }

    ctx.restore();
  }

  function renderAll(nextStrokes) {
    if (Array.isArray(nextStrokes)) {
      strokes = nextStrokes.map((s) => ({
        id: s.id,
        tool: s.tool,
        color: s.color,
        size: s.size,
        points: Array.isArray(s.points) ? s.points.map(([x, y]) => [x, y]) : [],
      }));
    }
    syncBackingStore();
    if (!ctx || canvasEl.width === 0 || canvasEl.height === 0) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    for (const stroke of strokes) {
      renderStroke(stroke);
    }
  }

  function resize() {
    syncBackingStore();
    renderAll();
  }

  const resizeObserver = new ResizeObserver(() => {
    if (syncBackingStore()) {
      renderAll();
    }
  });
  resizeObserver.observe(canvasEl);

  function flushPendingPoints() {
    if (!activeStroke || pendingPoints.length === 0) return;
    const batch = pendingPoints;
    pendingPoints = [];
    if (typeof onStrokePoints === 'function') {
      onStrokePoints({ id: activeStroke.id, points: batch });
    }
  }

  function stopBatchTimer() {
    if (batchTimer !== null) {
      window.clearInterval(batchTimer);
      batchTimer = null;
    }
  }

  function finishLocalStroke(pointerId) {
    if (!activeStroke) return;
    flushPendingPoints();
    stopBatchTimer();
    const finishedId = activeStroke.id;
    activeStroke = null;
    activePointerId = null;
    if (pointerId !== undefined) {
      try {
        if (canvasEl.hasPointerCapture(pointerId)) {
          canvasEl.releasePointerCapture(pointerId);
        }
      } catch {
        // ignore synthetic event capture release errors
      }
    }
    if (typeof onStrokeEnd === 'function') {
      onStrokeEnd({ id: finishedId });
    }
  }

  function getNormalizedPoint(event) {
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = round4(clamp01((event.clientX - rect.left) / rect.width));
    const y = round4(clamp01((event.clientY - rect.top) / rect.height));
    return [x, y];
  }

  function handlePointerDown(event) {
    if (!isInteractive) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (activePointerId !== null) return;

    event.preventDefault();
    syncBackingStore();
    const pt = getNormalizedPoint(event);
    if (!pt) return;

    activePointerId = event.pointerId;
    try {
      canvasEl.setPointerCapture(event.pointerId);
    } catch {
      // ignore if pointer cannot be captured
    }

    const id = `s_${Date.now().toString(36)}_${++strokeSeq}`;
    const stroke = {
      id,
      tool,
      color,
      size,
      points: [pt],
    };
    activeStroke = stroke;
    pendingPoints = [];
    strokes.push(stroke);
    renderStroke(stroke);

    if (typeof onStrokeStart === 'function') {
      onStrokeStart({ id, tool, color, size, x: pt[0], y: pt[1] });
    }

    stopBatchTimer();
    batchTimer = window.setInterval(() => {
      flushPendingPoints();
    }, BATCH_MS);
  }

  function handlePointerMove(event) {
    if (!isInteractive || !activeStroke || event.pointerId !== activePointerId) return;
    event.preventDefault();
    if (activeStroke.points.length >= MAX_POINTS_PER_STROKE) return;

    const pt = getNormalizedPoint(event);
    if (!pt) return;
    const prev = activeStroke.points[activeStroke.points.length - 1];
    if (prev && prev[0] === pt[0] && prev[1] === pt[1]) return;

    activeStroke.points.push(pt);
    pendingPoints.push(pt);
    renderStroke(activeStroke);

    if (pendingPoints.length >= MAX_BATCH_POINTS) {
      flushPendingPoints();
    }
  }

  function handlePointerUpOrCancel(event) {
    if (!activeStroke || event.pointerId !== activePointerId) return;
    event.preventDefault();
    finishLocalStroke(event.pointerId);
  }

  canvasEl.addEventListener('pointerdown', handlePointerDown);
  canvasEl.addEventListener('pointermove', handlePointerMove);
  canvasEl.addEventListener('pointerup', handlePointerUpOrCancel);
  canvasEl.addEventListener('pointercancel', handlePointerUpOrCancel);

  function setInteractive(next) {
    const nextBool = Boolean(next);
    if (!nextBool && activeStroke) {
      finishLocalStroke(activePointerId);
    }
    isInteractive = nextBool;
    updateCursorClass();
  }

  function setTool(nextTool) {
    if (nextTool === 'pen' || nextTool === 'eraser') {
      tool = nextTool;
    }
  }

  function setColor(nextColor) {
    color = nextColor;
    tool = 'pen';
  }

  function setSize(nextSize) {
    size = nextSize;
  }

  function applyRemoteStart(msg) {
    syncBackingStore();
    const stroke = {
      id: msg.id,
      tool: msg.tool,
      color: msg.color,
      size: msg.size,
      points: [[msg.x, msg.y]],
    };
    strokes.push(stroke);
    renderStroke(stroke);
  }

  function applyRemotePoints(msg) {
    if (!Array.isArray(msg.points) || msg.points.length === 0) return;
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i].id === msg.id) {
        for (const pt of msg.points) {
          strokes[i].points.push([pt[0], pt[1]]);
        }
        renderStroke(strokes[i]);
        break;
      }
    }
  }

  function applyRemoteEnd() {
    // Stroke is already rendered incrementally.
  }

  function undo(strokeId) {
    if (strokeId) {
      const idx = strokes.findIndex((s) => s.id === strokeId);
      if (idx !== -1) {
        strokes.splice(idx, 1);
      }
    } else if (strokes.length > 0) {
      strokes.pop();
    }
    renderAll();
  }

  function clear() {
    if (activeStroke) {
      stopBatchTimer();
      activeStroke = null;
      activePointerId = null;
      pendingPoints = [];
    }
    strokes = [];
    renderAll();
  }

  function destroy() {
    stopBatchTimer();
    resizeObserver.disconnect();
    canvasEl.removeEventListener('pointerdown', handlePointerDown);
    canvasEl.removeEventListener('pointermove', handlePointerMove);
    canvasEl.removeEventListener('pointerup', handlePointerUpOrCancel);
    canvasEl.removeEventListener('pointercancel', handlePointerUpOrCancel);
  }

  return {
    setInteractive,
    setTool,
    setColor,
    setSize,
    renderAll,
    resize,
    applyRemoteStart,
    applyRemotePoints,
    applyRemoteEnd,
    undo,
    clear,
    destroy,
  };
}
