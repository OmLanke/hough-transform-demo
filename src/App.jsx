import { useState, useEffect, useRef, useCallback } from 'react';

// ─── CONSTANTS & PALETTE ────────────────────────────────────────────────────
const BG        = '#0A0A0F';
const CANVAS_BG = '#0D0D1A';
const CYAN      = '#00E5FF';
const AMBER     = '#FFB300';
const GREEN     = '#00FF88';

const PALETTE   = ['#00FF88', '#FF6B6B', '#FFB300', '#00E5FF', '#FF88FF'];

const IMG_W = 560;
const IMG_H = 420;
const DIAG  = Math.sqrt(IMG_W * IMG_W + IMG_H * IMG_H); // ~700
const THETA_STEPS = 500;   // for smooth curve drawing
const ACC_THETA   = 180;   // accumulator columns
const ACC_RHO     = 200;   // accumulator rows

// Precompute trig lookup tables once at module load
const COS_LUT = new Float64Array(ACC_THETA);
const SIN_LUT = new Float64Array(ACC_THETA);
for (let t = 0; t < ACC_THETA; t++) {
  const rad = (t * Math.PI) / ACC_THETA;
  COS_LUT[t] = Math.cos(rad);
  SIN_LUT[t] = Math.sin(rad);
}

// Map ρ value → accumulator row index
function rhoToIdx(rho) {
  return Math.round(((rho + DIAG) / (2 * DIAG)) * (ACC_RHO - 1));
}
// Map accumulator row index → ρ value
function idxToRho(idx) {
  return (idx / (ACC_RHO - 1)) * 2 * DIAG - DIAG;
}

// ─── PRESET POINTS ──────────────────────────────────────────────────────────
const PRESET_COLLINEAR = [
  { x: 100, y: 210 }, { x: 180, y: 210 }, { x: 260, y: 210 },
  { x: 340, y: 210 }, { x: 420, y: 210 },
];
const PRESET_TWO_LINES = [
  { x: 80,  y: 350 }, { x: 160, y: 280 }, { x: 240, y: 210 },
  { x: 320, y: 140 }, { x: 400, y: 70  },
  { x: 80,  y: 70  }, { x: 160, y: 140 }, { x: 240, y: 210 },
  { x: 320, y: 280 }, { x: 400, y: 350 },
];

// Box-Muller gaussian noise clamped to ±limit
function gaussNoise(limit) {
  const u = Math.random(), v = Math.random();
  const n = Math.sqrt(-2 * Math.log(u + 1e-9)) * Math.cos(2 * Math.PI * v);
  return Math.max(-limit, Math.min(limit, n * (limit / 2)));
}

function makeStarPreset() {
  const pts = [];
  // Line 1: y = 210 (horizontal)
  for (let i = 0; i < 9; i++) {
    pts.push({ x: 60 + i * 50 + gaussNoise(15), y: 210 + gaussNoise(15) });
  }
  // Line 2: y = x (diagonal ↗)
  for (let i = 0; i < 8; i++) {
    const t = 60 + i * 55;
    pts.push({ x: t + gaussNoise(15), y: t + gaussNoise(15) });
  }
  // Line 3: y = 420 - x (diagonal ↘)
  for (let i = 0; i < 8; i++) {
    const t = 60 + i * 55;
    pts.push({ x: t + gaussNoise(15), y: 420 - t + gaussNoise(15) });
  }
  return pts;
}

// ─── ACCUMULATOR LOGIC ──────────────────────────────────────────────────────: keep only local maxima within a neighborhood
function detectPeaks(acc, threshold, suppRadius = 10) {
  const peaks = [];
  for (let t = 0; t < ACC_THETA; t++) {
    for (let r = 0; r < ACC_RHO; r++) {
      const v = acc[t * ACC_RHO + r];
      if (v < threshold) continue;
      // Check if this is local max in neighborhood
      let isMax = true;
      outer: for (let dt = -suppRadius; dt <= suppRadius; dt++) {
        for (let dr = -suppRadius; dr <= suppRadius; dr++) {
          if (dt === 0 && dr === 0) continue;
          const nt = t + dt, nr = r + dr;
          if (nt < 0 || nt >= ACC_THETA || nr < 0 || nr >= ACC_RHO) continue;
          if (acc[nt * ACC_RHO + nr] > v) { isMax = false; break outer; }
        }
      }
      if (isMax) peaks.push({ tIdx: t, rIdx: r, votes: v });
    }
  }
  return peaks;
}

// ─── HEATMAP COLOR MAPPING ──────────────────────────────────────────────────
function voteColor(v) {
  if (v === 0)       return [13,  13,  26,  255];
  if (v <= 2)        return [26,  26,  78,  255];
  if (v <= 4)        return [42,  42, 158,  255];
  if (v <= 8)        return [255, 179,  0,  255];
  return                    [255,  34,  0,  255];
}

