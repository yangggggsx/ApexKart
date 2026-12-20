import type {
  AlignedPoint,
  CornerSegment,
  DriverState,
  LapData,
  SessionAnalytics,
} from './types';
import type { CustomCornerWalls } from './satelliteTiles';
import {
  availableBrakeG,
  lateralGripAtSpeed,
  solveUnifiedKartDynamics,
  type VehicleDynamicsModel,
} from './vehicleDynamics';

const G_ACCEL = 9.80665;

export interface FullLapLinePoint {
  s: number;
  x: number;
  y: number;
  /** Signed lateral offset from PB spine (+ left normal, - right normal) */
  offsetM: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  longG: number;
  latG: number;
  latGripUsagePct: number;
  availBrakePct: number;
  /** Lateral weight-transfer load ratio (0..100% of session lateral jerk limit) */
  weightTransferPct: number;
  state: DriverState;
  t: number;
}

export interface CornerGainDecomposition {
  /** Pure time saved by optimizing the racing line geometry under the same GGV model (s) */
  lineGainSec: number;
  /** Time saved along the existing PB line purely via better braking, apex speed & throttle (s) */
  drivingGainSec: number;
  sameLineGgvSec: number;
  optLineGgvSec: number;
}

export interface FullLapOptimalLine {
  lapTimeSec: number;
  /** TUM GGV simulated lap time along PB's original path (apples-to-apples baseline) */
  sameLineLapTimeSec: number;
  /** Pure full-lap gain attributable to racing-line optimization alone (s) */
  totalLineGainSec: number;
  totalDistanceM: number;
  points: FullLapLinePoint[];
  /** Unified closed-loop track left/right corridor boundaries (+left normal) */
  leftEdgeOff: number[];
  rightEdgeOff: number[];
  /** Whether boundaries are pure single-session GPS inner/outer envelope or include manual wall overrides */
  boundarySource: 'gps-envelope' | 'custom-override';
  /** Number of valid flying laps from this session used to construct the GPS envelope */
  validLapCount: number;
  /** Per-corner honest decomposition: line optimization vs driving execution */
  cornerDecomposition: Record<string, CornerGainDecomposition>;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrap(i: number, n: number): number {
  return ((i % n) + n) % n;
}

function smoothCyclic(values: number[], radius: number, passes = 2): number[] {
  let cur = values.slice();
  const n = cur.length;
  for (let p = 0; p < passes; p++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let wSum = 0;
      for (let d = -radius; d <= radius; d++) {
        const w = 1 - Math.abs(d) / (radius + 1);
        sum += cur[wrap(i + d, n)] * w;
        wSum += w;
      }
      next[i] = wSum > 0 ? sum / wSum : cur[i];
    }
    cur = next;
  }
  return cur;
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
 * Project a custom wall polyline onto a subset of full-lap control stations covering a corner.
 */
function projectCornerWallOntoControl(
  wallPts: { x: number; y: number }[],
  ctrl: { s: number; x: number; y: number; nx: number; ny: number }[],
  validIndices: number[],
): Map<number, number> | null {
  if (wallPts.length < 2 || validIndices.length < 2) return null;
  const anchors: { pos: number; off: number }[] = [];

  for (const pt of wallPts) {
    let bestPos = 0;
    let bestD2 = Infinity;
    for (let pos = 0; pos < validIndices.length; pos++) {
      const sp = ctrl[validIndices[pos]];
      const d2 = (pt.x - sp.x) ** 2 + (pt.y - sp.y) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestPos = pos;
      }
    }
    const sp = ctrl[validIndices[bestPos]];
    const off = (pt.x - sp.x) * sp.nx + (pt.y - sp.y) * sp.ny;
    anchors.push({ pos: bestPos, off });
  }

  anchors.sort((a, b) => a.pos - b.pos);
  const merged: { pos: number; off: number }[] = [];
  for (const a of anchors) {
    const prev = merged[merged.length - 1];
    if (prev && prev.pos === a.pos) prev.off = 0.5 * (prev.off + a.off);
    else merged.push({ ...a });
  }
  if (merged.length < 2) return null;

