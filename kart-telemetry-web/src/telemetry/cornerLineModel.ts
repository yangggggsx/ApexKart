import type {
  AlignedPoint,
  CornerSegment,
  DriverState,
  LapData,
  ProcessedSample,
  SessionAnalytics,
} from './types';
import type { CustomCornerWalls } from './satelliteTiles';
import type { FullLapOptimalLine } from './fullLapLineSolver';
import {
  availableAccelG,
  availableBrakeG,
  lateralGripAtSpeed,
  smoothVelocityProfileTimeDomain,
} from './vehicleDynamics';

export interface SpineSample {
  s: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  /** Unit left normal (-ty, tx) */
  nx: number;
  ny: number;
  curvature: number;
  /** Signed corridor center in +left normal coordinates */
  corridorCenterOff: number;
  /** Signed left asphalt edge in +left normal coordinates */
  leftEdgeOff: number;
  /** Signed right asphalt edge in +left normal coordinates */
  rightEdgeOff: number;
  /** Inner kerb offset (+left normal) */
  innerEdgeOff: number;
  /** Outer kerb offset (+left normal) */
  outerEdgeOff: number;
}

export interface LineSample {
  s: number;
  x: number;
  y: number;
  /** Signed offset along spine left normal (+ left, - right) */
  offsetM: number;
  /** Signed offset toward corner inside (+ closer to inside kerb, - closer to outside kerb) */
  insideM: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  longG: number;
  latG: number;
  /** Fraction of steady-state lateral grip used at this point (0..100%) */
  latGripUsagePct?: number;
  /** Maximum available trail-braking allocation at this lateral load (0..100% of pure brake limit) */
  availBrakePct?: number;
  /** Lateral weight-transfer load ratio (0..100% of session lateral jerk limit) */
  weightTransferPct?: number;
  state: DriverState;
  /** Elapsed time from start of corner slice (s) */
  t: number;
}

export interface ProjectedLapLine {
  lapNumber: number;
  durationSec: number;
  minSpeedKmh: number;
  entrySpeedKmh: number;
  exitSpeedKmh: number;
  apexRadiusM: number;
  /** 0 = fastest real lap in this corner, 1 = slowest */
  pace01: number;
  rank: number;
  points: LineSample[];
}

export interface PhaseLineMetric {
  label: string;
  /** Target minus Benchmark along inside direction (+ more inside, - more outside) */
  deltaInsideM: number;
  targetSpeedKmh: number;
  refSpeedKmh: number;
  speedDiffKmh: number;
  verdict: string;
}

export interface CornerPhaseDiagnostics {
  entry: PhaseLineMetric;
  apex: PhaseLineMetric & {
    targetRadiusM: number;
    refRadiusM: number;
  };
  exit: PhaseLineMetric;
  maxSepIdx: number;
  maxSepM: number;
  summaryAction: string;
}

export interface CornerLineAnalysis {
  corner: CornerSegment;
  /** +1 if corner turns left (inside is +n), -1 if right (inside is -n) */
  insideSign: 1 | -1;
  trackWidthM: number;
  hasCustomWalls: boolean;
  /** Max real GPS lateral spread observed across all valid laps in this corner */
  realSpreadM: number;
  spine: SpineSample[];
  entryIdx: number;
  apexIdx: number;
  exitIdx: number;
  /** All valid real laps projected onto the corner, sorted fastest -> slowest */
  realLaps: ProjectedLapLine[];
  /** True geometric minimum-curvature (outside-inside-outside) racing line */
  aiLine: ProjectedLapLine;
  defaultFastLapNumber: number;
  defaultTargetLapNumber: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothArray(values: number[], radius: number, passes = 2): number[] {
  let cur = values.slice();
  const n = cur.length;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let wSum = 0;
      const lo = Math.max(0, i - radius);
      const hi = Math.min(n - 1, i + radius);
      for (let j = lo; j <= hi; j++) {
        const w = 1 - Math.abs(j - i) / (radius + 1);
        sum += cur[j] * w;
        wSum += w;
      }
      next[i] = wSum > 0 ? sum / wSum : cur[i];
    }
    cur = next;
  }
  return cur;
}

function circumradius(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
): number {
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  if (area2 < 1e-3 || ab < 0.2 || bc < 0.2 || ca < 0.2) return 120;
  return clamp((ab * bc * ca) / (2 * area2), 3, 120);
}

function computeMinCornerRadius(
  pts: { s: number; x: number; y: number }[],
  entryIdx: number,
  exitIdx: number,
): number {
  const n = pts.length;
  if (n < 7) return 20;
  const totalS = Math.max(1, pts[n - 1].s - pts[0].s);
  const avgDs = totalS / Math.max(1, n - 1);
  // Use a physical ~5m half-chord so GPS noise never produces fake kinks or flat chords
  const span = clamp(Math.round(5.0 / Math.max(0.25, avgDs)), 2, Math.floor((n - 1) / 3));
  const radii: number[] = [];
  const lo = Math.max(span, entryIdx);
  const hi = Math.min(n - 1 - span, exitIdx);
  for (let i = lo; i <= hi; i++) {
    radii.push(circumradius(pts[i - span], pts[i], pts[i + span]));
  }
  if (radii.length === 0) return 20;
  radii.sort((a, b) => a - b);
  // 15th percentile captures the true tightest corner arc while ignoring isolated 1-point GPS spikes
  return radii[Math.floor(radii.length * 0.15)];
}

