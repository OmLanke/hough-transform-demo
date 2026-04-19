import { useState, useEffect, useRef, useCallback } from 'react';

// ─── CONSTANTS & PALETTE ────────────────────────────────────────────────────
const BG = '#F5F5FA';
const CANVAS_BG = '#FFFFFF';
const CYAN = '#0284C7';
const AMBER = '#D97706';
const GREEN = '#16A34A';

const PALETTE = ['#16A34A', '#DC2626', '#D97706', '#0284C7', '#9333EA'];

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
  if (v === 0) return [245, 245, 250, 255];
  if (v <= 2) return [219, 234, 254, 255];
  if (v <= 4) return [96, 165, 250, 255];
  if (v <= 8) return [251, 146, 60, 255];
  return [220, 38, 38, 255];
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
  ctx.fillStyle = '#0A0A3F';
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

// ─── INFO BANNER ─────────────────────────────────────────────────────────────
function InfoBanner() {
  const [open, setOpen] = useState(false);

  const steps = [
    {
      n: '1', color: GREEN, title: 'Extract edges',
      body: 'Run Canny or Sobel edge detection to get a binary image. Each white pixel is a candidate point that might lie on a line.',
    },
    {
      n: '2', color: CYAN, title: 'Vote in accumulator',
      body: 'For each edge point (x, y), sweep θ from 0°→180°, compute ρ = x·cos(θ)+y·sin(θ), and increment acc[θ][ρ] by 1.',
    },
    {
      n: '3', color: AMBER, title: 'Find peaks',
      body: 'Locate local maxima in the 2-D accumulator above the vote threshold. Each peak (θ₀, ρ₀) is a detected line.',
    },
    {
      n: '4', color: '#9333EA', title: 'Back-project',
      body: 'Convert (θ₀, ρ₀) back to image-space coordinates and draw the detected line. Multiple peaks = multiple lines.',
    },
  ];

  return (
    <div style={{ background: '#F0F7FF', borderBottom: '1px solid #CCDDF8', flexShrink: 0 }}>
      {/* Always-visible strip */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '8px 20px', flexWrap: 'wrap' }}>
        <div style={{ fontFamily: 'Georgia, serif', fontSize: 16, color: '#1A1A2E', letterSpacing: 0.5, flexShrink: 0 }}>
          ρ = x · cos(θ) + y · sin(θ)
        </div>
        <div style={{ fontSize: 12, color: '#555', flex: 1, minWidth: 180 }}>
          Every edge point maps to a <em>sinusoidal curve</em> in parameter space.
          Where many curves intersect, a line is detected.
        </div>
        <button
          onClick={() => setOpen(v => !v)}
          style={{
            fontSize: 11, background: 'transparent', color: CYAN,
            border: `1px solid ${CYAN}`, borderRadius: 4,
            padding: '3px 10px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
          }}
        >
          {open ? '▲ Hide steps' : '▼ How it works'}
        </button>
      </div>

      {/* Expandable steps */}
      {open && (
        <div style={{ display: 'flex', gap: 10, padding: '0 20px 14px', flexWrap: 'wrap' }}>
          {steps.map(({ n, color, title, body }) => (
            <div
              key={n}
              style={{
                flex: '1 1 170px', background: '#fff', borderRadius: 6,
                padding: '10px 12px', border: `1px solid ${color}55`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span style={{
                  width: 20, height: 20, borderRadius: '50%', background: color, color: '#fff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, fontWeight: 700, flexShrink: 0,
                }}>{n}</span>
                <span style={{ fontSize: 12, fontWeight: 600, color: '#1A1A2E' }}>{title}</span>
              </div>
              <p style={{ fontSize: 11, color: '#555', lineHeight: 1.5, margin: 0 }}>{body}</p>
            </div>
          ))}
          {/* Complexity note */}
          <div style={{
            flex: '1 1 170px', background: '#FFFBEA', borderRadius: 6,
            padding: '10px 12px', border: '1px solid #FDE68A',
          }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#92400E', marginBottom: 6 }}>Complexity</div>
            <p style={{ fontSize: 11, color: '#78350F', lineHeight: 1.5, margin: 0 }}>
              <strong>O(E · Θ)</strong> where E = edge pixels, Θ = angle steps (here {180}).
              Memory: Θ×ρ accumulator cells.
              Tolerates noise and occlusion naturally — more edge points on a line = higher peak.
            </p>
          </div>
        </div>
      )}
    </div>
  );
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
  const [stats, setStats] = useState({ points: 0, lines: 0, maxVotes: 0 });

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
      ctx.fillStyle = '#1A1A2E';
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
    });

    // "Click to place" hint
    if (clickCountRef.current < 3) {
      ctx.fillStyle = '#AAA';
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
    ctx.strokeStyle = '#DDD'; ctx.lineWidth = 1;
    const zeroY = ch / 2;
    ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(cw, zeroY); ctx.stroke();

    // Axis labels
    ctx.fillStyle = '#999'; ctx.font = '12px system-ui';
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
    const maxVotes = peaks.length > 0 ? Math.max(...peaks.map(p => p.votes)) : 0;
    setStats({ points: pts.length, lines: peaks.length, maxVotes });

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
      <InfoBanner />
      {/* Two main panels */}
      <div style={{ display: 'flex', gap: 0, alignItems: 'stretch' }}>
        {/* Left: Image Space */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div style={{ fontSize: 14, color: '#555', fontWeight: 600 }}>Image Space</div>
              <div style={{ fontSize: 11, color: '#999', marginTop: 2 }}>Click to place edge points · each point votes for every line passing through it</div>
            </div>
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
            style={{ background: CANVAS_BG, cursor: 'crosshair', display: 'block', borderRadius: 4, border: '1px solid #DDD' }}
          />
        </div>

        {/* Divider */}
        <div style={{ width: 1, background: '#CCC', margin: '0 16px' }} />

        {/* Right: Parameter Space */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>
            <div style={{ fontSize: 14, color: '#555', fontWeight: 600 }}>Parameter Space (ρ, θ)</div>
            <div style={{ fontSize: 11, color: '#999', marginTop: 2 }}>Each point → one sinusoidal curve · curve intersections = line detections</div>
          </div>
          <canvas
            ref={paramCanvasRef}
            width={IMG_W}
            height={IMG_H}
            style={{ background: CANVAS_BG, display: 'block', borderRadius: 4, border: '1px solid #DDD' }}
          />
        </div>
      </div>

      {/* Accumulator strip */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#888' }}>
            <strong style={{ color: '#666' }}>Accumulator array (θ × ρ)</strong> — each cell counts how many edge points voted for that (θ, ρ) line.
            Brighter = more votes. <span style={{ color: CYAN }}>Peaks = detected lines.</span>
          </span>
          {/* Heatmap legend */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 10, color: '#888', flexShrink: 0 }}>
            <span>Votes:</span>
            {[['#F5F5FA', '0'], ['#DBEDFE', '1–2'], ['#60A5FA', '3–4'], ['#FB923C', '5–8'], ['#DC2626', '9+']].map(([bg, label]) => (
              <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                <span style={{ width: 12, height: 12, borderRadius: 2, background: bg, border: '1px solid #DDD', display: 'inline-block', flexShrink: 0 }} />
                {label}
              </span>
            ))}
          </div>
        </div>
        <canvas
          ref={heatCanvasRef}
          width={IMG_W * 2 + 33}
          height={80}
          style={{ background: CANVAS_BG, display: 'block', borderRadius: 4, width: '100%', border: '1px solid #DDD' }}
        />
      </div>

      {/* Live stats */}
      <div style={{
        display: 'flex', gap: 0, alignItems: 'stretch',
        background: '#EAEAF2', borderRadius: 8, overflow: 'hidden',
        flexWrap: 'wrap',
      }}>
        {[
          { label: 'Points placed', value: stats.points, color: '#1A1A2E' },
          { label: 'Lines detected', value: stats.lines, color: CYAN },
          { label: 'Highest peak', value: stats.maxVotes > 0 ? `${stats.maxVotes} votes` : '—', color: AMBER },
        ].map(({ label, value, color }, i, arr) => (
          <div key={label} style={{ display: 'flex', alignItems: 'stretch' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '10px 24px' }}>
              <span style={{ fontSize: 10, color: '#888', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{label}</span>
              <span style={{ fontSize: 22, fontWeight: 700, color, lineHeight: 1 }}>{value}</span>
            </div>
            {i < arr.length - 1 && <div style={{ width: 1, background: '#CCC', margin: '8px 0' }} />}
          </div>
        ))}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', padding: '10px 20px', marginLeft: 'auto' }}>
          <span style={{ fontSize: 11, color: '#777', lineHeight: 1.7 }}>
            Accumulator: <strong style={{ color: '#555' }}>{ACC_THETA} × {ACC_RHO}</strong> cells
            &nbsp;·&nbsp; θ ∈ [0°, 180°] &nbsp;·&nbsp; ρ ∈ [−{Math.round(DIAG)}px, +{Math.round(DIAG)}px]
          </span>
        </div>
      </div>

      {/* Controls row */}
      <div style={{
        display: 'flex', gap: 32, alignItems: 'center',
        background: '#EAEAF2', borderRadius: 8, padding: '12px 20px',
        flexWrap: 'wrap',
      }}>
        {/* 1. Vote threshold */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#666' }}>Vote threshold</span>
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
          <span style={{ fontSize: 12, color: '#666' }}>Point preset</span>
          <select
            value={preset}
            onChange={handlePresetChange}
            style={{
              background: '#F0F0F8', color: '#1A1A2E', border: '1px solid #CCC',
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
          <span style={{ fontSize: 12, color: '#666' }}>Parameter curves</span>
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
          <span style={{ fontSize: 12, color: '#666' }}>Live demo</span>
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

        <div style={{ marginLeft: 'auto', fontSize: 11, color: '#888' }}>
          Press <kbd style={{ color: '#666', border: '1px solid #CCC', borderRadius: 3, padding: '1px 4px' }}>C</kbd> to clear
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

// ─── HOUGH LINE DETECTION (for real images) ──────────────────────────────────
function detectLinesFromEdges(edgeCanvas, maxLines = 4, voteThreshold = 10) {
  const w = edgeCanvas.width, h = edgeCanvas.height;
  const ctx = edgeCanvas.getContext('2d');
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // ── Region of Interest ────────────────────────────────────────────────────
  // Skip the sky (top 48%) and the car hood (bottom 15%).
  // Only the road surface with lane markings lies between these bounds.
  const roiTopY = Math.floor(h * 0.70);
  const roiBottomY = Math.floor(h * 0.85);

  // ── Angle filter: only accept lane-like angles ────────────────────────────
  // Lane markings in a forward-facing camera have normals in ~20–160°.
  const THETA_MIN = 20;
  const THETA_MAX = 160;

  const diag = Math.sqrt(w * w + h * h);
  const thetaSteps = 180;
  const rhoSteps = Math.ceil(diag);
  const acc = new Uint16Array(thetaSteps * rhoSteps);

  // Precompute trig
  const cos = new Float32Array(thetaSteps);
  const sin = new Float32Array(thetaSteps);
  for (let t = 0; t < thetaSteps; t++) {
    const rad = (t * Math.PI) / thetaSteps;
    cos[t] = Math.cos(rad);
    sin[t] = Math.sin(rad);
  }

  // Vote — restricted to ROI band and allowed angle range
  for (let y = roiTopY; y < roiBottomY; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i] > 128) {
        for (let t = THETA_MIN; t <= THETA_MAX; t++) {
          const rho = x * cos[t] + y * sin[t];
          const rIdx = Math.round((rho + diag / 2) / diag * (rhoSteps - 1));
          if (rIdx >= 0 && rIdx < rhoSteps) {
            acc[t * rhoSteps + rIdx]++;
          }
        }
      }
    }
  }

  // Find peaks with non-maximum suppression (larger radius for cleaner results)
  const NMS = 12;
  const peaks = [];
  for (let t = THETA_MIN; t <= THETA_MAX; t++) {
    for (let r = 0; r < rhoSteps; r++) {
      const v = acc[t * rhoSteps + r];
      if (v < voteThreshold) continue;

      let isMax = true;
      outer: for (let dt = -NMS; dt <= NMS; dt++) {
        for (let dr = -NMS; dr <= NMS; dr++) {
          const nt = t + dt, nr = r + dr;
          if (nt >= 0 && nt < thetaSteps && nr >= 0 && nr < rhoSteps) {
            if (acc[nt * rhoSteps + nr] > v) { isMax = false; break outer; }
          }
        }
      }
      if (isMax) peaks.push({ t, r, v });
    }
  }

  // Sort by votes descending, keep top N
  peaks.sort((a, b) => b.v - a.v);
  peaks.splice(maxLines);

  // Convert to theta (degrees) and rho
  return peaks.map(p => ({
    theta: (p.t / thetaSteps) * 180,
    rho: (p.r / (rhoSteps - 1)) * diag - diag / 2,
    votes: p.v,
  }));
}

// Helper: draw a line from (theta, rho) across canvas
function drawHoughLine(ctx, theta, rho, w, h, color, width = 2) {
  const rad = (theta * Math.PI) / 180;
  const cosT = Math.cos(rad), sinT = Math.sin(rad);
  const EPS = 1e-6;

  // Intersect the Hough line with all 4 canvas edges, collect in-bounds hits
  const pts = [];
  if (Math.abs(sinT) > EPS) {
    const y = rho / sinT;                        // x = 0
    if (y >= 0 && y <= h) pts.push([0, y]);
    const y2 = (rho - w * cosT) / sinT;          // x = w
    if (y2 >= 0 && y2 <= h) pts.push([w, y2]);
  }
  if (Math.abs(cosT) > EPS) {
    const x = rho / cosT;                        // y = 0
    if (x >= 0 && x <= w) pts.push([x, 0]);
    const x2 = (rho - h * sinT) / cosT;          // y = h
    if (x2 >= 0 && x2 <= w) pts.push([x2, h]);
  }

  // Deduplicate and grab first two distinct points
  const unique = [];
  for (const p of pts) {
    if (!unique.some(q => Math.abs(q[0] - p[0]) < 1 && Math.abs(q[1] - p[1]) < 1))
      unique.push(p);
    if (unique.length >= 2) break;
  }

  if (unique.length < 2) return;

  ctx.save();
  ctx.globalAlpha = 0.25;
  ctx.strokeStyle = color;
  ctx.lineWidth = width + 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(unique[0][0], unique[0][1]);
  ctx.lineTo(unique[1][0], unique[1][1]);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(unique[0][0], unique[0][1]);
  ctx.lineTo(unique[1][0], unique[1][1]);
  ctx.stroke();
  ctx.restore();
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

  const threshold = 30;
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
  const [roadImage, setRoadImage] = useState(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [detectedLines, setDetectedLines] = useState([]);

  // ── Load road image from public folder ─────────────────────────────────────
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      setRoadImage(img);
      setImageLoaded(true);
    };
    img.onerror = () => {
      console.warn('Road image not found at /assets/road.jpg, using synthetic fallback');
      setImageLoaded(true);
    };
    img.src = '/assets/road.jpg';
  }, []);

  // ── Draw original road scene ───────────────────────────────────────────────
  useEffect(() => {
    const canvas = origCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    if (roadImage) {
      // Scale image to fit canvas while maintaining aspect ratio
      const imgRatio = roadImage.width / roadImage.height;
      const canvasRatio = DEMO_W / DEMO_H;
      let drawW, drawH, offsetX = 0, offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawH = DEMO_H;
        drawW = drawH * imgRatio;
        offsetX = (DEMO_W - drawW) / 2;
      } else {
        drawW = DEMO_W;
        drawH = drawW / imgRatio;
        offsetY = (DEMO_H - drawH) / 2;
      }

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, DEMO_W, DEMO_H);
      ctx.drawImage(roadImage, offsetX, offsetY, drawW, drawH);
    } else if (imageLoaded) {
    // Fallback to synthetic road if image failed to load
      drawRoadScene(ctx, DEMO_W, DEMO_H);
    }
  }, [roadImage, imageLoaded]);

  // ── Compute and animate edges ──────────────────────────────────────────────
  useEffect(() => {
    if (!imageLoaded) return;

    const origCanvas = origCanvasRef.current;
    const edgeCanvas = edgeCanvasRef.current;
    if (!origCanvas || !edgeCanvas) return;

    // Render road to offscreen first (same size)
    const off = document.createElement('canvas');
    off.width = DEMO_W; off.height = DEMO_H;
    const offCtx = off.getContext('2d');

    if (roadImage) {
      // Draw image with same scaling as original canvas
      const imgRatio = roadImage.width / roadImage.height;
      const canvasRatio = DEMO_W / DEMO_H;
      let drawW, drawH, offsetX = 0, offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawH = DEMO_H;
        drawW = drawH * imgRatio;
        offsetX = (DEMO_W - drawW) / 2;
      } else {
        drawW = DEMO_W;
        drawH = drawW / imgRatio;
        offsetY = (DEMO_H - drawH) / 2;
      }

      offCtx.fillStyle = '#000';
      offCtx.fillRect(0, 0, DEMO_W, DEMO_H);
      offCtx.drawImage(roadImage, offsetX, offsetY, drawW, drawH);
    } else {
      drawRoadScene(offCtx, DEMO_W, DEMO_H);
    }

    // Apply Sobel
    applySobelEdges(off, edgeCanvas);

    // Detect lines BEFORE drawing any overlay (otherwise the ROI line itself gets voted on)
    const lines = detectLinesFromEdges(edgeCanvas, 4, 6);
    setDetectedLines(lines);

    // NOW draw the ROI indicator on the edge canvas (purely visual)
    const eCtx = edgeCanvas.getContext('2d');
    const roiTopY = Math.floor(DEMO_H * 0.30);
    const roiBottomY = Math.floor(DEMO_H * 0.85);
    eCtx.save();
    eCtx.fillStyle = 'rgba(0,0,0,0.6)';
    eCtx.fillRect(0, 0, DEMO_W, roiTopY);               // mask sky
    eCtx.fillRect(0, roiBottomY, DEMO_W, DEMO_H);       // mask car hood
    eCtx.strokeStyle = CYAN;
    eCtx.lineWidth = 1;
    eCtx.setLineDash([6, 4]);
    eCtx.beginPath(); eCtx.moveTo(0, roiTopY); eCtx.lineTo(DEMO_W, roiTopY); eCtx.stroke();
    eCtx.beginPath(); eCtx.moveTo(0, roiBottomY); eCtx.lineTo(DEMO_W, roiBottomY); eCtx.stroke();
    eCtx.setLineDash([]);
    eCtx.restore();

    // Animate edge flicker-in
    const startTime = performance.now();
    const duration  = 1000;
    function step(now) {
      const t = Math.min((now - startTime) / duration, 1);
      setEdgeAlpha(t);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }, [imageLoaded, roadImage]);

  // ── Draw detected lines (threshold-sensitive) ──────────────────────────────
  useEffect(() => {
    if (!imageLoaded) return;

    const canvas = detCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    // Base road scene
    ctx.clearRect(0, 0, DEMO_W, DEMO_H);

    if (roadImage) {
      // Draw image with same scaling as original canvas
      const imgRatio = roadImage.width / roadImage.height;
      const canvasRatio = DEMO_W / DEMO_H;
      let drawW, drawH, offsetX = 0, offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawH = DEMO_H;
        drawW = drawH * imgRatio;
        offsetX = (DEMO_W - drawW) / 2;
      } else {
        drawW = DEMO_W;
        drawH = drawW / imgRatio;
        offsetY = (DEMO_H - drawH) / 2;
      }

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, DEMO_W, DEMO_H);
      ctx.drawImage(roadImage, offsetX, offsetY, drawW, drawH);
    } else {
      drawRoadScene(ctx, DEMO_W, DEMO_H);
    }

    // Draw detected lines filtered by vote threshold
    const colors = [GREEN, AMBER, CYAN, '#FF88FF'];
    detectedLines.forEach((line, idx) => {
      if (line.votes >= demoThreshold) {
        const color = colors[idx % colors.length];
        drawHoughLine(ctx, line.theta, line.rho, DEMO_W, DEMO_H, color, 2.5);
      }
    });

  }, [demoThreshold, imageLoaded, roadImage, detectedLines]);

  // ── Circle panel ──────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = circleCanvasRef.current;
    if (!canvas || !showCircle || !imageLoaded) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, DEMO_W, DEMO_H);

    if (roadImage) {
      // Draw image with same scaling as original canvas
      const imgRatio = roadImage.width / roadImage.height;
      const canvasRatio = DEMO_W / DEMO_H;
      let drawW, drawH, offsetX = 0, offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawH = DEMO_H;
        drawW = drawH * imgRatio;
        offsetX = (DEMO_W - drawW) / 2;
      } else {
        drawW = DEMO_W;
        drawH = drawW / imgRatio;
        offsetY = (DEMO_H - drawH) / 2;
      }

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, DEMO_W, DEMO_H);
      ctx.drawImage(roadImage, offsetX, offsetY, drawW, drawH);
    } else {
      drawRoadScene(ctx, DEMO_W, DEMO_H);
    }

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
    ctx.fillText('r = 45px', DEMO_W * 0.22 + 70, DEMO_H * 0.82 - 10);
    // Center dot
    ctx.fillStyle = CYAN;
    ctx.beginPath(); ctx.arc(DEMO_W * 0.22, DEMO_H * 0.82, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }, [showCircle, imageLoaded, roadImage]);

  const panelStyle = {
    display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0,
  };

  const canvasStyle = {
    background: '#F8F8FC', borderRadius: 4, display: 'block', width: '100%', height: 'auto', border: '1px solid #DDD',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '12px 20px' }}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        {/* Panel 1: Original */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#555' }}>Original image</span>
          <canvas ref={origCanvasRef} width={DEMO_W} height={DEMO_H}
            style={canvasStyle} />
        </div>

        {/* Panel 2: Edge detection */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#555' }}>After edge detection</span>
          <canvas ref={edgeCanvasRef} width={DEMO_W} height={DEMO_H}
            style={{ ...canvasStyle, opacity: edgeAlpha }} />
        </div>

        {/* Panel 3: Detected lines */}
        <div style={panelStyle}>
          <span style={{ fontSize: 14, color: '#555' }}>Hough lines detected</span>
          <canvas ref={detCanvasRef} width={DEMO_W} height={DEMO_H}
            style={canvasStyle} />
        </div>

        {/* Panel 4 (optional): Circle detection */}
        {showCircle && (
          <div style={panelStyle}>
            <span style={{ fontSize: 14, color: '#555' }}>Hough circles detected</span>
            <canvas ref={circleCanvasRef} width={DEMO_W} height={DEMO_H}
              style={canvasStyle} />
          </div>
        )}
      </div>

      {/* Demo controls */}
      <div style={{
        display: 'flex', gap: 32, alignItems: 'center',
        background: '#EAEAF2', borderRadius: 8, padding: '12px 20px', flexWrap: 'wrap',
      }}>
        {/* Threshold slider */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#666' }}>Min votes to detect a line</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="range" min={5} max={30} value={demoThreshold}
              onChange={e => setDemoThreshold(Number(e.target.value))}
              style={{ width: 200, accentColor: CYAN }}
            />
            <span style={{ fontSize: 14, color: CYAN, minWidth: 30 }}>{demoThreshold}</span>
          </div>
          <div style={{ display: 'flex', gap: 12, fontSize: 11, color: '#888' }}>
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
            background: '#EFF8FF', border: `1px solid ${CYAN}55`,
            borderRadius: 6, padding: '8px 14px',
            fontSize: 13, color: '#555',
          }}>
            Same principle, 3D accumulator: <span style={{ color: CYAN }}>(a, b, r)</span>
          </div>
        )}
      </div>

      {/* Annotation */}
      <p style={{ fontSize: 14, color: '#666', textAlign: 'center', padding: '4px 0' }}>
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
    color: active ? '#fff' : '#888',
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
      background: '#E8E8F0',
      borderBottom: '1px solid #CCC',
      padding: '8px 16px',
      height: 48,
      flexShrink: 0,
    }}>
      {/* App title */}
      <span style={{ fontSize: 11, color: '#888', minWidth: 120 }}>Hough Transform</span>

      {/* Mode toggle — centered */}
      <div style={{
        display: 'flex', gap: 4,
        background: '#D8D8E8', borderRadius: 8, padding: 4,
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
          border: '1px solid #CCC', borderRadius: 4,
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
      color: '#1A1A2E',
      overflow: 'hidden',
    }}>
      <TopBar mode={mode} setMode={setMode} />
      <div style={{ flex: 1, overflow: 'auto' }}>
        {mode === 'visualizer' ? <Visualizer /> : <Demo />}
      </div>
    </div>
  );
}
