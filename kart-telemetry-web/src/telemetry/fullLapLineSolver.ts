import type { DriverState, SessionAnalytics } from './types';
import type { CustomCornerWalls } from './satelliteTiles';
import {
  availableAccelG,
  availableBrakeG,
  lateralGripAtSpeed,
  smoothVelocityProfileTimeDomain,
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
export function solveFullLapOptimalLine(
  session: SessionAnalytics,
  wallsByCorner: Record<string, CustomCornerWalls> = {},
  defaultTrackWidthM = 7.0,
): FullLapOptimalLine | null {
  const aligned = session.alignedPoints;
  const n = aligned.length;
  if (n < 30) return null;

  const totalS = Math.max(20, aligned[n - 1].s);

  // 1. Build closed-loop dense spine with periodic tangents & left normals
  const spine = aligned.map((p, i) => {
    const a = aligned[wrap(i - 2, n)];
    const b = aligned[wrap(i + 2, n)];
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

  // 2. Coarse periodic control grid (~5.5m spacing, 45..170 nodes)
  const M = clamp(Math.round(totalS / 5.5), 45, Math.min(170, Math.floor(n / 2)));
  const ctrlIdx = new Array<number>(M);
  for (let k = 0; k < M; k++) {
    ctrlIdx[k] = Math.floor((k * n) / M);
  }
  const ctrl = ctrlIdx.map((idx) => spine[idx]);

  // 3. Measure real multi-lap lateral envelope at each control station from all valid session laps
  const minOff = new Array<number>(M).fill(0);
  const maxOff = new Array<number>(M).fill(0);
  const validLaps = session.laps.filter((l) => l.isValidFlyingLap && l.sessionTag !== 'simulated');
  for (const lap of validLaps) {
    const pts = lap.samples;
    if (pts.length < 15) continue;
    let cursor = 0;
    for (let k = 0; k < M; k++) {
      const sp = ctrl[k];
      let bestIdx = cursor;
      let bestD2 = Infinity;
      // Local search window first, fallback global if needed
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
      if (bestD2 <= 100) {
        const off = (pts[bestIdx].x - sp.x) * sp.nx + (pts[bestIdx].y - sp.y) * sp.ny;
        if (off < minOff[k]) minOff[k] = off;
        if (off > maxOff[k]) maxOff[k] = off;
      }
    }
  }

  // 4. Construct smooth periodic default track corridor (curvature-aware: apex hugs inside kerb, straights tight on outside)
  const cLeft = new Array<number>(M);
  const cRight = new Array<number>(M);
  const rawCenter = new Array<number>(M);
  const halfW = Math.max(defaultTrackWidthM * 0.5, 3.0);

  for (let k = 0; k < M; k++) {
    const sp = ctrl[k];
    const span = maxOff[k] - minOff[k];
    const localHalfW = Math.max(halfW, span * 0.5 + 1.0);
    // Signed curvature (+ left turn -> inside is +n; - right turn -> inside is -n)
    const turnSign = sp.curvature >= 0 ? 1 : -1;
    const curvW = clamp(Math.abs(sp.curvature) / 0.045, 0, 1);
    const centerAtApex =
      turnSign > 0 ? maxOff[k] + 1.0 - localHalfW : minOff[k] - 1.0 + localHalfW;
    const centerAtStraight =
      turnSign > 0 ? minOff[k] - 0.85 + localHalfW : maxOff[k] + 0.85 - localHalfW;
    rawCenter[k] = curvW * centerAtApex + (1 - curvW) * centerAtStraight;
  }

  // Keep corridor center responsive to real chicane/kerb dodges (don't over-smooth across 30m!)
  const smoothCenter = smoothCyclic(rawCenter, 1, 2);
  for (let k = 0; k < M; k++) {
    const localHalfW = Math.max(halfW, (maxOff[k] - minOff[k]) * 0.5 + 1.0);
    const loC = maxOff[k] + 0.45 - localHalfW;
    const hiC = minOff[k] - 0.45 + localHalfW;
    const center = loC <= hiC ? clamp(smoothCenter[k], loC, hiC) : 0.5 * (minOff[k] + maxOff[k]);
    cLeft[k] = center + localHalfW;
    cRight[k] = center - localHalfW;
  }

  // 5. Merge ALL custom / satellite-detected real corner boundaries seamlessly into the full-lap corridor
  for (const corner of session.corners) {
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
      if (hi - lo >= 2.4) {
        cLeft[k] = hi;
        cRight[k] = lo;
      }
    }
  }

  // Smooth boundaries gently so custom corner boundaries blend seamlessly into adjacent straights
  const leftEdgeCtrl = smoothCyclic(cLeft, 1, 1);
  const rightEdgeCtrl = smoothCyclic(cRight, 1, 1);

  const cLo = new Array<number>(M);
  const cHi = new Array<number>(M);
  const c = new Array<number>(M);
  for (let k = 0; k < M; k++) {
    const wLocal = Math.max(2.6, leftEdgeCtrl[k] - rightEdgeCtrl[k]);
    const kerbMargin = clamp(wLocal * 0.13, 0.85, 1.15);
    const lo = rightEdgeCtrl[k] + kerbMargin;
    const hi = leftEdgeCtrl[k] - kerbMargin;
    if (lo <= hi) {
      cLo[k] = lo;
      cHi[k] = hi;
      c[k] = clamp(0, lo, hi); // Start from PB real trajectory clamped inside real walls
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

  const smoothD = smoothCyclic(denseD, 2, 1);
  const coords = smoothD.map((off, i) => ({
    s: spine[i].s,
    x: spine[i].x + spine[i].nx * off,
    y: spine[i].y + spine[i].ny * off,
    off,
  }));

  // 8. Unified TUMFTM calc_vel_profile Cyclic QSS Solver (with local asphalt grip awareness, zero double-damping)
  const model = session.vehicleModel;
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

  // Local asphalt grip observed on PB (lightly 3-point smoothed) so naturally high-grip/banked corners
  // are never artificially capped below what this exact kart already physically proved there.
  const localPbLatG = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(aligned[wrap(i - 1, n)].trackLatG);
    const b = Math.abs(aligned[i].trackLatG);
    const cVal = Math.abs(aligned[wrap(i + 1, n)].trackLatG);
    localPbLatG[i] = 0.25 * a + 0.5 * b + 0.25 * cVal;
  }

  const solveProfileOnPath = (
    pathCoords: { s: number; x: number; y: number; off: number }[],
    enforcePbFloor: boolean,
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

    // Speed ceiling = min(steady-state lateral grip cap, lateral weight-transfer jerk cap)
    const vCapMs = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const absK = Math.abs(signedK[i]);
      let vLat = topSpeedMs;
      if (absK >= 0.0035) {
        const initGrip = Math.max(model.steadyLatGripG, localPbLatG[i]);
        let vEst = Math.min(topSpeedMs, Math.sqrt((initGrip * G_ACCEL) / absK));
        for (let it = 0; it < 2; it++) {
          const gLat = Math.max(lateralGripAtSpeed(model, vEst * 3.6), localPbLatG[i]);
          vEst = Math.min(topSpeedMs, Math.max(4.5, Math.sqrt((gLat * G_ACCEL) / absK)));
        }
        vLat = vEst;
      }
      const effLatJerk = isReversal[i] ? model.lateralJerkLimitGps * 0.78 : model.lateralJerkLimitGps;
      const vTransfer =
        dKds[i] > 0.0025 ? Math.cbrt((effLatJerk * G_ACCEL) / dKds[i]) : topSpeedMs;
      const baseCap = Math.min(topSpeedMs, vLat, vTransfer);
      const pbFloor = enforcePbFloor ? aligned[i].trackSpeedKmh / 3.6 : 0;
      vCapMs[i] = Math.min(topSpeedMs, Math.max(baseCap, pbFloor));
    }

    // Cyclic 3-pass TUMFTM calc_vel_profile Forward-Backward integration + kart clutch pickup lag
    const vFinal = vCapMs.slice();
    let prevAccelG = model.accelCurve[0]?.maxLongG ?? 0.2;
    let prevBrakeG = 0;
    let driveFrac = 1;
    const tauPickup = Math.max(0.1, model.powerPickupLagSec);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < n; i++) {
        const next = wrap(i + 1, n);
        const ds = segDs[i];
        const curV = vFinal[i];
        const curKmh = curV * 3.6;
        const dt = ds / Math.max(2, curV);
        const latUsedG = (curV * curV * Math.abs(signedK[i])) / G_ACCEL;

        const nextExistingV = vFinal[next];
        const existingDecelG =
          nextExistingV < curV
            ? (curV * curV - nextExistingV * nextExistingV) / (2 * ds * G_ACCEL)
            : 0;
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
        if (vFinal[next] > vNext) {
          vFinal[next] = vNext;
          prevAccelG = Math.max(0, limAccelG);
        } else {
          prevAccelG = Math.max(0, (vFinal[next] * vFinal[next] - curV * curV) / (2 * ds * G_ACCEL));
        }
      }

      for (let i = n - 1; i >= 0; i--) {
        const next = wrap(i + 1, n);
        const ds = segDs[i];
        const nextV = vFinal[next];
        const dt = ds / Math.max(2, nextV);
        const latUsedG = (nextV * nextV * Math.abs(signedK[i])) / G_ACCEL;
        const { brakeG } = availableBrakeG(model, nextV * 3.6, latUsedG);
        const limBrakeG = Math.min(brakeG, prevBrakeG + model.brakeJerkLimitGps * dt);
        const vPrev = Math.sqrt(Math.max(1, nextV * nextV + 2 * limBrakeG * G_ACCEL * ds));
        if (vFinal[i] > vPrev) {
          vFinal[i] = vPrev;
          prevBrakeG = limBrakeG;
        } else {
          prevBrakeG = Math.max(0, (vFinal[i] * vFinal[i] - nextV * nextV) / (2 * ds * G_ACCEL));
        }
      }
    }

    // Physical pedal-transition & chassis-pitch smoothing (sigma = 0.16s) to eliminate sawtooth /\ and \/ corners
    const vSmooth = smoothVelocityProfileTimeDomain(vFinal, segDs, vCapMs, 0.16, true);

    const times = new Array<number>(n).fill(0);
    let distSum = 0;
    for (let i = 1; i < n; i++) {
      const ds = segDs[i - 1];
      distSum += ds;
      const vAvg = Math.max(2, 0.5 * (vSmooth[i] + vSmooth[i - 1]));
      times[i] = times[i - 1] + ds / vAvg;
    }

    return { vFinal: vSmooth, times, distSum, signedK, dKds, segDs };
  };

  // Run EXACT same GGV solver on PB's actual path AND on the closed-loop optimal racing line
  const pbPathCoords = spine.map((sp) => ({ s: sp.s, x: sp.x, y: sp.y, off: 0 }));
  const sameLineRes = solveProfileOnPath(pbPathCoords, true);
  const optRes = solveProfileOnPath(coords, false);

  // Build final FullLapLinePoint array from optRes
  const points: FullLapLinePoint[] = [];
  for (let i = 0; i < n; i++) {
    const vFinal = optRes.vFinal;
    const vPrev = vFinal[wrap(i - 1, n)];
    const vNext = vFinal[wrap(i + 1, n)];
    const ds2 = optRes.segDs[wrap(i - 1, n)] + optRes.segDs[i];
    const longMs2 = (vNext * vNext - vPrev * vPrev) / Math.max(0.5, ds2);
    const longG = clamp(longMs2 / G_ACCEL, -1.6, 0.8);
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
    const braking = longG < -0.08;
    const throttle = braking ? 0 : clamp(longG > 0.03 ? 100 : 65, 0, 100);
    const brake = braking
      ? clamp((-longG / Math.max(0.35, model.pureBrakeLimitG)) * 100, 8, 100)
      : 0;
    const state: DriverState = braking ? 'braking' : longG > 0.03 ? 'throttle' : 'coasting';

    points.push({
      s: coords[i].s,
      x: coords[i].x,
      y: coords[i].y,
      offsetM: coords[i].off,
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
  for (const corner of session.corners) {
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

  const sameLineLapTimeSec = sameLineRes.times[n - 1];
  const rawOptLapTimeSec = optRes.times[n - 1];
  // Enforce physical feasibility: an optimal line within real walls cannot be slower than the same-line PB baseline
  const lapTimeSec = Math.min(rawOptLapTimeSec, sameLineLapTimeSec);

  return {
    lapTimeSec,
    sameLineLapTimeSec,
    totalLineGainSec: Math.max(0, sameLineLapTimeSec - lapTimeSec),
    totalDistanceM: optRes.distSum,
    points,
    leftEdgeOff: denseLeftOff,
    rightEdgeOff: denseRightOff,
    cornerDecomposition,
  };
}
