import { AlignedPoint, CornerSegment, ProcessedSample } from './types';

const G_ACCEL = 9.80665;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function lookupMaxAccelAtSpeed(
  envelope: { speedKmh: number; maxLongG: number }[],
  spdKmh: number,
): number {
  if (envelope.length === 0) return 0.22;
  if (spdKmh <= envelope[0].speedKmh) return envelope[0].maxLongG;
  const last = envelope[envelope.length - 1];
  if (spdKmh >= last.speedKmh) return last.maxLongG;
  for (let i = 0; i < envelope.length - 1; i++) {
    const a = envelope[i];
    const b = envelope[i + 1];
    if (spdKmh >= a.speedKmh && spdKmh <= b.speedKmh) {
      const t = (spdKmh - a.speedKmh) / (b.speedKmh - a.speedKmh);
      return a.maxLongG + t * (b.maxLongG - a.maxLongG);
    }
  }
  return 0.18;
}

/**
 * Estimate the kart's proven lateral grip limit and braking limit for the session
 * using straightaway/corner telemetry across all valid samples.
 */
export function estimateSessionLimits(samples: ProcessedSample[]): {
  sessionGripLimitG: number;
  sessionBrakeLimitG: number;
  sessionTopSpeedKmh: number;
  gripCount: number;
  brakeCount: number;
  gripSource: string;
  brakeSource: string;
} {
  const pool = samples;

  const cornerLatGs = pool
    .filter((s) => s.speedKmh >= 22 && Math.abs(s.latG) >= 0.3)
    .map((s) => Math.abs(s.latG))
    .sort((a, b) => a - b);

  const brakeGs = pool
    .filter((s) => s.speedKmh >= 22 && s.longG <= -0.22)
    .map((s) => -s.longG)
    .sort((a, b) => a - b);

  const speeds = pool.map((s) => s.speedKmh).sort((a, b) => a - b);

  // These quantiles are session estimates, not a measurement of tyre capacity.
  const rawGrip = cornerLatGs.length >= 10 ? percentile(cornerLatGs, 0.96) : 1.05;
  const rawBrake = brakeGs.length >= 6 ? percentile(brakeGs, 0.95) : 0.72;
  const topSpeed = speeds.length >= 10 ? percentile(speeds, 0.995) : 80;

  return {
    gripCount: cornerLatGs.length,
    brakeCount: brakeGs.length,
    gripSource:
      cornerLatGs.length < 10 ? '默认值' : rawGrip < 0.65 || rawGrip > 1.75 ? 'P96 限幅' : 'P96',
    brakeSource:
      brakeGs.length < 6 ? '默认值' : rawBrake < 0.45 || rawBrake > 1.45 ? 'P95 限幅' : 'P95',
    sessionGripLimitG: Math.max(0.65, Math.min(1.75, rawGrip)),
    sessionBrakeLimitG: Math.max(0.45, Math.min(1.45, rawBrake)),
    sessionTopSpeedKmh: Math.max(45, topSpeed),
  };
}

/**
 * Run a 2-pass cyclic Forward-Backward Quasi-Steady-State Physics Solver
 * along the track distance grid using:
 * - Track GPS curvature kappa(s)
 * - Session proven lateral grip ceiling (sessionGripLimitG)
 * - Session straight-line 4-stroke acceleration envelope(v)
 * - Session proven braking limit (sessionBrakeLimitG)
 */