function projectLapOntoSpine(
  lap: LapData,
  spine: { s: number; x: number; y: number; tx: number; ty: number; nx: number; ny: number }[],
  insideSign: 1 | -1,
  entryIdx: number,
  exitIdx: number,
): ProjectedLapLine | null {
  const samples = lap.samples;
  if (samples.length < 8 || spine.length < 6) return null;

  // Locate best start sample aligned with spine[0] direction
  const s0 = spine[0];
  let bestStart = -1;
  let bestScore = Infinity;
  for (let k = 0; k < samples.length - 1; k++) {
    const a = samples[k];
    const b = samples[k + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 0.05) continue;
    const dot = ((b.x - a.x) * s0.tx + (b.y - a.y) * s0.ty) / segLen;
    if (dot < 0.15) continue;
    const d = Math.hypot(a.x - s0.x, a.y - s0.y);
    if (d < bestScore) {
      bestScore = d;
      bestStart = k;
    }
  }
  if (bestStart < 0 || bestScore > 16) return null;

  const projected: LineSample[] = [];
  let cursor = bestStart;
  let totalDistErr = 0;

  for (let i = 0; i < spine.length; i++) {
    const sp = spine[i];
    const lo = Math.max(0, cursor - 2);
    const hi = Math.min(samples.length - 2, cursor + 24);
    let bestSeg = cursor;
    let bestU = 0;
    let bestD2 = Infinity;

    for (let k = lo; k <= hi; k++) {
      const a = samples[k];
      const b = samples[k + 1];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const len2 = vx * vx + vy * vy;
      if (len2 < 1e-5) continue;
      const len = Math.sqrt(len2);
      const dot = (vx * sp.tx + vy * sp.ty) / len;
      if (dot < -0.15) continue;
      const u = clamp(((sp.x - a.x) * vx + (sp.y - a.y) * vy) / len2, 0, 1);
      const px = a.x + vx * u;
      const py = a.y + vy * u;
      const d2 = (px - sp.x) * (px - sp.x) + (py - sp.y) * (py - sp.y);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSeg = k;
        bestU = u;
      }
    }

    cursor = bestSeg;
    const a: ProcessedSample = samples[bestSeg];
    const b: ProcessedSample = samples[Math.min(samples.length - 1, bestSeg + 1)];
    const px = a.x + (b.x - a.x) * bestU;
    const py = a.y + (b.y - a.y) * bestU;
    const err = Math.sqrt(bestD2);
    totalDistErr += err;

    const offsetM = (px - sp.x) * sp.nx + (py - sp.y) * sp.ny;
    projected.push({
      s: sp.s,
      x: px,
      y: py,
      offsetM,
      insideM: offsetM * insideSign,
      speedKmh: a.speedKmh + (b.speedKmh - a.speedKmh) * bestU,
      throttle: a.inferredThrottle + (b.inferredThrottle - a.inferredThrottle) * bestU,
      brake: a.inferredBrake + (b.inferredBrake - a.inferredBrake) * bestU,
      longG: a.longG + (b.longG - a.longG) * bestU,
      latG: a.latG + (b.latG - a.latG) * bestU,
      state: bestU < 0.5 ? a.driverState : b.driverState,
      t: a.time + (b.time - a.time) * bestU,
    });
  }

  if (totalDistErr / spine.length > 10) return null;

  // Re-zero time to start of slice and guarantee monotonicity
  const t0 = projected[0].t;
  for (let i = 0; i < projected.length; i++) {
    projected[i].t = Math.max(0, projected[i].t - t0);
    if (i > 0 && projected[i].t <= projected[i - 1].t) {
      const ds = Math.max(0.2, spine[i].s - spine[i - 1].s);
      const vMs = Math.max(2, projected[i].speedKmh / 3.6);
      projected[i].t = projected[i - 1].t + ds / vMs;
    }
  }

  const cornerPts = projected.slice(entryIdx, exitIdx + 1);
  const minSpeedKmh = cornerPts.length
    ? Math.min(...cornerPts.map((p) => p.speedKmh))
    : Math.min(...projected.map((p) => p.speedKmh));

  return {
    lapNumber: lap.lapNumber,
    durationSec: projected[projected.length - 1].t,
    minSpeedKmh,
    entrySpeedKmh: projected[entryIdx]?.speedKmh ?? projected[0].speedKmh,
    exitSpeedKmh: projected[exitIdx]?.speedKmh ?? projected[projected.length - 1].speedKmh,
    apexRadiusM: computeMinCornerRadius(projected, entryIdx, exitIdx),
    pace01: 0,
    rank: 0,
    points: projected,
  };
}

function buildFallbackLineFromAligned(
  slice: AlignedPoint[],
  spine: { s: number; x: number; y: number; nx: number; ny: number }[],
  insideSign: 1 | -1,
  useTarget: boolean,
  lapNumber: number,
  entryIdx: number,
  exitIdx: number,
): ProjectedLapLine {
  const t0 = useTarget ? slice[0].targetTime : slice[0].refTime;
  const points: LineSample[] = slice.map((p, i) => {
    const x = useTarget ? p.targetX : p.refX;
    const y = useTarget ? p.targetY : p.refY;
    const offsetM = (x - spine[i].x) * spine[i].nx + (y - spine[i].y) * spine[i].ny;
    return {
      s: p.s,
      x,
      y,
      offsetM,
      insideM: offsetM * insideSign,
      speedKmh: useTarget ? p.targetSpeedKmh : p.refSpeedKmh,
      throttle: useTarget ? p.targetThrottle : p.refThrottle,
      brake: useTarget ? p.targetBrake : p.refBrake,
      longG: useTarget ? p.targetLongG : p.refLongG,
      latG: useTarget ? p.targetLatG : p.refLatG,
      state: useTarget ? p.targetState : p.refState,
      t: Math.max(0, (useTarget ? p.targetTime : p.refTime) - t0),
    };
  });
  for (let i = 1; i < points.length; i++) {
    if (points[i].t <= points[i - 1].t) points[i].t = points[i - 1].t + 0.01;
  }
  const cornerPts = points.slice(entryIdx, exitIdx + 1);
  return {
    lapNumber,
    durationSec: points[points.length - 1].t,
    minSpeedKmh: Math.min(...cornerPts.map((p) => p.speedKmh)),
    entrySpeedKmh: points[entryIdx]?.speedKmh ?? points[0].speedKmh,
    exitSpeedKmh: points[exitIdx]?.speedKmh ?? points[points.length - 1].speedKmh,
    apexRadiusM: computeMinCornerRadius(points, entryIdx, exitIdx),
    pace01: 0,
    rank: 0,
    points,
  };
}