// ─── DRAW HELPERS ───────────────────────────────────────────────────────────
function drawGlowLine(ctx, x1, y1, x2, y2, color, width = 2) {
  // Glow pass
  ctx.save();
  ctx.globalAlpha = 0.2;
  ctx.strokeStyle = color;
  ctx.lineWidth   = width + 4;
  ctx.lineCap     = 'round';
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  // Bright pass
  ctx.globalAlpha = 1;
  ctx.lineWidth   = width;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.restore();
}

function drawGlowDot(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.fillStyle   = CYAN;
  ctx.beginPath(); ctx.arc(cx, cy, r + 6, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle   = '#FFFFFF';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

// Convert (θ_idx, ρ_idx) → canvas coordinates in parameter space
function paramToCanvas(tIdx, rIdx, cw, ch) {
  const cx = (tIdx / (ACC_THETA - 1)) * cw;
  const cy = ch - (rIdx / (ACC_RHO - 1)) * ch;
  return { cx, cy };
}

// Draw the line corresponding to (θ, ρ) across the image canvas
function drawDetectedLine(ctx, thetaDeg, rho, color, progress = 1) {
  const theta = (thetaDeg * Math.PI) / 180;
  const cosT  = Math.cos(theta), sinT = Math.sin(theta);

  let x0, y0, x1, y1;
  if (Math.abs(sinT) > 0.01) {
    x0 = 0;       y0 = (rho - x0 * cosT) / sinT;
    x1 = IMG_W;   y1 = (rho - x1 * cosT) / sinT;
  } else {
    y0 = 0;       x0 = (rho - y0 * sinT) / cosT;
    y1 = IMG_H;   x1 = (rho - y1 * sinT) / cosT;
  }

  if (progress < 1) {
    // Draw from center outward
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const ax = mx + (x0 - mx) * progress;
    const ay = my + (y0 - my) * progress;
    const bx = mx + (x1 - mx) * progress;
    const by = my + (y1 - my) * progress;
    drawGlowLine(ctx, ax, ay, bx, by, color, 2);
  } else {
    drawGlowLine(ctx, x0, y0, x1, y1, color, 2);
  }
}

// ─── VISUALIZER COMPONENT ────────────────────────────────────────────────────
function Visualizer() {
  const imageCanvasRef  = useRef(null);
  const paramCanvasRef  = useRef(null);
  const heatCanvasRef   = useRef(null);

  const [points, setPoints]         = useState([]);
  const [threshold, setThreshold]   = useState(3);
  const [showCurves, setShowCurves] = useState(true);
  const [preset, setPreset]         = useState('manual');

  // Animation state refs (avoid re-renders for RAF loops)
  const animRef         = useRef(null);   // currently animating curve info
  const lineAnimsRef    = useRef([]);     // line draw-in animations
  const pulseAnimsRef   = useRef([]);     // peak pulse animations
  const prevPeaksRef    = useRef([]);     // previous peaks for new-peak detection
  const pointsRef       = useRef([]);     // mirror of points state for RAF closures
  const thresholdRef    = useRef(3);
  const showCurvesRef   = useRef(true);
  const accRef          = useRef(new Uint16Array(ACC_THETA * ACC_RHO));
  const clickCountRef   = useRef(0);

  useEffect(() => { pointsRef.current    = points; },    [points]);
  useEffect(() => { thresholdRef.current = threshold; }, [threshold]);
  useEffect(() => { showCurvesRef.current = showCurves; }, [showCurves]);

  // ── Redraw image space canvas ──────────────────────────────────────────────
  const redrawImageCanvas = useCallback((pts, peaks, lineAnims) => {
    const canvas = imageCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, IMG_W, IMG_H);

    // Draw detected lines (fully drawn ones)
    peaks.forEach((pk, i) => {
      const thetaDeg = (pk.tIdx / ACC_THETA) * 180;
      const rho      = idxToRho(pk.rIdx);
      const color    = PALETTE[i % PALETTE.length];
      // Check if this peak is currently animating
      const anim = lineAnims.find(a => a.tIdx === pk.tIdx && a.rIdx === pk.rIdx);
      if (anim) {
        drawDetectedLine(ctx, thetaDeg, rho, color, anim.progress);
      } else {
        drawDetectedLine(ctx, thetaDeg, rho, color, 1);
      }
    });

    // Draw edge points on top
    pts.forEach(({ x, y }) => {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
    });

    // "Click to place" hint
    if (clickCountRef.current < 3) {
      ctx.fillStyle = '#555';
      ctx.font      = '11px system-ui';
      ctx.fillText('Click to place edge points', 8, IMG_H - 8);
    }
  }, []);

  // ── Redraw parameter space canvas ─────────────────────────────────────────
  const redrawParamCanvas = useCallback((pts, curveProgress, curveIdx, peaks, pulseAnims) => {
    const canvas = paramCanvasRef.current;
    if (!canvas) return;
    const ctx    = canvas.getContext('2d');
    const cw = canvas.width, ch = canvas.height;

    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, cw, ch);

    // Faint ρ=0 axis
    ctx.strokeStyle = '#222'; ctx.lineWidth = 1;
    const zeroY = ch / 2;
    ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(cw, zeroY); ctx.stroke();

    // Axis labels
    ctx.fillStyle = '#555'; ctx.font = '12px system-ui';
    ctx.fillText('θ (0° → 180°)', cw / 2 - 50, ch - 4);
    ctx.save();
    ctx.translate(12, ch / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('ρ', 0, 0);
    ctx.restore();

    // Sine curves
    if (showCurvesRef.current) {
      pts.forEach(({ x, y }, idx) => {
        const color     = PALETTE[idx % PALETTE.length];
        const isCurrent = idx === curveIdx;
        const maxStep   = isCurrent ? Math.round(curveProgress * THETA_STEPS) : THETA_STEPS;

        ctx.save();
        ctx.globalAlpha  = 0.8;
        ctx.strokeStyle  = color;
        ctx.lineWidth    = 1.5;
        ctx.beginPath();
        let started = false;
        for (let s = 0; s <= maxStep; s++) {
          const theta = (s / THETA_STEPS) * Math.PI;
          const rho   = x * Math.cos(theta) + y * Math.sin(theta);
          const px    = (s / THETA_STEPS) * cw;
          const py    = ch - ((rho + DIAG) / (2 * DIAG)) * ch;
          if (!started) { ctx.moveTo(px, py); started = true; }
          else           ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      });
    }

    // Intersection dots for detected peaks
    peaks.forEach(pk => {
      const { cx, cy } = paramToCanvas(pk.tIdx, pk.rIdx, cw, ch);
      // Check pulse
      const pulse = pulseAnims.find(a => a.tIdx === pk.tIdx && a.rIdx === pk.rIdx);
      const r     = pulse ? 6 + 8 * Math.sin(pulse.progress * Math.PI) : 6;
      drawGlowDot(ctx, cx, cy, r, CYAN);
    });
  }, []);

  // ── Redraw heatmap ─────────────────────────────────────────────────────────
  const redrawHeatmap = useCallback((acc) => {
    const canvas = heatCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const cw  = canvas.width, ch = canvas.height;
    const imageData = ctx.createImageData(cw, ch);
    const data      = imageData.data;

    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        const tIdx = Math.floor((px / cw) * ACC_THETA);
        const rIdx = Math.floor(((ch - 1 - py) / ch) * ACC_RHO);
        const v    = acc[tIdx * ACC_RHO + rIdx];
        const [r, g, b, a] = voteColor(v);
        const i    = (py * cw + px) * 4;
        data[i]   = r; data[i+1] = g; data[i+2] = b; data[i+3] = a;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  }, []);

  // ── Full redraw cycle ──────────────────────────────────────────────────────
  const fullRedraw = useCallback(() => {
    const pts    = pointsRef.current;
    const acc    = accRef.current;
    const thr    = thresholdRef.current;
    const peaks  = detectPeaks(acc, thr);
    prevPeaksRef.current = peaks;

    redrawImageCanvas(pts, peaks, lineAnimsRef.current);
    redrawParamCanvas(pts, 1, -1, peaks, pulseAnimsRef.current);
    redrawHeatmap(acc);
  }, [redrawImageCanvas, redrawParamCanvas, redrawHeatmap]);

  // ── Animate new curve (left-to-right) + subsequent line detection ──────────
  const animateCurveIn = useCallback((pointIdx) => {
    const startTime  = performance.now();
    const duration   = 400;
    const pts        = pointsRef.current;
    const acc        = accRef.current;

    // Cancel any prior animation
    if (animRef.current) cancelAnimationFrame(animRef.current);

    function step(now) {
      const t        = Math.min((now - startTime) / duration, 1);
      const peaks    = detectPeaks(acc, thresholdRef.current);
      redrawImageCanvas(pts, peaks, lineAnimsRef.current);
      redrawParamCanvas(pts, t, pointIdx, peaks, pulseAnimsRef.current);

      if (t < 1) {
        animRef.current = requestAnimationFrame(step);
      } else {
        animRef.current = null;
        // Heatmap fade-in after curve completes
        redrawHeatmap(acc);
        // Detect newly appearing peaks and trigger animations
        const oldPeaks = prevPeaksRef.current;
        peaks.forEach(pk => {
          const existed = oldPeaks.some(op => op.tIdx === pk.tIdx && op.rIdx === pk.rIdx);
          if (!existed) {
            // Line draw-in animation
            lineAnimsRef.current.push({ tIdx: pk.tIdx, rIdx: pk.rIdx, progress: 0 });
            // Pulse animation
            pulseAnimsRef.current.push({ tIdx: pk.tIdx, rIdx: pk.rIdx, progress: 0 });
          }
        });
        prevPeaksRef.current = peaks;
        if (lineAnimsRef.current.length > 0 || pulseAnimsRef.current.length > 0) {
          animateLinesPulse();
        }
      }
    }
    animRef.current = requestAnimationFrame(step);
  }, [redrawImageCanvas, redrawParamCanvas, redrawHeatmap]);

  // ── Animate line draw-in + peak pulse ─────────────────────────────────────
  const animateLinesPulse = useCallback(() => {
    const startTime = performance.now();
    const duration  = 400;

    function step(now) {
      const t    = Math.min((now - startTime) / duration, 1);
      const pts  = pointsRef.current;
      const acc  = accRef.current;
      const peaks = detectPeaks(acc, thresholdRef.current);

      lineAnimsRef.current  = lineAnimsRef.current.map(a => ({ ...a, progress: t }));
      pulseAnimsRef.current = pulseAnimsRef.current.map(a => ({ ...a, progress: t }));

      redrawImageCanvas(pts, peaks, lineAnimsRef.current);
      redrawParamCanvas(pts, 1, -1, peaks, pulseAnimsRef.current);

      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        lineAnimsRef.current  = [];
        pulseAnimsRef.current = [];
        fullRedraw();
      }
    }
    requestAnimationFrame(step);
  }, [redrawImageCanvas, redrawParamCanvas, fullRedraw]);

  // ── Add a single point ─────────────────────────────────────────────────────
  const addPoint = useCallback((x, y) => {
    const newPt  = { x, y };
    const newPts = [...pointsRef.current, newPt];
    pointsRef.current = newPts;
    setPoints(newPts);
    clickCountRef.current++;

    // Update accumulator incrementally
    const acc = accRef.current;
    for (let t = 0; t < ACC_THETA; t++) {
      const rho = x * COS_LUT[t] + y * SIN_LUT[t];
      const ri  = rhoToIdx(rho);
      if (ri >= 0 && ri < ACC_RHO) acc[t * ACC_RHO + ri]++;
    }

    animateCurveIn(newPts.length - 1);
  }, [animateCurveIn]);

  // ── Clear all points ───────────────────────────────────────────────────────
  const clearAll = useCallback(() => {
    if (animRef.current) cancelAnimationFrame(animRef.current);
    animRef.current       = null;
    lineAnimsRef.current  = [];
    pulseAnimsRef.current = [];
    prevPeaksRef.current  = [];
    pointsRef.current     = [];
    accRef.current        = new Uint16Array(ACC_THETA * ACC_RHO);
    setPoints([]);
    setPreset('manual');
    // Redraw empty canvases
    setTimeout(() => fullRedraw(), 0);
  }, [fullRedraw]);

  // ── Load preset with staggered animation ──────────────────────────────────
  const loadPreset = useCallback((presetName) => {
    clearAll();
    let pts = [];
    if (presetName === 'collinear') pts = PRESET_COLLINEAR;
    else if (presetName === 'twolines') pts = PRESET_TWO_LINES;
    else if (presetName === 'star') pts = makeStarPreset();
    else return;

    pts.forEach((pt, i) => {
      setTimeout(() => {
        addPoint(
          Math.max(4, Math.min(IMG_W - 4, Math.round(pt.x))),
          Math.max(4, Math.min(IMG_H - 4, Math.round(pt.y)))
        );
      }, i * 200);
    });
  }, [clearAll, addPoint]);

  // ── Canvas click handler — scale CSS coords → canvas logical coords ─────────
  const handleImageClick = useCallback((e) => {
    const canvas  = imageCanvasRef.current;
    const rect    = canvas.getBoundingClientRect();
    // Account for CSS scaling: canvas may be displayed at different size than its intrinsic pixels
    const scaleX  = canvas.width  / rect.width;
    const scaleY  = canvas.height / rect.height;
    const x       = Math.round((e.clientX - rect.left) * scaleX);
    const y       = Math.round((e.clientY - rect.top)  * scaleY);
    if (x < 0 || x >= IMG_W || y < 0 || y >= IMG_H) return;
    addPoint(x, y);
  }, [addPoint]);

  // ── Add random point button ────────────────────────────────────────────────
  const addRandomPoint = useCallback(() => {
    const x = Math.floor(Math.random() * (IMG_W - 20)) + 10;
    const y = Math.floor(Math.random() * (IMG_H - 20)) + 10;
    addPoint(x, y);
  }, [addPoint]);

  // ── Threshold change ───────────────────────────────────────────────────────
  const handleThresholdChange = useCallback((v) => {
    thresholdRef.current = v;
    setThreshold(v);
    fullRedraw();
  }, [fullRedraw]);

  // ── Show/hide curves toggle ────────────────────────────────────────────────
  const toggleCurves = useCallback(() => {
    showCurvesRef.current = !showCurvesRef.current;
    setShowCurves(v => !v);
    fullRedraw();
  }, [fullRedraw]);

  // ── Preset dropdown change ─────────────────────────────────────────────────
  const handlePresetChange = useCallback((e) => {
    const val = e.target.value;
    setPreset(val);
    if (val !== 'manual') loadPreset(val);
  }, [loadPreset]);

  // ── Keyboard shortcut: C to clear ─────────────────────────────────────────
  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'c' || e.key === 'C') clearAll();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [clearAll]);

  // ── Initial draw on mount ──────────────────────────────────────────────────
  useEffect(() => {
    fullRedraw();
  }, [fullRedraw]);

  // ── Re-run full redraw when showCurves changes ─────────────────────────────
  useEffect(() => {
    fullRedraw();
  }, [showCurves, fullRedraw]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 20px' }}>
      {/* Two main panels */}
      <div style={{ display: 'flex', gap: 0, alignItems: 'stretch' }}>
        {/* Left: Image Space */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 14, color: '#888' }}>Image Space</span>
            <button
              onClick={clearAll}
              style={{
                fontSize: 11, background: 'transparent', color: CYAN,
                border: `1px solid ${CYAN}`, borderRadius: 4, padding: '2px 8px', cursor: 'pointer',
              }}
            >
              Clear All
            </button>
          </div>
          <canvas
            ref={imageCanvasRef}
            width={IMG_W}
            height={IMG_H}
            onClick={handleImageClick}
            style={{ background: CANVAS_BG, cursor: 'crosshair', display: 'block', borderRadius: 4 }}
          />
        </div>

        {/* Divider */}
        <div style={{ width: 1, background: '#333', margin: '0 16px' }} />

        {/* Right: Parameter Space */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 14, color: '#888' }}>Parameter Space (ρ, θ)</span>
          <canvas
            ref={paramCanvasRef}
            width={IMG_W}
            height={IMG_H}
            style={{ background: CANVAS_BG, display: 'block', borderRadius: 4 }}
          />
        </div>
      </div>

      {/* Accumulator strip */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontSize: 12, color: '#555' }}>
          Accumulator array — vote density. Peaks = detected lines.
        </span>
        <canvas
          ref={heatCanvasRef}
          width={IMG_W * 2 + 33}
          height={80}
          style={{ background: CANVAS_BG, display: 'block', borderRadius: 4, width: '100%' }}
        />
      </div>

      {/* Controls row */}
      <div style={{
        display: 'flex', gap: 32, alignItems: 'center',
        background: '#111118', borderRadius: 8, padding: '12px 20px',
        flexWrap: 'wrap',
      }}>
        {/* 1. Vote threshold */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>Vote threshold</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="range" min={1} max={15} value={threshold}
              onChange={e => handleThresholdChange(Number(e.target.value))}
              style={{ width: 140, accentColor: CYAN }}
            />
            <span style={{ fontSize: 14, color: CYAN, minWidth: 60 }}>{threshold} votes</span>
          </div>
        </div>

        {/* 2. Point preset */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>Point preset</span>
          <select
            value={preset}
            onChange={handlePresetChange}
            style={{
              background: '#1A1A2E', color: '#fff', border: '1px solid #333',
              borderRadius: 4, padding: '4px 8px', fontSize: 13, cursor: 'pointer',
            }}
          >
            <option value="manual">Manual (click to place)</option>
            <option value="collinear">Collinear set (5 points)</option>
            <option value="twolines">Two lines (10 points)</option>
            <option value="star">Star pattern (noisy)</option>
          </select>
        </div>

        {/* 3. Show/hide curves */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>Parameter curves</span>
          <button
            onClick={toggleCurves}
            style={{
              background: showCurves ? CYAN : 'transparent',
              color: showCurves ? '#000' : CYAN,
              border: `1px solid ${CYAN}`,
              borderRadius: 4, padding: '4px 14px', fontSize: 13, cursor: 'pointer',
            }}
          >
            {showCurves ? 'Hide curves' : 'Show curves'}
          </button>
        </div>

        {/* 4. Animate random point */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>Live demo</span>
          <button
            onClick={addRandomPoint}
            style={{
              background: 'transparent', color: AMBER,
              border: `1px solid ${AMBER}`,
              borderRadius: 4, padding: '4px 14px', fontSize: 13, cursor: 'pointer',
            }}
          >
            Add random point →
          </button>
        </div>

        <div style={{ marginLeft: 'auto', fontSize: 11, color: '#444' }}>
          Press <kbd style={{ color: '#666', border: '1px solid #333', borderRadius: 3, padding: '1px 4px' }}>C</kbd> to clear
        </div>
      </div>
    </div>
  );
}

// ─── ROAD SCENE DRAWING ──────────────────────────────────────────────────────
function drawRoadScene(ctx, w, h) {
  // Sky
  const skyGrad = ctx.createLinearGradient(0, 0, 0, h * 0.45);
  skyGrad.addColorStop(0, '#0A0A18');
  skyGrad.addColorStop(1, '#151530');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, h * 0.45);

  // Road surface (trapezoid)
  const vx = w / 2, vy = h * 0.38; // vanishing point
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w, h);
  ctx.lineTo(vx + 30, vy);
  ctx.lineTo(vx - 30, vy);
  ctx.closePath();
  const roadGrad = ctx.createLinearGradient(0, h, 0, vy);
  roadGrad.addColorStop(0, '#2A2A2A');
  roadGrad.addColorStop(1, '#1A1A1A');
  ctx.fillStyle = roadGrad;
  ctx.fill();

  // Helper: perspective-scale a value at y position
  const pScale = (y) => (y - vy) / (h - vy);

  // Left lane line (dashed white)
  for (let seg = 0; seg < 10; seg++) {
    const t0 = (seg + 0.1) / 10, t1 = (seg + 0.6) / 10;
    const y0 = vy + t0 * (h - vy), y1 = vy + t1 * (h - vy);
    const s0 = pScale(y0), s1 = pScale(y1);
    const x0 = vx - (w * 0.38) * s0, x1 = vx - (w * 0.38) * s1;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, s1 * 5);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }

  // Right lane line (dashed white)
  for (let seg = 0; seg < 10; seg++) {
    const t0 = (seg + 0.1) / 10, t1 = (seg + 0.6) / 10;
    const y0 = vy + t0 * (h - vy), y1 = vy + t1 * (h - vy);
    const s0 = pScale(y0), s1 = pScale(y1);
    const x0 = vx + (w * 0.38) * s0, x1 = vx + (w * 0.38) * s1;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, s1 * 5);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }

  // Center dashed yellow line
  for (let seg = 0; seg < 12; seg++) {
    const t0 = (seg + 0.15) / 12, t1 = (seg + 0.55) / 12;
    const y0 = vy + t0 * (h - vy), y1 = vy + t1 * (h - vy);
    const s0 = pScale(y0), s1 = pScale(y1);
    ctx.strokeStyle = 'rgba(255,200,0,0.9)';
    ctx.lineWidth = Math.max(1, s1 * 3);
    ctx.beginPath(); ctx.moveTo(vx, y0); ctx.lineTo(vx, y1); ctx.stroke();
  }
}