  const out = new Map<number, number>();
  const firstPos = merged[0].pos;
  const lastPos = merged[merged.length - 1].pos;
  for (let pos = firstPos; pos <= lastPos; pos++) {
    let k = 0;
    while (k < merged.length - 2 && merged[k + 1].pos < pos) k++;
    const a = merged[k];
    const b = merged[k + 1];
    const u = (pos - a.pos) / Math.max(1, b.pos - a.pos);
    out.set(validIndices[pos], a.off + (b.off - a.off) * u);
  }
  return out;
}

/**
 * Solves ONE continuous, periodic closed-loop optimal racing line around the ENTIRE circuit:
 * - Minimizes coupled curvature (L2 + L4) AND curvature-rate (dKappa/ds)^2 (lateral weight-transfer smoothness!)
 *   so linked S-bends / chicanes (e.g. T3 -> T4) flow seamlessly as one unified maneuver.
 * - Integrates all user-refined / satellite-detected real corner boundaries seamlessly into the closed-loop corridor.
 * - Evaluates full-lap cyclic Forward-Backward QSS physics with the session's VehicleDynamicsModel
 *   (2D Friction Ellipse + speed-dependent steady grip + longitudinal & lateral weight-transfer jerk limits).
 */
export function solveFullLapOptimalLineCore(params: {
  aligned: AlignedPoint[];
  /** Optional PB spine coordinates so the optimal line is invariant to whichever lap is picked as reference */
  pbSpine?: { x: number; y: number }[];
  validLaps: LapData[];
  corners: CornerSegment[];
  vehicleModel: VehicleDynamicsModel;
  wallsByCorner?: Record<string, CustomCornerWalls>;
}): FullLapOptimalLine | null {
  const { aligned, pbSpine, corners, vehicleModel: model, wallsByCorner = {} } = params;
  const n = aligned.length;
  if (n < 30) return null;

  const totalS = Math.max(20, aligned[n - 1].s);
  const getSpineX = (i: number) => pbSpine?.[i]?.x ?? aligned[i].refX;
  const getSpineY = (i: number) => pbSpine?.[i]?.y ?? aligned[i].refY;

  // 1. Build closed-loop dense spine with periodic tangents & left normals (anchored on PB)
  const spine = aligned.map((p, i) => {
    const iPrev = wrap(i - 2, n);
    const iNext = wrap(i + 2, n);
    const dx = getSpineX(iNext) - getSpineX(iPrev);
    const dy = getSpineY(iNext) - getSpineY(iPrev);
    const len = Math.hypot(dx, dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    return {
      s: p.s,
      x: getSpineX(i),
      y: getSpineY(i),
      tx,
      ty,
      nx: -ty,
      ny: tx,
      curvature: p.trackCurvature,
    };
  });

  // 2. Coarse periodic control grid (~5.0m spacing, 45..180 nodes)
  const M = clamp(Math.round(totalS / 5.0), 45, Math.min(180, Math.floor(n / 2)));
  const ctrlIdx = new Array<number>(M);
  for (let k = 0; k < M; k++) {
    ctrlIdx[k] = Math.floor((k * n) / M);
  }
  const ctrl = ctrlIdx.map((idx) => spine[idx]);

  // 3. Measure pure single-session GPS inner/outer lateral envelope across all valid flying laps
  // Decoupled 100% from satellite imagery: only drivable asphalt actually proven by this session's wheels.
  const stationOffs: number[][] = Array.from({ length: M }, () => [0]);
  const validLaps = params.validLaps.filter(
    (l) => l.isValidFlyingLap && l.sessionTag !== 'simulated' && l.sessionTag !== 'external_ref',
  );
  for (const lap of validLaps) {
    const pts = lap.samples;
    if (pts.length < 15) continue;
    let cursor = 0;
    for (let k = 0; k < M; k++) {
      const sp = ctrl[k];
      let bestIdx = cursor;
      let bestD2 = Infinity;
      const win = k === 0 ? pts.length : 45;
      for (let step = -8; step <= win; step++) {
        const idx = wrap(cursor + step, pts.length);
        const d2 = (pts[idx].x - sp.x) ** 2 + (pts[idx].y - sp.y) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }
      if (bestD2 > 144) {
        for (let idx = 0; idx < pts.length; idx++) {
          const d2 = (pts[idx].x - sp.x) ** 2 + (pts[idx].y - sp.y) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = idx;
          }
        }
      }
      cursor = bestIdx;
      if (bestD2 <= 64) {
        const off = (pts[bestIdx].x - sp.x) * sp.nx + (pts[bestIdx].y - sp.y) * sp.ny;
        if (Math.abs(off) <= 6.0) {
          stationOffs[k].push(off);
        }
      }
    }
  }

  // Extract pure GPS innermost / outermost trajectory bounds at every station (guarding against single-lap GPS spikes)
  const rawLeft = new Array<number>(M).fill(0);
  const rawRight = new Array<number>(M).fill(0);
  for (let k = 0; k < M; k++) {
    const arr = stationOffs[k].sort((a, b) => a - b);
    let lo = arr[0];
    let hi = arr[arr.length - 1];
    // Reject isolated wild single-lap GPS glitch (> 3.0m outside the 2nd-most-extreme lap)
    if (arr.length >= 6) {
      if (arr[1] - lo > 3.0) lo = arr[1];
      if (hi - arr[arr.length - 2] > 3.0) hi = arr[arr.length - 2];
    }
    rawRight[k] = Math.min(0, lo);
    rawLeft[k] = Math.max(0, hi);
  }

  // 4. Pure GPS Envelope Corridor: light 1-station continuity smoothing that strictly contains all proven GPS laps
  // ZERO fabricated 8m asphalt! Kerb dodges (like T3) & tight outer-wall straights (like T2 exit) stay 100% honest.
  const smoothLeft = smoothCyclic(rawLeft, 1, 1);
  const smoothRight = smoothCyclic(rawRight, 1, 1);
  const cLeft = new Array<number>(M);
  const cRight = new Array<number>(M);
  const isCustomStation = new Uint8Array(M);
  for (let k = 0; k < M; k++) {
    cLeft[k] = Math.max(smoothLeft[k], rawLeft[k]);
    cRight[k] = Math.min(smoothRight[k], rawRight[k]);
  }

  // 5. Optional manual user-edited corner boundaries override ONLY the edited corner stations
  let hasAnyCustomWall = false;
  for (const corner of corners) {
    const walls = wallsByCorner[corner.id];
    if (!walls || walls.inner.length < 2 || walls.outer.length < 2) continue;
    const sStart = Math.max(0, corner.entryS - 24);
    const sEnd = Math.min(totalS, corner.exitS + 26);
    const validK: number[] = [];
    for (let k = 0; k < M; k++) {
      if (ctrl[k].s >= sStart && ctrl[k].s <= sEnd) validK.push(k);
    }
    const inMap = projectCornerWallOntoControl(walls.inner, ctrl, validK);
    const outMap = projectCornerWallOntoControl(walls.outer, ctrl, validK);
    if (!inMap || !outMap) continue;
    for (const k of validK) {
      const a = inMap.get(k);
      const b = outMap.get(k);
      if (a === undefined || b === undefined) continue;
      const hi = Math.max(a, b);
      const lo = Math.min(a, b);
      if (hi - lo >= 2.2) {
        cLeft[k] = hi;
        cRight[k] = lo;
        isCustomStation[k] = 1;
        hasAnyCustomWall = true;
      }
    }
  }

  // Smooth manual-override transitions gently; keep pure GPS envelope exact
  const leftEdgeCtrl = hasAnyCustomWall ? smoothCyclic(cLeft, 1, 1) : cLeft;
  const rightEdgeCtrl = hasAnyCustomWall ? smoothCyclic(cRight, 1, 1) : cRight;

  const cLo = new Array<number>(M);
  const cHi = new Array<number>(M);
  const c = new Array<number>(M);
  for (let k = 0; k < M; k++) {
    // Pure GPS trajectories are already proven kart-centerline positions -> ZERO kerb margin subtracted!
    // Manual physical asphalt walls keep a 0.55m kart half-width clearance inside the wall.
    const margin = isCustomStation[k] ? 0.55 : 0;
    const lo = rightEdgeCtrl[k] + margin;
    const hi = leftEdgeCtrl[k] - margin;
    if (lo <= hi) {
      cLo[k] = lo;
      cHi[k] = hi;
      c[k] = clamp(0, lo, hi); // Start from PB trajectory strictly inside proven GPS bounds
    } else {
      cLo[k] = cHi[k] = c[k] = 0.5 * (leftEdgeCtrl[k] + rightEdgeCtrl[k]);
    }
  }

  // 6. Periodic Closed-Loop Minimum-Curvature + Weight-Transfer (dKappa/ds) Optimization
  const ptX = (k: number, ovIdx: number, ovVal: number) => {
    const idx = wrap(k, M);
    const v = idx === ovIdx ? ovVal : c[idx];
    return ctrl[idx].x + ctrl[idx].nx * v;
  };
  const ptY = (k: number, ovIdx: number, ovVal: number) => {
    const idx = wrap(k, M);
    const v = idx === ovIdx ? ovVal : c[idx];
    return ctrl[idx].y + ctrl[idx].ny * v;
  };

  const kappaAt = (k: number, ovIdx: number, ovVal: number) => {
    const ax = ptX(k - 1, ovIdx, ovVal);
    const ay = ptY(k - 1, ovIdx, ovVal);
    const bx = ptX(k, ovIdx, ovVal);
    const by = ptY(k, ovIdx, ovVal);
    const cx = ptX(k + 1, ovIdx, ovVal);
    const cy = ptY(k + 1, ovIdx, ovVal);
    const kap = discreteCurvature(ax, ay, bx, by, cx, cy);
    const ds = 0.5 * (Math.hypot(bx - ax, by - ay) + Math.hypot(cx - bx, cy - by));
    return { kap, ds: Math.max(0.5, ds) };
  };

  // Weight-transfer smoothness coefficient: penalizes rapid signed curvature reversals (like S-bends T3 -> T4)
  const weightTransferWeight = 22.0;

  const localObj = (k: number, val: number): number => {
    const km2 = kappaAt(k - 2, k, val);
    const km1 = kappaAt(k - 1, k, val);
    const k0 = kappaAt(k, k, val);
    const kp1 = kappaAt(k + 1, k, val);
    const kp2 = kappaAt(k + 2, k, val);

    let energy = 0;
    for (const item of [km1, k0, kp1]) {
      const k2 = item.kap * item.kap;
      energy += (k2 + 16 * k2 * k2) * item.ds;
    }

    // Curvature-rate (dKappa/ds)^2 energy models smooth lateral weight transfer through linked corners!
    const pairs: [typeof km1, typeof km1][] = [
      [km2, km1],
      [km1, k0],
      [k0, kp1],
      [kp1, kp2],
    ];
    for (const [a, b] of pairs) {
      const ds = 0.5 * (a.ds + b.ds);
      const dkds = (b.kap - a.kap) / Math.max(1.0, ds);
      energy += weightTransferWeight * dkds * dkds * ds;
    }
    return energy;
  };

  const phi = 0.38196601125;
  for (let pass = 0; pass < 60; pass++) {
    const stepSpan = pass < 20 ? 1.0 : pass < 42 ? 0.45 : 0.16;
    for (let k = 0; k < M; k++) {
      const span = cHi[k] - cLo[k];
      if (span < 0.02) continue;
      let a = Math.max(cLo[k], c[k] - span * stepSpan);
      let b = Math.min(cHi[k], c[k] + span * stepSpan);
      let x1 = a + phi * (b - a);
      let x2 = b - phi * (b - a);
      let f1 = localObj(k, x1);
      let f2 = localObj(k, x2);
      for (let it = 0; it < 6; it++) {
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
  }

  // 7. Periodic Catmull-Rom cubic interpolation back onto the dense 0.5m full-lap grid
  const denseLeftOff = new Array<number>(n);
  const denseRightOff = new Array<number>(n);
  const denseD = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const fIdx = (i * M) / n;
    const seg = Math.floor(fIdx) % M;
    const u = fIdx - Math.floor(fIdx);

    const interpEdge = (arr: number[]) =>
      catmullRom(
        arr[wrap(seg - 1, M)],
        arr[seg],
        arr[wrap(seg + 1, M)],
        arr[wrap(seg + 2, M)],
        u,
      );

    const lOff = interpEdge(leftEdgeCtrl);
    const rOff = interpEdge(rightEdgeCtrl);
    denseLeftOff[i] = Math.max(lOff, rOff);
    denseRightOff[i] = Math.min(lOff, rOff);

    const wLocal = Math.max(2.6, denseLeftOff[i] - denseRightOff[i]);
    const kerbMargin = clamp(wLocal * 0.13, 0.85, 1.15);
    const lo = denseRightOff[i] + kerbMargin;
    const hi = denseLeftOff[i] - kerbMargin;
    const rawOff = interpEdge(c);
    denseD[i] = lo <= hi ? clamp(rawOff, lo, hi) : 0.5 * (denseLeftOff[i] + denseRightOff[i]);
  }

  // Clamp dense interpolation to proven GPS bounds BEFORE final light smoothing so boundary corners never inject kinks
  const clampedDenseD = denseD.map((off, i) => clamp(off, denseRightOff[i], denseLeftOff[i]));
  const smoothD = smoothCyclic(clampedDenseD, 2, 1).map((off, i) =>
    clamp(off, denseRightOff[i] - 0.05, denseLeftOff[i] + 0.05),
  );
  const coords = smoothD.map((off, i) => ({
    s: spine[i].s,
    x: spine[i].x + spine[i].nx * off,
    y: spine[i].y + spine[i].ny * off,
    off,
  }));

  // 8. Unified First-Principles ODE Solver (exact same physics model & solver as Workbench)
  // Non-binding safety ceiling above aerodynamic equilibrium v_term (straights taper asymptotically via a_net(v) -> 0)
  const topSpeedMs = Math.max(
    (model.terminalSpeedKmh * 1.08) / 3.6,
    (model.topSpeedKmh * 1.12) / 3.6,
    ...aligned.map((p) => p.trackSpeedKmh / 3.6),
    18,
  );
  const avgDs = totalS / Math.max(1, n);
  const curSpan = clamp(Math.round(4.0 / Math.max(0.25, avgDs)), 2, 12);
  const wtSpan = clamp(Math.round(2.5 / Math.max(0.25, avgDs)), 2, 8);

  // Local asphalt/camber grip proven across ALL valid flying laps of this session at each dense station
  // (using light 3-point smoothed lateral G so high-grip/banked corners are never artificially capped below
  // what this exact kart already physically proved there on ANY valid lap, not just PB!).
  // Build PB baseline coordinates & exact discrete chord curvature FIRST so local proven asphalt grip is
  // 100% estimator-consistent with solveProfileOnPath (eliminates chord-vs-SG5 curvature mismatch slowdowns!).
  const pbPathCoords = spine.map((sp) => ({ s: sp.s, x: sp.x, y: sp.y, off: 0 }));
  const rawPbK = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = pbPathCoords[wrap(i - curSpan, n)];
    const b = pbPathCoords[i];
    const cPt = pbPathCoords[wrap(i + curSpan, n)];
    rawPbK[i] = discreteCurvature(a.x, a.y, b.x, b.y, cPt.x, cPt.y);
  }
  const pbSignedK = smoothCyclic(rawPbK, clamp(Math.round(1.0 / Math.max(0.25, avgDs)), 1, 3), 1);

  // Measure per-station proven asphalt grip & proven speed across ALL valid flying laps of this session
  const localProvenLatG = new Array<number>(n);
  const localProvenSpeedMs = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(aligned[wrap(i - 1, n)].trackLatG);
    const b = Math.abs(aligned[i].trackLatG);
    const cVal = Math.abs(aligned[wrap(i + 1, n)].trackLatG);
    localProvenLatG[i] = 0.25 * a + 0.5 * b + 0.25 * cVal;

    const va = aligned[wrap(i - 1, n)].trackSpeedKmh / 3.6;
    const vb = aligned[i].trackSpeedKmh / 3.6;
    const vc = aligned[wrap(i + 1, n)].trackSpeedKmh / 3.6;
    localProvenSpeedMs[i] = 0.25 * va + 0.5 * vb + 0.25 * vc;
  }
  for (const lap of validLaps) {
    const pts = lap.samples;
    if (pts.length < 15) continue;
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      const sp = spine[i];
      let bestIdx = cursor;
      let bestD2 = Infinity;
      const win = i === 0 ? pts.length : 18;
      for (let step = -4; step <= win; step++) {
        const idx = wrap(cursor + step, pts.length);
        const d2 = (pts[idx].x - sp.x) ** 2 + (pts[idx].y - sp.y) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }
      cursor = bestIdx;
      if (bestD2 <= 36) {
        const iPrev = wrap(bestIdx - 1, pts.length);
        const iNext = wrap(bestIdx + 1, pts.length);
        const gSust = Math.min(
          2.8,
          0.25 * Math.abs(pts[iPrev].latG) +
            0.5 * Math.abs(pts[bestIdx].latG) +
            0.25 * Math.abs(pts[iNext].latG),
        );
        if (gSust > localProvenLatG[i]) localProvenLatG[i] = gSust;

        const vSust =
          (0.25 * pts[iPrev].speedKmh + 0.5 * pts[bestIdx].speedKmh + 0.25 * pts[iNext].speedKmh) /
          3.6;
        if (vSust > localProvenSpeedMs[i]) localProvenSpeedMs[i] = vSust;
      }
    }
  }

  // Estimator-consistent proven lateral grip: ay_proven = v_proven^2 * |k_pb_chord| / g
  // Mathematically guarantees that on any path inside the GPS envelope with radius >= PB radius,
  // pure lateral grip speed limit vLat >= v_proven (never artificially slower than your own kart!).
  for (let i = 0; i < n; i++) {
    const kPb = Math.abs(pbSignedK[i]);
    if (kPb >= 0.0035) {
      const gFromChord = Math.min(2.8, (localProvenSpeedMs[i] * localProvenSpeedMs[i] * kPb) / G_ACCEL);
      if (gFromChord > localProvenLatG[i]) localProvenLatG[i] = gFromChord;
    }
  }

  const solveProfileOnPath = (
    pathCoords: { s: number; x: number; y: number; off: number }[],
  ) => {
    const rawSignedK = new Array<number>(n);
    const segDs = new Array<number>(n);

    for (let i = 0; i < n; i++) {
      const a = pathCoords[wrap(i - curSpan, n)];
      const b = pathCoords[i];
      const cPt = pathCoords[wrap(i + curSpan, n)];
      rawSignedK[i] = discreteCurvature(a.x, a.y, b.x, b.y, cPt.x, cPt.y);
      const nextPt = pathCoords[wrap(i + 1, n)];
      segDs[i] = Math.max(0.15, Math.hypot(nextPt.x - b.x, nextPt.y - b.y));
    }

    // Tight 1.0m smoothing preserves left-right S-bend / chicane reversals (like T3->T4) without cancelling +k/-k
    const signedK = smoothCyclic(rawSignedK, clamp(Math.round(1.0 / Math.max(0.25, avgDs)), 1, 3), 1);
    const rawDKds = new Array<number>(n);
    const isReversal = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const kPrev = signedK[wrap(i - wtSpan, n)];
      const kNext = signedK[wrap(i + wtSpan, n)];
      const spanDist = Math.max(1.0, 2 * wtSpan * avgDs);
      rawDKds[i] = Math.abs(kNext - kPrev) / spanDist;
      if (kPrev * kNext < -0.00012) isReversal[i] = 1;
    }
    const dKds = smoothCyclic(rawDKds, clamp(Math.round(1.2 / Math.max(0.25, avgDs)), 1, 3), 1);

    // Speed ceiling = min(steady-state lateral grip cap, S-bend reversal weight-transfer cap)
    // Symmetric empirical consistency: whenever a trajectory is at least as smooth as PB (absK <= pbK * 1.08),
    // its local grip cap cannot contradict PB's proven speed on this exact asphalt (fair apples-to-apples!).
    const vCapMs = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const absK = Math.abs(signedK[i]);
      let vLat = topSpeedMs;
      if (absK >= 0.0035) {
        const initGrip = Math.max(model.steadyLatGripG, localProvenLatG[i]);
        let vEst = Math.min(topSpeedMs, Math.sqrt((initGrip * G_ACCEL) / absK));
        for (let it = 0; it < 2; it++) {
          const gLat = Math.max(lateralGripAtSpeed(model, vEst * 3.6), localProvenLatG[i]);
          vEst = Math.min(topSpeedMs, Math.max(4.5, Math.sqrt((gLat * G_ACCEL) / absK)));
        }
        vLat = vEst;
      }
      const vTransfer =
        isReversal[i] && dKds[i] > 0.003
          ? Math.cbrt((model.lateralJerkLimitGps * 0.85 * G_ACCEL) / dKds[i])
          : topSpeedMs;
      const baseCap = Math.min(topSpeedMs, vLat, vTransfer);
      const pbObservedV = aligned[i].trackSpeedKmh / 3.6;
      const provenFloor = absK <= Math.abs(pbSignedK[i]) * 1.08 + 0.002 ? pbObservedV : 0;
      vCapMs[i] = Math.min(topSpeedMs, Math.max(baseCap, provenFloor));
    }

    // Unified First-Principles Jerk-Constrained ODE Solver (exact same physics engine as Workbench, ZERO post-hoc smoothing!)
    const absKArr = signedK.map((k) => Math.abs(k));
    const solved = solveUnifiedKartDynamics({
      model,
      segDs,
      absK: absKArr,
      vCapMs,
      cyclic: true,
    });

    return { vFinal: solved.vMs, axG: solved.axG, times: solved.times, distSum: solved.distSum, signedK, dKds, segDs };
  };

  // Strict apples-to-apples ODE evaluation on PB path vs min-curvature optimal line inside pure GPS envelope
  const sameLineRes = solveProfileOnPath(pbPathCoords);
  const sameLineLapTimeSec = sameLineRes.times[n - 1];

  let optRes = solveProfileOnPath(coords);
  let chosenCoords = coords;
  // If full min-curvature slightly lengthened a straight, line-search blends inside the GPS envelope for strict minimum ODE lap time
  if (optRes.times[n - 1] > sameLineLapTimeSec) {
    let bestRes = sameLineRes;
    let bestCoords = pbPathCoords;
    for (const alpha of [0.7, 0.4]) {
      const blended = smoothD.map((off, i) => {
        const bOff = off * alpha;
        return {
          s: spine[i].s,
          x: spine[i].x + spine[i].nx * bOff,
          y: spine[i].y + spine[i].ny * bOff,
          off: bOff,
        };
      });
      const candRes = solveProfileOnPath(blended);
      if (candRes.times[n - 1] < bestRes.times[n - 1]) {
        bestRes = candRes;
        bestCoords = blended;
      }
    }
    optRes = bestRes;
    chosenCoords = bestCoords;
  }
  const lapTimeSec = optRes.times[n - 1];

  // Build final FullLapLinePoint array directly from ODE state (vFinal + axG)
  const points: FullLapLinePoint[] = [];
  for (let i = 0; i < n; i++) {
    const vFinal = optRes.vFinal;
    const longG = clamp(optRes.axG[i], -1.6, 0.8);
    const latG = clamp((vFinal[i] * vFinal[i] * optRes.signedK[i]) / G_ACCEL, -2.5, 2.5);
    const { brakeG: availB, latUsageRatio } = availableBrakeG(
      model,
      vFinal[i] * 3.6,
      Math.abs(latG),
    );
    const wtPct = Math.round(
      clamp(
        ((vFinal[i] * vFinal[i] * vFinal[i] * optRes.dKds[i]) /
          Math.max(1, model.lateralJerkLimitGps * G_ACCEL)) *
          100,
        0,
        100,
      ),
    );
    const scrubG = model.cornerScrubCoeff * Math.pow(latUsageRatio, 3);
    const netDriveG = longG + scrubG;
    const braking = netDriveG < -0.09;
    const throttle = braking ? 0 : 100;
    const brake = braking
      ? clamp((-netDriveG / Math.max(0.35, model.pureBrakeLimitG)) * 100, 8, 100)
      : 0;
    const state: DriverState = braking
      ? 'braking'
      : longG < -0.04 && latUsageRatio >= 0.65
        ? 'scrub'
        : 'throttle';

    points.push({
      s: chosenCoords[i].s,
      x: chosenCoords[i].x,
      y: chosenCoords[i].y,
      offsetM: chosenCoords[i].off,
      speedKmh: vFinal[i] * 3.6,
      throttle,
      brake,
      longG,
      latG,
      latGripUsagePct: Math.round(latUsageRatio * 100),
      availBrakePct: Math.round((availB / Math.max(0.35, model.pureBrakeLimitG)) * 100),
      weightTransferPct: wtPct,
      state,
      t: optRes.times[i],
    });
  }

  // Per-corner honest decomposition: pure racing-line gain vs driving-execution gain
  const cornerDecomposition: Record<string, CornerGainDecomposition> = {};
  for (const corner of corners) {
    let iStart = 0;
    let iEnd = n - 1;
    for (let i = 0; i < n; i++) {
      if (Math.abs(aligned[i].s - corner.entryS) < Math.abs(aligned[iStart].s - corner.entryS)) {
        iStart = i;
      }
      if (Math.abs(aligned[i].s - corner.exitS) < Math.abs(aligned[iEnd].s - corner.exitS)) {
        iEnd = i;
      }
    }
    if (iEnd <= iStart) continue;
    const actualTargetSec = aligned[iEnd].targetTime - aligned[iStart].targetTime;
    const sameLineGgvSec = sameLineRes.times[iEnd] - sameLineRes.times[iStart];
    const optLineGgvSec = optRes.times[iEnd] - optRes.times[iStart];
    cornerDecomposition[corner.id] = {
      lineGainSec: Math.max(0, sameLineGgvSec - optLineGgvSec),
      drivingGainSec: Math.max(0, actualTargetSec - sameLineGgvSec),
      sameLineGgvSec,
      optLineGgvSec,
    };
  }

  return {
    lapTimeSec,
    sameLineLapTimeSec,
    totalLineGainSec: Math.max(0, sameLineLapTimeSec - lapTimeSec),
    totalDistanceM: optRes.distSum,
    points,
    leftEdgeOff: denseLeftOff,
    rightEdgeOff: denseRightOff,
    boundarySource: hasAnyCustomWall ? 'custom-override' : 'gps-envelope',
    validLapCount: validLaps.length,
    cornerDecomposition,
  };
}

export function solveFullLapOptimalLine(
  session: SessionAnalytics,
  wallsByCorner: Record<string, CustomCornerWalls> = {},
  _defaultTrackWidthM = 7.0,
): FullLapOptimalLine | null {
  // If no manual wall overrides exist and session already computed the unified GPS-envelope optimal line, reuse it!
  if (Object.keys(wallsByCorner).length === 0 && session.fullLapLine) {
    return session.fullLapLine;
  }
  return solveFullLapOptimalLineCore({
    aligned: session.alignedPoints,
    validLaps: session.laps,
    corners: session.corners,
    vehicleModel: session.vehicleModel,
    wallsByCorner,
  });
}