function discreteCurvature(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const bcx = cx - bx;
  const bcy = cy - by;
  const acx = cx - ax;
  const acy = cy - ay;
  const ab = Math.hypot(abx, aby);
  const bc = Math.hypot(bcx, bcy);
  const ac = Math.hypot(acx, acy);
  const denom = ab * bc * ac;
  if (denom < 1e-3) return 0;
  const cross = abx * bcy - aby * bcx;
  return (2 * cross) / denom;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Solves a true smooth minimum-curvature (max-radius) racing line inside the real track corridor
 * by optimizing exact Euclidean curvature energy (L2 + L4) on coarse ~4.5m control stations
 * and cubic-spline interpolating back onto the dense 0.5m spine.
 */
function solveGeometricAiLine(
  spine: SpineSample[],
  insideSign: 1 | -1,
  trackWidthM: number,
  entryIdx: number,
  exitIdx: number,
  session: SessionAnalytics,
  bestRealLap: ProjectedLapLine,
): ProjectedLapLine {
  const n = spine.length;
  const kerbMargin = clamp(trackWidthM * 0.13, 0.85, 1.15);

  const lo = new Array<number>(n);
  const hi = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = spine[i].rightEdgeOff;
    const b = spine[i].leftEdgeOff;
    const rawLo = Math.min(a, b) + kerbMargin;
    const rawHi = Math.max(a, b) - kerbMargin;
    if (rawLo <= rawHi) {
      lo[i] = rawLo;
      hi[i] = rawHi;
    } else {
      lo[i] = hi[i] = spine[i].corridorCenterOff;
    }
  }

  // 1. Pick ~20–28 control stations spaced ~4.5m apart along the corner slice
  const totalS = Math.max(1, spine[n - 1].s - spine[0].s);
  const numCtrl = clamp(Math.round(totalS / 4.5) + 1, 10, Math.min(30, n));
  const ctrlIdx = new Array<number>(numCtrl);
  for (let k = 0; k < numCtrl; k++) {
    ctrlIdx[k] = Math.round((k * (n - 1)) / (numCtrl - 1));
  }

  // Initialize control offsets from the fastest real lap (clamped inside real track walls)
  const cLo = ctrlIdx.map((idx) => lo[idx]);
  const cHi = ctrlIdx.map((idx) => hi[idx]);
  const c = ctrlIdx.map((idx) => clamp(bestRealLap.points[idx].offsetM, lo[idx], hi[idx]));

  const cX = (k: number, val = c[k]) => spine[ctrlIdx[k]].x + spine[ctrlIdx[k]].nx * val;
  const cY = (k: number, val = c[k]) => spine[ctrlIdx[k]].y + spine[ctrlIdx[k]].ny * val;

  const tripleEnergy = (k: number, overrideIdx: number, overrideVal: number): number => {
    if (k <= 0 || k >= numCtrl - 1) return 0;
    const ax = cX(k - 1, k - 1 === overrideIdx ? overrideVal : c[k - 1]);
    const ay = cY(k - 1, k - 1 === overrideIdx ? overrideVal : c[k - 1]);
    const bx = cX(k, k === overrideIdx ? overrideVal : c[k]);
    const by = cY(k, k === overrideIdx ? overrideVal : c[k]);
    const cx = cX(k + 1, k + 1 === overrideIdx ? overrideVal : c[k + 1]);
    const cy = cY(k + 1, k + 1 === overrideIdx ? overrideVal : c[k + 1]);
    const kappa = discreteCurvature(ax, ay, bx, by, cx, cy);
    const k2 = kappa * kappa;
    const ds = 0.5 * (Math.hypot(bx - ax, by - ay) + Math.hypot(cx - bx, cy - by));
    // Pure L2 + L4 curvature energy maximizes minimum turning radius with zero kinks
    return (k2 + 18 * k2 * k2) * ds + 0.00001 * ds;
  };

  const localObj = (k: number, val: number): number =>
    tripleEnergy(k - 1, k, val) + tripleEnergy(k, k, val) + tripleEnergy(k + 1, k, val);

  // 2. Exact coordinate-wise descent (guaranteed monotonic decrease, zero oscillation/kinks)
  const phi = 0.38196601125; // golden ratio complement
  for (let pass = 0; pass < 90; pass++) {
    const stepSpan = pass < 30 ? 1.0 : pass < 60 ? 0.45 : 0.18;
    for (let k = 1; k < numCtrl - 1; k++) {
      const span = cHi[k] - cLo[k];
      if (span < 0.02) continue;
      let a = Math.max(cLo[k], c[k] - span * stepSpan);
      let b = Math.min(cHi[k], c[k] + span * stepSpan);
      // 7 steps of golden-section search find exact local minimum to ~0.02m
      let x1 = a + phi * (b - a);
      let x2 = b - phi * (b - a);
      let f1 = localObj(k, x1);
      let f2 = localObj(k, x2);
      for (let it = 0; it < 7; it++) {
        if (f1 < f2) {
          b = x2;
          x2 = x1;
          f2 = f1;
          x1 = a + phi * (b - a);
          f1 = localObj(k, x1);
        } else {
          a = x1;
          x1 = x2;
          f1 = f2;
          x2 = b - phi * (b - a);
          f2 = localObj(k, x2);
        }
      }
      c[k] = f1 < f2 ? x1 : x2;
    }
    // Gently relax endpoints too so entry/exit naturally start from outside of the turn
    for (const endK of [0, numCtrl - 1]) {
      const span = cHi[endK] - cLo[endK];
      if (span < 0.02) continue;
      let bestV = c[endK];
      let bestF = localObj(endK, bestV);
      for (const delta of [-0.35, -0.12, 0.12, 0.35]) {
        const cand = clamp(c[endK] + delta, cLo[endK], cHi[endK]);
        const f = localObj(endK, cand);
        if (f < bestF) {
          bestF = f;
          bestV = cand;
        }
      }
      c[endK] = bestV;
    }
  }

  // 3. Cubic Catmull-Rom interpolation from control stations back onto the dense 0.5m spine
  const denseD = new Array<number>(n);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    while (seg < numCtrl - 2 && ctrlIdx[seg + 1] < i) seg++;
    const i0 = ctrlIdx[seg];
    const i1 = ctrlIdx[seg + 1];
    const u = i1 > i0 ? clamp((i - i0) / (i1 - i0), 0, 1) : 0;
    const p0 = c[Math.max(0, seg - 1)];
    const p1 = c[seg];
    const p2 = c[seg + 1];
    const p3 = c[Math.min(numCtrl - 1, seg + 2)];
    denseD[i] = clamp(catmullRom(p0, p1, p2, p3, u), lo[i], hi[i]);
  }
  const smoothD = smoothArray(denseD, 2, 1).map((v, i) => clamp(v, lo[i], hi[i]));

  const coords = smoothD.map((off, i) => ({
    s: spine[i].s,
    x: spine[i].x + spine[i].nx * off,
    y: spine[i].y + spine[i].ny * off,
    off,
  }));

  // 4. Unified Vehicle Dynamics QSS speed & trail-braking allocation solver (identical model to Workbench)
  const model = session.vehicleModel;
  const G_ACCEL = 9.80665;
  const topSpeedMs = Math.max(
    (model.terminalSpeedKmh * 1.08) / 3.6,
    (model.topSpeedKmh * 1.12) / 3.6,
    bestRealLap.points[0].speedKmh / 3.6,
    18,
  );

  const avgDs = totalS / Math.max(1, n - 1);
  const curSpan = clamp(Math.round(4.5 / Math.max(0.25, avgDs)), 2, Math.floor((n - 1) / 3));
  const localRadii = new Array<number>(n);
  const vLimit = new Array<number>(n).fill(topSpeedMs);
  for (let i = 0; i < n; i++) {
    const a = coords[Math.max(0, i - curSpan)];
    const b = coords[i];
    const cPt = coords[Math.min(n - 1, i + curSpan)];
    const r = circumradius(a, b, cPt);
    localRadii[i] = r;
    let vEst = Math.min(topSpeedMs, Math.sqrt(model.steadyLatGripG * G_ACCEL * r));
    for (let it = 0; it < 2; it++) {
      const gLat = lateralGripAtSpeed(model, vEst * 3.6);
      vEst = Math.min(topSpeedMs, Math.max(4.5, Math.sqrt(gLat * G_ACCEL * r)));
    }
    vLimit[i] = vEst;
  }

  // 2-pass Forward-Backward with Friction Ellipse + Power-Drag + Centrifugal-Clutch Pickup Lag
  const vFinal = vLimit.slice();
  vFinal[0] = Math.min(vLimit[0], Math.max(4.5, bestRealLap.points[0].speedKmh / 3.6));
  const tauPickup = Math.max(0.1, model.powerPickupLagSec);
  for (let pass = 0; pass < 2; pass++) {
    let prevAccelG = 0;
    let driveFrac = 1;
    for (let i = 1; i < n; i++) {
      const ds = Math.max(0.2, Math.hypot(coords[i].x - coords[i - 1].x, coords[i].y - coords[i - 1].y));
      const curV = vFinal[i - 1];
      const curKmh = curV * 3.6;
      const dt = ds / Math.max(2, curV);
      const latUsedG = (curV * curV) / Math.max(3, localRadii[i - 1]) / G_ACCEL;

      const existingDecelG =
        vFinal[i] < curV ? (curV * curV - vFinal[i] * vFinal[i]) / (2 * ds * G_ACCEL) : 0;
      const speedRatio = curKmh / Math.max(40, model.topSpeedKmh);
      const brakeDriveFloor =
        speedRatio < 0.62 ? 0.16 : 0.16 + 0.52 * Math.min(1, (speedRatio - 0.62) / 0.24);
      if (pass > 0 && existingDecelG > 0.22) {
        driveFrac = brakeDriveFloor + (driveFrac - brakeDriveFloor) * Math.exp(-dt / 0.18);
      } else {
        driveFrac = 1 - (1 - driveFrac) * Math.exp(-dt / tauPickup);
      }

      const { accelG } = availableAccelG(model, curKmh, latUsedG, pass > 0 ? driveFrac : 1);
      const limAccelG =
        accelG >= 0 ? Math.min(accelG, prevAccelG + model.accelJerkLimitGps * dt) : accelG;
      const vNext = Math.sqrt(Math.max(1, curV * curV + 2 * limAccelG * G_ACCEL * ds));
      if (vFinal[i] > vNext) {
        vFinal[i] = vNext;
        prevAccelG = Math.max(0, limAccelG);
      } else {
        prevAccelG = Math.max(0, (vFinal[i] * vFinal[i] - curV * curV) / (2 * ds * G_ACCEL));
      }
    }

    // Backward trail-braking pass (strict Friction Ellipse + Brake Jerk Limit)
    let prevBrakeG = 0;
    for (let i = n - 2; i >= 0; i--) {
      const ds = Math.max(0.2, Math.hypot(coords[i + 1].x - coords[i].x, coords[i + 1].y - coords[i].y));
      const nextV = vFinal[i + 1];
      const dt = ds / Math.max(2, nextV);
      const latUsedG = (nextV * nextV) / Math.max(3, localRadii[i]) / G_ACCEL;
      const { brakeG } = availableBrakeG(model, nextV * 3.6, latUsedG);
      const limBrakeG = Math.min(brakeG, prevBrakeG + model.brakeJerkLimitGps * dt);
      const vPrev = Math.sqrt(nextV * nextV + 2 * limBrakeG * G_ACCEL * ds);
      if (vFinal[i] > vPrev) {
        vFinal[i] = vPrev;
        prevBrakeG = limBrakeG;
      } else {
        prevBrakeG = Math.max(0, (vFinal[i] * vFinal[i] - nextV * nextV) / (2 * ds * G_ACCEL));
      }
    }
  }

  const cornerSegDs = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const j = Math.min(n - 1, i + 1);
    const prev = Math.max(0, j - 1);
    cornerSegDs[i] = Math.max(0.2, Math.hypot(coords[j].x - coords[prev].x, coords[j].y - coords[prev].y));
  }
  const vFinalSmooth = smoothVelocityProfileTimeDomain(vFinal, cornerSegDs, vLimit, 0.16, false);
  for (let i = 0; i < n; i++) vFinal[i] = vFinalSmooth[i];

  const points: LineSample[] = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const ds = Math.max(0.2, Math.hypot(coords[i].x - coords[i - 1].x, coords[i].y - coords[i - 1].y));
      const vAvg = Math.max(2, 0.5 * (vFinal[i] + vFinal[i - 1]));
      t += ds / vAvg;
    }
    const vPrev = vFinal[Math.max(0, i - 1)];
    const vNext = vFinal[Math.min(n - 1, i + 1)];
    const dsSpan = Math.max(0.5, spine[Math.min(n - 1, i + 1)].s - spine[Math.max(0, i - 1)].s);
    const longMs2 = (vNext * vNext - vPrev * vPrev) / (2 * dsSpan);
    const longG = clamp(longMs2 / G_ACCEL, -1.6, 0.8);
    const rLocal = localRadii[i];
    const absLatG = (vFinal[i] * vFinal[i]) / Math.max(3, rLocal) / G_ACCEL;
    const { brakeG: availB, latUsageRatio } = availableBrakeG(model, vFinal[i] * 3.6, absLatG);
    const braking = longG < -0.08;
    const throttle = braking ? 0 : clamp(longG > 0.03 ? 100 : 65, 0, 100);
    const brake = braking
      ? clamp((-longG / Math.max(0.35, model.pureBrakeLimitG)) * 100, 8, 100)
      : 0;
    const state: DriverState = braking ? 'braking' : longG > 0.03 ? 'throttle' : 'coasting';

    points.push({
      s: spine[i].s,
      x: coords[i].x,
      y: coords[i].y,
      offsetM: coords[i].off,
      insideM: coords[i].off * insideSign,
      speedKmh: vFinal[i] * 3.6,
      throttle,
      brake,
      longG,
      latG: clamp(absLatG * insideSign, -2.5, 2.5),
      latGripUsagePct: Math.round(latUsageRatio * 100),
      availBrakePct: Math.round((availB / Math.max(0.35, model.pureBrakeLimitG)) * 100),
      state,
      t,
    });
  }

  const cornerPts = points.slice(entryIdx, exitIdx + 1);
  return {
    lapNumber: -1,
    durationSec: t,
    minSpeedKmh: Math.min(...cornerPts.map((p) => p.speedKmh)),
    entrySpeedKmh: points[entryIdx]?.speedKmh ?? points[0].speedKmh,
    exitSpeedKmh: points[exitIdx]?.speedKmh ?? points[n - 1].speedKmh,
    apexRadiusM: computeMinCornerRadius(points, entryIdx, exitIdx),
    pace01: 0,
    rank: 0,
    points,
  };
}