// ─── SOBEL EDGE DETECTION (approximate Canny) ────────────────────────────────
function applySobelEdges(srcCanvas, dstCanvas) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const srcCtx = srcCanvas.getContext('2d');
  const dstCtx = dstCanvas.getContext('2d');

  const src  = srcCtx.getImageData(0, 0, sw, sh);
  const dst  = dstCtx.createImageData(sw, sh);
  const data = src.data;
  const out  = dst.data;

  const gray = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    gray[i] = 0.299 * data[i*4] + 0.587 * data[i*4+1] + 0.114 * data[i*4+2];
  }

  const threshold = 18;
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const idx = y * sw + x;
      const gx =
        -gray[(y-1)*sw+(x-1)] + gray[(y-1)*sw+(x+1)]
        -2*gray[y*sw+(x-1)]   + 2*gray[y*sw+(x+1)]
        -gray[(y+1)*sw+(x-1)] + gray[(y+1)*sw+(x+1)];
      const gy =
        -gray[(y-1)*sw+(x-1)] - 2*gray[(y-1)*sw+x] - gray[(y-1)*sw+(x+1)]
        +gray[(y+1)*sw+(x-1)] + 2*gray[(y+1)*sw+x] + gray[(y+1)*sw+(x+1)];
      const mag = Math.sqrt(gx*gx + gy*gy);
      const i4  = idx * 4;
      if (mag > threshold) {
        out[i4] = out[i4+1] = out[i4+2] = 255; out[i4+3] = 255;
      } else {
        out[i4] = out[i4+1] = out[i4+2] = 0; out[i4+3] = 255;
      }
    }
  }
  dstCtx.putImageData(dst, 0, 0);
}