export function solvePhysicsLimitLap(params: {
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  accelEnvelope: { speedKmh: number; maxLongG: number }[];
  sessionGripLimitG: number;
  sessionBrakeLimitG: number;
  sessionTopSpeedKmh: number;
}): {
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  physicsLimitLapTime: number;
} {
  const {
    alignedPoints,
    corners,
    accelEnvelope,
    sessionGripLimitG,
    sessionBrakeLimitG,
    sessionTopSpeedKmh,
  } = params;

  const n = alignedPoints.length;
  if (n < 10) {
    return { alignedPoints, corners, physicsLimitLapTime: 0 };
  }

  // Smooth curvature lightly (window +-3m -> +-6 grid steps at 0.5m) so 10Hz GPS jitter doesn't over-cap ideal speed
  const smoothedAbsK = new Array<number>(n);
  const win = 5;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    for (let k = -win; k <= win; k++) {
      const idx = (i + k + n) % n;
      sum += Math.abs(alignedPoints[idx].trackCurvature);
      cnt++;
    }
    smoothedAbsK[i] = sum / cnt;
  }

  // Lateral grip speed ceiling at every point along the circuit
  // Allow slight extra ceiling if driver already exceeded sessionGripLimitG cleanly in a banked/high-grip corner
  const vCapMs = new Array<number>(n);
  const vTopMs = Math.max(
    sessionTopSpeedKmh / 3.6,
    ...alignedPoints.map((p) => p.trackSpeedKmh / 3.6),
  );

  for (let i = 0; i < n; i++) {
    const k = smoothedAbsK[i];
    if (k < 0.004) {
      vCapMs[i] = vTopMs;
    } else {
      const effectiveGripG = Math.max(sessionGripLimitG, Math.abs(alignedPoints[i].trackLatG));
      const latCap = Math.sqrt((effectiveGripG * G_ACCEL) / k);
      vCapMs[i] = Math.min(vTopMs, Math.max(5.5, latCap));
    }
  }

  // Cyclic 2-pass Forward-Backward solver
  const vIdeal = vCapMs.slice();
  for (let pass = 0; pass < 2; pass++) {
    // Forward pass: 4-stroke straight/exit acceleration limit
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const ds = next === 0 ? 0 : alignedPoints[next].pbDistance - alignedPoints[i].pbDistance;
      const curV = vIdeal[i];
      const curKmh = curV * 3.6;
      // Combined-grip friction circle discount when turning hard
      const latUsed = Math.min(sessionGripLimitG, (curV * curV * smoothedAbsK[i]) / G_ACCEL);
      const gripFraction = Math.min(0.95, latUsed / sessionGripLimitG);
      const tractionScale = Math.sqrt(Math.max(0.15, 1 - gripFraction * gripFraction * 0.65));
      const maxAccelG = lookupMaxAccelAtSpeed(accelEnvelope, curKmh) * tractionScale;
      const vNextMax = Math.sqrt(Math.max(1, curV * curV + 2 * maxAccelG * G_ACCEL * ds));
      if (vIdeal[next] > vNextMax) {
        vIdeal[next] = vNextMax;
      }
    }

    // Backward pass: braking deceleration limit
    for (let i = n - 1; i >= 0; i--) {
      const next = (i + 1) % n;
      const ds = next === 0 ? 0 : alignedPoints[next].pbDistance - alignedPoints[i].pbDistance;
      const nextV = vIdeal[next];
      const latUsed = Math.min(sessionGripLimitG, (nextV * nextV * smoothedAbsK[i]) / G_ACCEL);
      const gripFraction = Math.min(0.92, latUsed / sessionGripLimitG);
      const brakeScale = Math.sqrt(Math.max(0.25, 1 - gripFraction * gripFraction * 0.55));
      const maxBrakeG = sessionBrakeLimitG * brakeScale;
      const vPrevMax = Math.sqrt(Math.max(1, nextV * nextV + 2 * maxBrakeG * G_ACCEL * ds));
      if (vIdeal[i] > vPrevMax) {
        vIdeal[i] = vPrevMax;
      }
    }
  }

  // Integrate ideal cumulative time along the grid
  const idealTimes = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const ds = alignedPoints[i].pbDistance - alignedPoints[i - 1].pbDistance;
    const vAvg = Math.max(2, (vIdeal[i - 1] + vIdeal[i]) * 0.5);
    idealTimes[i] = idealTimes[i - 1] + ds / vAvg;
  }

  const updatedPoints: AlignedPoint[] = alignedPoints.map((p, i) => ({
    ...p,
    idealSpeedKmh: vIdeal[i] * 3.6,
    idealTime: idealTimes[i],
  }));

  // Compute per-corner physics potential & diagnostics
  const updatedCorners: CornerSegment[] = corners.map((c) => {
    const slice = updatedPoints.filter((p) => p.s >= c.entryS && p.s <= c.exitS);
    if (slice.length < 3) return c;

    const targetTimeInCorner = slice[slice.length - 1].targetTime - slice[0].targetTime;
    const idealTimeInCorner = slice[slice.length - 1].idealTime - slice[0].idealTime;

    // Also compute isolated corner limit if entry speed matched target's actual entry speed
    // so downstream potential isn't inflated by earlier corners!
    let isoTime = 0;
    const vIso = new Array<number>(slice.length);
    for (let i = 0; i < slice.length; i++) {
      vIso[i] = slice[i].idealSpeedKmh / 3.6;
    }
    // Clamp entry to actual entry speed for fair isolated corner potential
    vIso[0] = Math.min(vIso[0], Math.max(4, slice[0].targetSpeedKmh / 3.6));
    for (let i = 0; i < slice.length - 1; i++) {
      const ds = slice[i + 1].pbDistance - slice[i].pbDistance;
      const maxAccelG = lookupMaxAccelAtSpeed(accelEnvelope, vIso[i] * 3.6);
      const vMaxFwd = Math.sqrt(Math.max(1, vIso[i] * vIso[i] + 2 * maxAccelG * G_ACCEL * ds));
      if (vIso[i + 1] > vMaxFwd) vIso[i + 1] = vMaxFwd;
    }
    for (let i = 1; i < slice.length; i++) {
      const ds = slice[i].pbDistance - slice[i - 1].pbDistance;
      const vAvg = Math.max(2, (vIso[i - 1] + vIso[i]) * 0.5);
      isoTime += ds / vAvg;
    }

    const rawPotential = Math.max(0, targetTimeInCorner - Math.max(idealTimeInCorner, isoTime));
    const physicsPotentialSec = Math.min(1.5, rawPotential);

    const idealMinSpeedKmh = Math.min(...slice.map((p) => p.idealSpeedKmh));
    const idealExitSpeedKmh = slice[slice.length - 1].idealSpeedKmh;

    const gripUtilizationPct = Math.min(
      105,
      Math.round((c.targetMaxLatG / Math.max(0.4, sessionGripLimitG)) * 100),
    );

    const peakCornerBrakeG = Math.max(
      0,
      ...slice.filter((p) => p.s <= c.apexS).map((p) => -p.targetLongG),
    );
    const brakeUtilizationPct = Math.min(
      105,
      Math.round((peakCornerBrakeG / Math.max(0.4, sessionBrakeLimitG)) * 100),
    );

    // Curvature asymmetry before vs after geometric midpoint of corner (detects early-apex pinch)
    const preSlice = slice.filter((p) => p.s < c.apexS);
    const postSlice = slice.filter((p) => p.s >= c.apexS);
    const maxPreK =
      preSlice.length > 0 ? Math.max(...preSlice.map((p) => Math.abs(p.trackCurvature))) : 0.01;
    const maxPostK =
      postSlice.length > 0 ? Math.max(...postSlice.map((p) => Math.abs(p.trackCurvature))) : 0.01;
    const lineAsymmetryRatio = maxPostK / Math.max(0.005, maxPreK);

    const speedRoomKmh = Math.max(0, idealMinSpeedKmh - c.targetMinSpeedKmh);
    let paceRating: CornerSegment['paceRating'] = 'good';
    if (physicsPotentialSec >= 0.15 || (physicsPotentialSec >= 0.08 && gripUtilizationPct < 75)) {
      paceRating = 'slow_corner';
    } else if (physicsPotentialSec >= 0.07) {
      paceRating = 'moderate_loss';
    } else if (physicsPotentialSec < 0.05 && (gripUtilizationPct >= 88 || speedRoomKmh < 1.5)) {
      paceRating = 'at_limit';
    }

    return {
      ...c,
      idealMinSpeedKmh,
      idealExitSpeedKmh,
      physicsPotentialSec,
      gripUtilizationPct,
      brakeUtilizationPct,
      lineAsymmetryRatio,
      paceRating,
    };
  });

  return {
    alignedPoints: updatedPoints,
    corners: updatedCorners,
    physicsLimitLapTime: idealTimes[n - 1],
  };
}