function projectWallPolylineToInside(
  wallPts: { x: number; y: number }[],
  rawSpine: { x: number; y: number; nx: number; ny: number }[],
  insideSign: 1 | -1,
): number[] | null {
  if (wallPts.length < 2 || rawSpine.length < 2) return null;
  const n = rawSpine.length;
  const anchors: { idx: number; inside: number }[] = [];

  for (const pt of wallPts) {
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < n; i++) {
      const dx = pt.x - rawSpine[i].x;
      const dy = pt.y - rawSpine[i].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    const sp = rawSpine[bestIdx];
    const off = (pt.x - sp.x) * sp.nx + (pt.y - sp.y) * sp.ny;
    anchors.push({ idx: bestIdx, inside: off * insideSign });
  }

  anchors.sort((a, b) => a.idx - b.idx);
  // Collapse duplicate indices by averaging
  const merged: { idx: number; inside: number }[] = [];
  for (const a of anchors) {
    const prev = merged[merged.length - 1];
    if (prev && prev.idx === a.idx) {
      prev.inside = 0.5 * (prev.inside + a.inside);
    } else {
      merged.push({ ...a });
    }
  }
  if (merged.length < 2) return null;

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (i <= merged[0].idx) {
      out[i] = merged[0].inside;
    } else if (i >= merged[merged.length - 1].idx) {
      out[i] = merged[merged.length - 1].inside;
    } else {
      let k = 0;
      while (k < merged.length - 2 && merged[k + 1].idx < i) k++;
      const a = merged[k];
      const b = merged[k + 1];
      const u = (i - a.idx) / Math.max(1, b.idx - a.idx);
      out[i] = a.inside + (b.inside - a.inside) * u;
    }
  }
  return smoothArray(out, 2, 1);
}