// ─── DEMO COMPONENT ──────────────────────────────────────────────────────────
function Demo() {
  const DEMO_W = 400, DEMO_H = 340;
  const origCanvasRef   = useRef(null);
  const edgeCanvasRef   = useRef(null);
  const detCanvasRef    = useRef(null);
  const circleCanvasRef = useRef(null);

  const [demoThreshold, setDemoThreshold] = useState(15);
  const [showCircle, setShowCircle]       = useState(false);
  const [edgeAlpha, setEdgeAlpha]         = useState(0);

  // ── Draw original road scene ───────────────────────────────────────────────
  useEffect(() => {
    const canvas = origCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    drawRoadScene(ctx, DEMO_W, DEMO_H);
  }, []);

  // ── Compute and animate edges ──────────────────────────────────────────────
  useEffect(() => {
    const origCanvas = origCanvasRef.current;
    const edgeCanvas = edgeCanvasRef.current;
    if (!origCanvas || !edgeCanvas) return;

    // Render road to offscreen first (same size)
    const off = document.createElement('canvas');
    off.width = DEMO_W; off.height = DEMO_H;
    drawRoadScene(off.getContext('2d'), DEMO_W, DEMO_H);

    // Apply Sobel
    applySobelEdges(off, edgeCanvas);

    // Animate edge flicker-in
    const startTime = performance.now();
    const duration  = 1000;
    function step(now) {
      const t = Math.min((now - startTime) / duration, 1);
      setEdgeAlpha(t);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }, []);

  // ── Draw detected lines (threshold-sensitive) ──────────────────────────────
  useEffect(() => {
    const canvas = detCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    // Base road scene
    ctx.clearRect(0, 0, DEMO_W, DEMO_H);
    drawRoadScene(ctx, DEMO_W, DEMO_H);

    const vx = DEMO_W / 2, vy = DEMO_H * 0.38;

    // Noise lines only at low threshold (≤ 10) — appear as false positives
    if (demoThreshold <= 10) {
      ctx.save(); ctx.globalAlpha = 0.5;
      drawGlowLine(ctx, 40,           DEMO_H, vx - 60,  vy + 20, '#888888', 2);
      drawGlowLine(ctx, DEMO_W - 40,  DEMO_H, vx + 60,  vy + 20, '#888888', 2);
      drawGlowLine(ctx, DEMO_W * 0.3, DEMO_H, vx + 10,  vy + 40, '#666666', 1);
      ctx.restore();
    }
    // Center line visible when threshold is not too high (≤ 18)
    if (demoThreshold <= 18) {
      drawGlowLine(ctx, vx, DEMO_H, vx, vy, AMBER, 3);
    }
    // Left + right lane lines visible when threshold ≤ 25
    if (demoThreshold <= 25) {
      drawGlowLine(ctx, 0,      DEMO_H, vx - 20, vy, GREEN, 3);
      drawGlowLine(ctx, DEMO_W, DEMO_H, vx + 20, vy, GREEN, 3);
    } else {
      // Very high threshold: only the single strongest (left) survives
      drawGlowLine(ctx, 0, DEMO_H, vx - 20, vy, GREEN, 3);
    }

  }, [demoThreshold]);

  // ── Circle panel ──────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = circleCanvasRef.current;
    if (!canvas || !showCircle) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, DEMO_W, DEMO_H);
    drawRoadScene(ctx, DEMO_W, DEMO_H);

    // Draw a wheel circle on the road
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.fillStyle   = '#333';
    ctx.beginPath(); ctx.arc(DEMO_W * 0.22, DEMO_H * 0.82, 45, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // Detected circle in cyan with glow
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.strokeStyle = CYAN; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(DEMO_W * 0.22, DEMO_H * 0.82, 45, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = CYAN; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(DEMO_W * 0.22, DEMO_H * 0.82, 45, 0, Math.PI * 2); ctx.stroke();
    // Radius annotation
    ctx.fillStyle = CYAN; ctx.font = 'bold 13px system-ui';
    ctx.fillText('r = 45px', DEMO_W * 0.22 + 48, DEMO_H * 0.82 - 10);
    // Center dot
    ctx.fillStyle = CYAN;
    ctx.beginPath(); ctx.arc(DEMO_W * 0.22, DEMO_H * 0.82, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }, [showCircle]);

  const panelStyle = {
    display: 'flex', flexDirection: 'column', gap: 8, flex: 1,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '12px 20px' }}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        {/* Panel 1: Original */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#888' }}>Original image</span>
          <canvas ref={origCanvasRef} width={DEMO_W} height={DEMO_H}
            style={{ background: '#000', borderRadius: 4, display: 'block' }} />
        </div>

        {/* Panel 2: Edge detection */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#888' }}>After edge detection</span>
          <div style={{ position: 'relative', width: DEMO_W, height: DEMO_H }}>
            {/* Black base */}
            <div style={{
              position: 'absolute', inset: 0, background: '#000', borderRadius: 4,
            }} />
            <canvas ref={edgeCanvasRef} width={DEMO_W} height={DEMO_H}
              style={{
                position: 'absolute', inset: 0, display: 'block', borderRadius: 4,
                opacity: edgeAlpha,
              }} />
          </div>
        </div>

        {/* Panel 3: Detected lines */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#888' }}>Hough lines detected</span>
          <canvas ref={detCanvasRef} width={DEMO_W} height={DEMO_H}
            style={{ background: '#000', borderRadius: 4, display: 'block' }} />
        </div>

        {/* Panel 4 (optional): Circle detection */}
        {showCircle && (
          <div style={panelStyle}>
            <span style={{ fontSize: 14, color: '#888' }}>Hough circles detected</span>
            <canvas ref={circleCanvasRef} width={DEMO_W} height={DEMO_H}
              style={{ background: '#000', borderRadius: 4, display: 'block' }} />
          </div>
        )}
      </div>

      {/* Demo controls */}
      <div style={{
        display: 'flex', gap: 32, alignItems: 'center',
        background: '#111118', borderRadius: 8, padding: '12px 20px', flexWrap: 'wrap',
      }}>
        {/* Threshold slider */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>Min votes to detect a line</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="range" min={5} max={30} value={demoThreshold}
              onChange={e => setDemoThreshold(Number(e.target.value))}
              style={{ width: 200, accentColor: CYAN }}
            />
            <span style={{ fontSize: 14, color: CYAN, minWidth: 30 }}>{demoThreshold}</span>
          </div>
          <div style={{ display: 'flex', gap: 12, fontSize: 11, color: '#555' }}>
            <span>Low → more lines (noise)</span>
            <span>High → only strong lines</span>
          </div>
        </div>

        {/* Extend to circles */}
        <button
          onClick={() => setShowCircle(v => !v)}
          style={{
            background: showCircle ? CYAN : 'transparent',
            color: showCircle ? '#000' : CYAN,
            border: `1px solid ${CYAN}`,
            borderRadius: 4, padding: '6px 16px', fontSize: 13, cursor: 'pointer',
          }}
        >
          {showCircle ? '← Back to lines' : 'Extend to circles →'}
        </button>

        {showCircle && (
          <div style={{
            background: '#0D1A1A', border: `1px solid ${CYAN}33`,
            borderRadius: 6, padding: '8px 14px',
            fontSize: 13, color: '#aaa',
          }}>
            Same principle, 3D accumulator: <span style={{ color: CYAN }}>(a, b, r)</span>
          </div>
        )}
      </div>

      {/* Annotation */}
      <p style={{ fontSize: 14, color: '#888', textAlign: 'center', padding: '4px 0' }}>
        This is what runs on every lane-keeping system before 2020.
        The same idea, scaled to 30fps.
      </p>
    </div>
  );
}

// ─── TOP NAV BAR ─────────────────────────────────────────────────────────────
function TopBar({ mode, setMode }) {
  const btnStyle = (active) => ({
    fontSize: 15,
    fontWeight: 600,
    letterSpacing: '0.08em',
    padding: '6px 24px',
    borderRadius: 6,
    border: 'none',
    cursor: 'pointer',
    background: active ? CYAN : 'transparent',
    color: active ? '#000' : '#666',
    transition: 'all 0.15s',
  });

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center',
      background: '#0D0D1A',
      borderBottom: '1px solid #1A1A2E',
      padding: '8px 16px',
      height: 48,
      flexShrink: 0,
    }}>
      {/* App title */}
      <span style={{ fontSize: 11, color: '#444', minWidth: 120 }}>Hough Transform</span>

      {/* Mode toggle — centered */}
      <div style={{
        display: 'flex', gap: 4,
        background: '#111118', borderRadius: 8, padding: 4,
        margin: '0 auto',
      }}>
        <button style={btnStyle(mode === 'visualizer')} onClick={() => setMode('visualizer')}>
          VISUALIZER
        </button>
        <button style={btnStyle(mode === 'demo')} onClick={() => setMode('demo')}>
          DEMO
        </button>
      </div>

      {/* Fullscreen button */}
      <button
        onClick={toggleFullscreen}
        style={{
          fontSize: 11, background: 'transparent', color: '#666',
          border: '1px solid #333', borderRadius: 4,
          padding: '4px 10px', cursor: 'pointer', minWidth: 80,
        }}
      >
        Fullscreen
      </button>
    </div>
  );
}

// ─── ROOT APP ─────────────────────────────────────────────────────────────────
export default function App() {
  const [mode, setMode] = useState('visualizer');

  // Global keyboard shortcuts: 1 = visualizer, 2 = demo
  useEffect(() => {
    const handler = (e) => {
      if (e.key === '1') setMode('visualizer');
      if (e.key === '2') setMode('demo');
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div style={{
      width: '100vw', height: '100vh',
      background: BG,
      display: 'flex', flexDirection: 'column',
      fontFamily: "system-ui, 'Inter', sans-serif",
      color: '#fff',
      overflow: 'hidden',
    }}>
      <TopBar mode={mode} setMode={setMode} />
      <div style={{ flex: 1, overflow: 'auto' }}>
        {mode === 'visualizer' ? <Visualizer /> : <Demo />}
      </div>
    </div>
  );
}