export function buildCornerLineAnalysis(
  session: SessionAnalytics,
  corner: CornerSegment,
  requestedTrackWidthM = 8.0,
  customWalls?: CustomCornerWalls | null,
  fullLapLine?: FullLapOptimalLine | null,
  linkedNextCorner?: CornerSegment | null,
): CornerLineAnalysis | null {
  const maxS = session.alignedPoints.at(-1)?.s ?? 0;
  const startS = Math.max(0, corner.entryS - 24);
  const rawEndS =
    linkedNextCorner && linkedNextCorner.exitS > corner.exitS
      ? linkedNextCorner.exitS + 24
      : corner.exitS + 26;
  const endS = Math.min(maxS, rawEndS);
  const sliceIndices: number[] = [];
  for (let idx = 0; idx < session.alignedPoints.length; idx++) {
    const sVal = session.alignedPoints[idx].s;
    if (sVal >= startS && sVal <= endS) sliceIndices.push(idx);
  }
  const slice = sliceIndices.map((idx) => session.alignedPoints[idx]);
  if (slice.length < 6) return null;

  const n = slice.length;
  // Build raw spine tangents & left normals from reference trajectory
  const rawSpine = slice.map((p, i) => {
    const a = slice[Math.max(0, i - 2)];
    const b = slice[Math.min(n - 1, i + 2)];
    const dx = b.refX - a.refX;
    const dy = b.refY - a.refY;
    const len = Math.hypot(dx, dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    return {
      s: p.s,
      x: p.refX,
      y: p.refY,
      tx,
      ty,
      nx: -ty,
      ny: tx,
      curvature: p.trackCurvature,
    };
  });

  let entryIdx = 0;
  let apexIdx = Math.floor(n / 2);
  let exitIdx = n - 1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(rawSpine[i].s - corner.entryS) < Math.abs(rawSpine[entryIdx].s - corner.entryS)) {
      entryIdx = i;
    }
    if (Math.abs(rawSpine[i].s - corner.apexS) < Math.abs(rawSpine[apexIdx].s - corner.apexS)) {
      apexIdx = i;
    }
    if (Math.abs(rawSpine[i].s - corner.exitS) < Math.abs(rawSpine[exitIdx].s - corner.exitS)) {
      exitIdx = i;
    }
  }
  entryIdx = clamp(entryIdx, 1, n - 3);
  exitIdx = clamp(exitIdx, entryIdx + 2, n - 2);
  apexIdx = clamp(apexIdx, entryIdx + 1, exitIdx - 1);

  // Determine exact turn inside direction from actual discrete geometry cross product
  let turnSum = 0;
  for (let i = entryIdx; i < exitIdx; i++) {
    const cross = rawSpine[i].tx * rawSpine[i + 1].ty - rawSpine[i].ty * rawSpine[i + 1].tx;
    turnSum += cross;
  }
  const insideSign: 1 | -1 =
    Math.abs(turnSum) > 1e-4 ? (turnSum > 0 ? 1 : -1) : corner.direction === 'left' ? 1 : -1;

  // Project all real session laps onto this corner spine
  const candidateLaps = session.laps.filter((l) => l.isValidFlyingLap && l.sessionTag !== 'simulated');
  const pool = candidateLaps.length > 0 ? candidateLaps : session.laps.filter((l) => l.sessionTag !== 'simulated');

  let realLaps: ProjectedLapLine[] = [];
  for (const lap of pool) {
    const proj = projectLapOntoSpine(lap, rawSpine, insideSign, entryIdx, exitIdx);
    if (proj) realLaps.push(proj);
  }

  if (realLaps.length === 0) {
    realLaps = [
      buildFallbackLineFromAligned(
        slice,
        rawSpine,
        insideSign,
        false,
        session.referenceLapNumber > 0 ? session.referenceLapNumber : session.bestLapNumber,
        entryIdx,
        exitIdx,
      ),
    ];
    if (session.targetLapNumber !== realLaps[0].lapNumber && session.targetLapNumber > 0) {
      realLaps.push(
        buildFallbackLineFromAligned(
          slice,
          rawSpine,
          insideSign,
          true,
          session.targetLapNumber,
          entryIdx,
          exitIdx,
        ),
      );
    }
  }

  // Sort fastest -> slowest in this specific corner
  realLaps.sort((a, b) => a.durationSec - b.durationSec);
  const fastDur = realLaps[0].durationSec;
  const slowDur = realLaps[realLaps.length - 1].durationSec;
  const durSpan = Math.max(0.02, slowDur - fastDur);
  realLaps.forEach((lap, idx) => {
    lap.rank = idx + 1;
    lap.pace01 = realLaps.length > 1 ? clamp((lap.durationSec - fastDur) / durSpan, 0, 1) : 0;
  });

  // Compute real driven envelope across all valid laps
  const innerEnv = new Array<number>(n);
  const outerEnv = new Array<number>(n);
  let realSpreadM = 0;
  for (let i = 0; i < n; i++) {
    let maxIn = -Infinity;
    let minIn = Infinity;
    for (const lap of realLaps) {
      const v = lap.points[i].insideM;
      if (v > maxIn) maxIn = v;
      if (v < minIn) minIn = v;
    }
    innerEnv[i] = maxIn;
    outerEnv[i] = minIn;
    realSpreadM = Math.max(realSpreadM, maxIn - minIn);
  }

  let trackWidthM = Math.max(requestedTrackWidthM, realSpreadM + 2.2);
  let hasCustomWalls = false;
  let spine: SpineSample[];

  const customInner = customWalls
    ? projectWallPolylineToInside(customWalls.inner, rawSpine, insideSign)
    : null;
  const customOuter = customWalls
    ? projectWallPolylineToInside(customWalls.outer, rawSpine, insideSign)
    : null;

  if (customInner && customOuter) {
    hasCustomWalls = true;
    let widthSum = 0;
    spine = rawSpine.map((sp, i) => {
      const inVal = Math.max(customInner[i], customOuter[i]);
      const outVal = Math.min(customInner[i], customOuter[i]);
      const safeIn = inVal - outVal < 2.6 ? 0.5 * (inVal + outVal) + 1.3 : inVal;
      const safeOut = inVal - outVal < 2.6 ? 0.5 * (inVal + outVal) - 1.3 : outVal;
      widthSum += safeIn - safeOut;
      const cOff = 0.5 * (safeIn + safeOut) * insideSign;
      const innerEdgeOff = safeIn * insideSign;
      const outerEdgeOff = safeOut * insideSign;
      return {
        ...sp,
        corridorCenterOff: cOff,
        leftEdgeOff: Math.max(innerEdgeOff, outerEdgeOff),
        rightEdgeOff: Math.min(innerEdgeOff, outerEdgeOff),
        innerEdgeOff,
        outerEdgeOff,
      };
    });
    trackWidthM = widthSum / n;
  } else {
    const halfW = trackWidthM * 0.5;
    const cornerLenS = Math.max(14, corner.exitS - corner.entryS);
    const sigma = Math.max(10, cornerLenS * 0.48);

    // Position asphalt corridor realistically: apex hugs inside kerb; straight outer wall sits tight
    // against tightly-parallel exit/entry trajectories so we don't invent road beyond real barriers.
    const rawCenterInside = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const ds = rawSpine[i].s - corner.apexS;
      const apexW = Math.exp(-0.5 * (ds / sigma) * (ds / sigma));
      const centerAtApex = innerEnv[i] + 1.05 - halfW;
      const centerAtStraight = outerEnv[i] - 0.85 + halfW;
      rawCenterInside[i] = apexW * centerAtApex + (1 - apexW) * centerAtStraight;
    }

    let smoothCenterInside = smoothArray(rawCenterInside, Math.max(4, Math.floor(n / 7)), 3);
    // Guarantee every real GPS lap stays comfortably inside the asphalt edges
    for (let i = 0; i < n; i++) {
      const minCenter = innerEnv[i] + 0.65 - halfW;
      const maxCenter = outerEnv[i] - 0.65 + halfW;
      if (minCenter <= maxCenter) {
        smoothCenterInside[i] = clamp(smoothCenterInside[i], minCenter, maxCenter);
      } else {
        smoothCenterInside[i] = 0.5 * (innerEnv[i] + outerEnv[i]);
      }
    }
    smoothCenterInside = smoothArray(smoothCenterInside, 2, 1);

    spine = rawSpine.map((sp, i) => {
      const cOff = smoothCenterInside[i] * insideSign;
      const innerEdgeOff = (smoothCenterInside[i] + halfW) * insideSign;
      const outerEdgeOff = (smoothCenterInside[i] - halfW) * insideSign;
      return {
        ...sp,
        corridorCenterOff: cOff,
        leftEdgeOff: Math.max(innerEdgeOff, outerEdgeOff),
        rightEdgeOff: Math.min(innerEdgeOff, outerEdgeOff),
        innerEdgeOff,
        outerEdgeOff,
      };
    });
  }

  const bestReal = realLaps[0];
  let aiLine: ProjectedLapLine;

  if (fullLapLine && fullLapLine.points.length === session.alignedPoints.length) {
    // Slice directly from the continuous closed-loop full-lap optimal line so linked corners (e.g. T3 -> T4)
    // flow seamlessly with zero boundary disconnection and full lateral weight-transfer physics!
    const t0 = fullLapLine.points[sliceIndices[0]].t;
    const slicedPts: LineSample[] = sliceIndices.map((globalIdx, i) => {
      const fp = fullLapLine.points[globalIdx];
      const sp = spine[i];
      const off = (fp.x - sp.x) * sp.nx + (fp.y - sp.y) * sp.ny;
      return {
        s: fp.s,
        x: fp.x,
        y: fp.y,
        offsetM: off,
        insideM: off * insideSign,
        speedKmh: fp.speedKmh,
        throttle: fp.throttle,
        brake: fp.brake,
        longG: fp.longG,
        latG: fp.latG,
        latGripUsagePct: fp.latGripUsagePct,
        availBrakePct: fp.availBrakePct,
        weightTransferPct: fp.weightTransferPct,
        state: fp.state,
        t: Math.max(0, fp.t - t0),
      };
    });
    for (let i = 1; i < slicedPts.length; i++) {
      if (slicedPts[i].t <= slicedPts[i - 1].t) slicedPts[i].t = slicedPts[i - 1].t + 0.005;
    }
    const cornerPts = slicedPts.slice(entryIdx, exitIdx + 1);
    aiLine = {
      lapNumber: -1,
      durationSec: slicedPts[slicedPts.length - 1].t,
      minSpeedKmh: Math.min(...cornerPts.map((p) => p.speedKmh)),
      entrySpeedKmh: slicedPts[entryIdx]?.speedKmh ?? slicedPts[0].speedKmh,
      exitSpeedKmh: slicedPts[exitIdx]?.speedKmh ?? slicedPts[slicedPts.length - 1].speedKmh,
      apexRadiusM: computeMinCornerRadius(slicedPts, entryIdx, exitIdx),
      pace01: 0,
      rank: 0,
      points: slicedPts,
    };
  } else {
    aiLine = solveGeometricAiLine(
      spine,
      insideSign,
      trackWidthM,
      entryIdx,
      exitIdx,
      session,
      bestReal,
    );
  }

  // Choose sensible defaults: Corner Fastest Real Lap vs Current Target Lap (or slowest if same)
  const defaultFastLapNumber = bestReal.lapNumber;
  const targetExists = realLaps.some((l) => l.lapNumber === session.targetLapNumber);
  const defaultTargetLapNumber =
    targetExists && session.targetLapNumber !== defaultFastLapNumber
      ? session.targetLapNumber
      : realLaps[realLaps.length - 1].lapNumber;

  return {
    corner,
    insideSign,
    trackWidthM,
    hasCustomWalls,
    realSpreadM,
    spine,
    entryIdx,
    apexIdx,
    exitIdx,
    realLaps,
    aiLine,
    defaultFastLapNumber,
    defaultTargetLapNumber,
  };
}

function meanRange(arr: LineSample[], lo: number, hi: number, pick: (p: LineSample) => number): number {
  const a = clamp(lo, 0, arr.length - 1);
  const b = clamp(hi, a, arr.length - 1);
  let sum = 0;
  for (let i = a; i <= b; i++) sum += pick(arr[i]);
  return sum / Math.max(1, b - a + 1);
}

export function diagnoseLineComparison(
  analysis: CornerLineAnalysis,
  refLine: ProjectedLapLine,
  targetLine: ProjectedLapLine,
  refIsAi: boolean,
): CornerPhaseDiagnostics {
  const { entryIdx, apexIdx, exitIdx } = analysis;
  const n = analysis.spine.length;

  const entryLo = Math.max(0, entryIdx - 4);
  const entryHi = Math.min(n - 1, entryIdx + 3);
  const apexLo = Math.max(0, apexIdx - 3);
  const apexHi = Math.min(n - 1, apexIdx + 3);
  const exitLo = Math.max(0, exitIdx - 3);
  const exitHi = Math.min(n - 1, exitIdx + 5);

  const entryDelta =
    meanRange(targetLine.points, entryLo, entryHi, (p) => p.insideM) -
    meanRange(refLine.points, entryLo, entryHi, (p) => p.insideM);
  const apexDelta =
    meanRange(targetLine.points, apexLo, apexHi, (p) => p.insideM) -
    meanRange(refLine.points, apexLo, apexHi, (p) => p.insideM);
  const exitDelta =
    meanRange(targetLine.points, exitLo, exitHi, (p) => p.insideM) -
    meanRange(refLine.points, exitLo, exitHi, (p) => p.insideM);

  const entryRefSpd = meanRange(refLine.points, entryLo, entryHi, (p) => p.speedKmh);
  const entryTgtSpd = meanRange(targetLine.points, entryLo, entryHi, (p) => p.speedKmh);
  const apexRefSpd = refLine.minSpeedKmh;
  const apexTgtSpd = targetLine.minSpeedKmh;
  const exitRefSpd = meanRange(refLine.points, exitLo, exitHi, (p) => p.speedKmh);
  const exitTgtSpd = meanRange(targetLine.points, exitLo, exitHi, (p) => p.speedKmh);

  const refLabel = refIsAi ? '理想线' : `L${refLine.lapNumber}`;
  const fmtOffset = (d: number, phase: 'entry' | 'apex' | 'exit') => {
    const abs = Math.abs(d);
    if (abs < 0.22) return `与${refLabel}基本重合`;
    if (phase === 'entry') {
      return d > 0
        ? `偏内 ${abs.toFixed(1)}m（入弯未用足外侧）`
        : `偏外 ${abs.toFixed(1)}m（入弯更靠外侧）`;
    }
    if (phase === 'apex') {
      return d < 0
        ? `偏外 ${abs.toFixed(1)}m（未贴紧内侧弯心）`
        : `偏内 ${abs.toFixed(1)}m（贴弯心更紧）`;
    }
    return d > 0
      ? `偏内 ${abs.toFixed(1)}m（出弯未顺势放宽）`
      : `偏外 ${abs.toFixed(1)}m（出弯更早放宽）`;
  };

  let maxSepIdx = apexIdx;
  let maxSepM = 0;
  for (let i = entryLo; i <= exitHi; i++) {
    const sep = Math.abs(targetLine.points[i].insideM - refLine.points[i].insideM);
    if (sep > maxSepM) {
      maxSepM = sep;
      maxSepIdx = i;
    }
  }

  // Construct substantive, factual single-sentence takeaway
  const findings: string[] = [];
  if (entryDelta >= 0.35) {
    findings.push(`入弯提前向内靠了 ${entryDelta.toFixed(1)}m，先把车摆到外侧再切入`);
  }
  if (apexDelta <= -0.35) {
    findings.push(`弯心离内侧差 ${Math.abs(apexDelta).toFixed(1)}m，多贴内侧路肩可拉大弯弧`);
  }
  if (exitDelta >= 0.35) {
    findings.push(`出弯少用外侧 ${exitDelta.toFixed(1)}m，顺势放宽可以更早全油`);
  }
  const radiusGain = refLine.apexRadiusM - targetLine.apexRadiusM;
  if (radiusGain >= 0.8) {
    findings.push(
      `转弯半径小了 ${radiusGain.toFixed(1)}m（${targetLine.apexRadiusM.toFixed(1)}m vs ${refLine.apexRadiusM.toFixed(1)}m），弯心少带了 ${Math.max(0, apexRefSpd - apexTgtSpd).toFixed(1)} km/h`,
    );
  }
  const summaryAction = findings.length
    ? findings.slice(0, 2).join('；') + '。'
    : Math.abs(exitTgtSpd - exitRefSpd) >= 1.5
      ? `两圈走线偏差很小（最大 ${maxSepM.toFixed(1)}m），主要差距在于过弯速度与出弯开油时机（出弯差 ${(exitTgtSpd - exitRefSpd).toFixed(1)} km/h）。`
      : `当前走线与${refLabel}高度接近（最大偏差仅 ${maxSepM.toFixed(1)}m），说明本弯走线稳定。`;

  return {
    entry: {
      label: '入弯 Entry',
      deltaInsideM: entryDelta,
      targetSpeedKmh: entryTgtSpd,
      refSpeedKmh: entryRefSpd,
      speedDiffKmh: entryTgtSpd - entryRefSpd,
      verdict: fmtOffset(entryDelta, 'entry'),
    },
    apex: {
      label: '弯心 Apex',
      deltaInsideM: apexDelta,
      targetSpeedKmh: apexTgtSpd,
      refSpeedKmh: apexRefSpd,
      speedDiffKmh: apexTgtSpd - apexRefSpd,
      targetRadiusM: targetLine.apexRadiusM,
      refRadiusM: refLine.apexRadiusM,
      verdict: fmtOffset(apexDelta, 'apex'),
    },
    exit: {
      label: '出弯 Exit',
      deltaInsideM: exitDelta,
      targetSpeedKmh: exitTgtSpd,
      refSpeedKmh: exitRefSpd,
      speedDiffKmh: exitTgtSpd - exitRefSpd,
      verdict: fmtOffset(exitDelta, 'exit'),
    },
    maxSepIdx,
    maxSepM,
    summaryAction,
  };
}
