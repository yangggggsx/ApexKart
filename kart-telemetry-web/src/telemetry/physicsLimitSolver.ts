import { AlignedPoint, CornerSegment, ProcessedSample } from './types';
import {
  availableAccelG,
  availableBrakeG,
  engineAccelAtSpeedG,
  identifyVehicleDynamics,
  lateralGripAtSpeed,
  smoothVelocityProfileTimeDomain,
  type VehicleDynamicsModel,
} from './vehicleDynamics';

const G_ACCEL = 9.80665;

/**
 * Estimate the kart's sustained steady-state lateral grip limit and braking limit for the session
 * using the rigorous Vehicle Dynamics identification engine (0.4s sustained cornering / 0.35s braking).
 */
export function estimateSessionLimits(samples: ProcessedSample[]): {
  sessionGripLimitG: number;
  sessionBrakeLimitG: number;
  sessionTopSpeedKmh: number;
  gripCount: number;
  brakeCount: number;
  gripSource: string;
  brakeSource: string;
  vehicleModel: VehicleDynamicsModel;
} {
  const model = identifyVehicleDynamics(samples);
  return {
    gripCount: model.sampleCounts.steadyCornerSamples,
    brakeCount: model.sampleCounts.steadyBrakeSamples,
    gripSource: model.gripSource,
    brakeSource: model.brakeSource,
    sessionGripLimitG: model.steadyLatGripG,
    sessionBrakeLimitG: model.pureBrakeLimitG,
    sessionTopSpeedKmh: model.topSpeedKmh,
    vehicleModel: model,
  };
}

/**
 * Run a rigorous 2-pass cyclic Forward-Backward Quasi-Steady-State (QSS) Physics Solver
 * coupled with:
 * - Un-flattened true GPS curvature kappa(s) (minimal +-1m Savitzky-style smoothing only to reject 1-sample noise)
 * - Speed-dependent sustained lateral grip ceiling ay_max(v)
 * - 2D G-G Friction Ellipse (Kamm's Circle) for coupled trail-braking and exit traction allocation
 * - Monotonic physical engine power-drag acceleration curve a_engine(v)
 * - Physical longitudinal load-transfer jerk limits (brake release & throttle pickup ramps)
 */
export function solvePhysicsLimitLap(params: {
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  accelEnvelope: { speedKmh: number; maxLongG: number }[];
  sessionGripLimitG: number;
  sessionBrakeLimitG: number;
  sessionTopSpeedKmh: number;
  vehicleModel?: VehicleDynamicsModel;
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

  // Use provided full VehicleDynamicsModel or synthesize a consistent one from legacy parameters
  const model: VehicleDynamicsModel = params.vehicleModel ?? {
    lowSpeedLatGripG: sessionGripLimitG * 0.94,
    highSpeedLatGripG: sessionGripLimitG,
    steadyLatGripG: sessionGripLimitG,
    leftLatGripG: sessionGripLimitG,
    rightLatGripG: sessionGripLimitG,
    pureBrakeLimitG: sessionBrakeLimitG,
    brakeEllipseExp: 1.75,
    tractionEllipseExp: 1.85,
    brakeJerkLimitGps: 3.8,
    accelJerkLimitGps: 2.8,
    lateralJerkLimitGps: 5.5,
    effectivePowerWPerKg: 42,
    powerKneeSpeedMs: 10,
    rollingDragMs2: 0.2,
    aeroDragCoeff: 0.0024,
    topSpeedKmh: sessionTopSpeedKmh,
    terminalSpeedKmh: sessionTopSpeedKmh * 1.06,
    powerPickupLagSec: 0.34,
    cornerScrubCoeff: 0.075,
    accelCurve: accelEnvelope.map((b) => ({ ...b, count: 10 })),
    sampleCounts: { steadyCornerSamples: 20, steadyBrakeSamples: 10, steadyAccelSamples: 20 },
    gripSource: '0.4s 稳态 P93',
    brakeSource: '0.35s 稳态 P93',
  };

  // Smooth PB reference curvature with a tight 1.0m Gaussian so 10Hz GPS jitter is removed
  // WITHOUT cancelling opposing +k/-k curvatures in tight left-right S-bends / chicanes (like T3->T4).
  const avgDsGrid = Math.max(
    0.2,
    (alignedPoints[n - 1].pbDistance - alignedPoints[0].pbDistance) / Math.max(1, n - 1),
  );
  const kSigmaIdx = Math.max(1, 1.0 / avgDsGrid);
  const kRad = Math.min(Math.floor(n / 8), Math.max(1, Math.ceil(kSigmaIdx * 2.2)));
  const signedK = new Array<number>(n);
  const absK = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let wSum = 0;
    let kSum = 0;
    for (let o = -kRad; o <= kRad; o++) {
      const w = Math.exp(-0.5 * (o / kSigmaIdx) ** 2);
      wSum += w;
      kSum += w * alignedPoints[(i + o + n) % n].trackCurvature;
    }
    signedK[i] = kSum / wSum;
    absK[i] = Math.abs(signedK[i]);
  }
  // Smooth lateral weight-transfer curvature derivative |dk/ds| over +-2.5m physical span,
  // and detect true S-bend direction reversals (signedK flips sign -> kart must un-jack & re-jack rear axle).
  const rawDKds = new Array<number>(n).fill(0);
  const isReversal = new Uint8Array(n);
  const stepSpan = Math.max(2, Math.round(2.5 / avgDsGrid));
  for (let i = 0; i < n; i++) {
    const a = (i - stepSpan + n) % n;
    const b = (i + stepSpan) % n;
    const dsSpan = Math.max(1.5, Math.abs(alignedPoints[b].pbDistance - alignedPoints[a].pbDistance));
    if (dsSpan < 18) {
      rawDKds[i] = Math.abs(signedK[b] - signedK[a]) / dsSpan;
      if (signedK[a] * signedK[b] < -0.00012) {
        isReversal[i] = 1;
      }
    }
  }
  const dKds = new Array<number>(n).fill(0);
  const dkRad = Math.max(1, Math.round(1.2 / avgDsGrid));
  for (let i = 0; i < n; i++) {
    let wSum = 0;
    let vSum = 0;
    for (let o = -dkRad; o <= dkRad; o++) {
      const w = Math.exp(-0.5 * (o / Math.max(1, dkRad * 0.6)) ** 2);
      wSum += w;
      vSum += w * rawDKds[(i + o + n) % n];
    }
    dKds[i] = vSum / wSum;
  }

  // Non-binding numerical safety ceiling well above aerodynamic equilibrium v_term.
  // Straight-line top speed is governed purely by smooth asymptotic power-drag physics a_net(v) -> 0,
  // NEVER by an artificial flat brick-wall clamp at observed PB max speed.
  const vCeilingMs = Math.max(
    (model.terminalSpeedKmh * 1.08) / 3.6,
    (model.topSpeedKmh * 1.12) / 3.6,
    ...alignedPoints.map((p) => p.trackSpeedKmh / 3.6),
  );

  // Speed-dependent lateral grip ceiling + lateral weight-transfer (yaw/roll transition) speed cap
  const vCapMs = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const k = absK[i];
    let vLat = vCeilingMs;
    if (k >= 0.0035) {
      let vEst = Math.min(vCeilingMs, Math.sqrt((model.steadyLatGripG * G_ACCEL) / k));
      for (let it = 0; it < 2; it++) {
        const gLat = lateralGripAtSpeed(model, vEst * 3.6);
        vEst = Math.min(vCeilingMs, Math.max(4.5, Math.sqrt((gLat * G_ACCEL) / k)));
      }
      vLat = vEst;
    }
    // Lateral weight-transfer cap: |d(ay)/dt| ≈ v^3 * |dk/ds| <= effLatJerk * g
    // In a true S-bend/chicane direction reversal (+k <-> -k), rigid-chassis un-jacking & re-jacking
    // limits sustained lateral load transfer to ~72% of single-direction turn-in rate.
    const effLatJerk = isReversal[i] ? model.lateralJerkLimitGps * 0.78 : model.lateralJerkLimitGps;
    const vTransfer =
      dKds[i] > 0.002 ? Math.cbrt((effLatJerk * G_ACCEL) / dKds[i]) : vCeilingMs;
    const pbObservedV = alignedPoints[i].trackSpeedKmh / 3.6;
    vCapMs[i] = Math.min(vCeilingMs, Math.max(Math.min(vLat, vTransfer), pbObservedV));
  }

  const avgStepDs = Math.max(
    0.2,
    (alignedPoints[n - 1].pbDistance - alignedPoints[0].pbDistance) / Math.max(1, n - 1),
  );

  // Cyclic 3-pass Forward-Backward solver with Friction Ellipse + Power-Drag + Centrifugal-Clutch Pickup Lag
  // Pass 0 carves braking zones; Pass 1-2 apply post-braking engine/clutch spool dynamics (creating realistic U-valleys).
  const vIdeal = vCapMs.slice();
  let prevAccelG = Math.max(0, model.accelCurve[0]?.maxLongG ?? 0.2);
  let prevBrakeG = 0;
  let driveFrac = 1;
  const tauPickup = Math.max(0.1, model.powerPickupLagSec);
  for (let pass = 0; pass < 3; pass++) {
    // Forward pass: smooth power-drag acceleration + clutch/flywheel spool lag + solid-axle corner scrub
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const ds =
        next === 0
          ? avgStepDs
          : Math.max(0, alignedPoints[next].pbDistance - alignedPoints[i].pbDistance);
      if (ds <= 0) continue;
      const curV = vIdeal[i];
      const curKmh = curV * 3.6;
      const dt = ds / Math.max(2, curV);
      const latUsedG = (curV * curV * absK[i]) / G_ACCEL;

      // Track engine/clutch spool state across braking -> apex -> exit transitions:
      // Centrifugal clutch only disengages at low speed/RPM (hairpins); at higher speeds it remains mechanically locked.
      const nextExistingV = vIdeal[next];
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
      // Enforce physical throttle-pickup slew rate on positive acceleration; allow natural drag bleed if accelG < 0
      const limitedAccelG =
        accelG >= 0 ? Math.min(accelG, prevAccelG + model.accelJerkLimitGps * dt) : accelG;
      const vNextMax = Math.sqrt(Math.max(1, curV * curV + 2 * limitedAccelG * G_ACCEL * ds));
      if (vIdeal[next] > vNextMax) {
        vIdeal[next] = vNextMax;
        prevAccelG = Math.max(0, limitedAccelG);
      } else {
        const actualAccelG = Math.max(0, (vIdeal[next] * vIdeal[next] - curV * curV) / (2 * ds * G_ACCEL));
        prevAccelG = actualAccelG;
      }
    }

    // Backward pass: coupled trail-braking allocation strictly on the Friction Ellipse + brake-release jerk limit
    for (let i = n - 1; i >= 0; i--) {
      const next = (i + 1) % n;
      const ds =
        next === 0
          ? avgStepDs
          : Math.max(0, alignedPoints[next].pbDistance - alignedPoints[i].pbDistance);
      if (ds <= 0) continue;
      const nextV = vIdeal[next];
      const nextKmh = nextV * 3.6;
      const dt = ds / Math.max(2, nextV);
      const latUsedG = (nextV * nextV * absK[i]) / G_ACCEL;
      const { brakeG } = availableBrakeG(model, nextKmh, latUsedG);
      // Physical brake build/release jerk limit (prevents instant 0->100% step braking)
      const limitedBrakeG = Math.min(brakeG, prevBrakeG + model.brakeJerkLimitGps * dt);
      const vPrevMax = Math.sqrt(Math.max(1, nextV * nextV + 2 * limitedBrakeG * G_ACCEL * ds));
      if (vIdeal[i] > vPrevMax) {
        vIdeal[i] = vPrevMax;
        prevBrakeG = limitedBrakeG;
      } else {
        const actualBrakeG = Math.max(0, (vIdeal[i] * vIdeal[i] - nextV * nextV) / (2 * ds * G_ACCEL));
        prevBrakeG = actualBrakeG;
      }
    }
  }

  // Apply physical pedal-transition & chassis-pitch time-domain smoothing (sigma = 0.24s)
  // so braking initiation /\ and apex rotation \/ form realistic smooth arcs instead of C0 sawtooth corners.
  const segDsArr = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    segDsArr[i] =
      i + 1 < n ? Math.max(0.05, alignedPoints[i + 1].pbDistance - alignedPoints[i].pbDistance) : avgStepDs;
  }
  const vSmooth = smoothVelocityProfileTimeDomain(vIdeal, segDsArr, vCapMs, 0.16, true);

  // Integrate ideal cumulative time along the grid
  const idealTimes = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const ds = alignedPoints[i].pbDistance - alignedPoints[i - 1].pbDistance;
    const vAvg = Math.max(2, (vSmooth[i - 1] + vSmooth[i]) * 0.5);
    idealTimes[i] = idealTimes[i - 1] + ds / vAvg;
  }

  const updatedPoints: AlignedPoint[] = alignedPoints.map((p, i) => ({
    ...p,
    idealSpeedKmh: vSmooth[i] * 3.6,
    idealTime: idealTimes[i],
  }));

  // Compute per-corner physics potential & diagnostics
  const updatedCorners: CornerSegment[] = corners.map((c) => {
    const slice = updatedPoints.filter((p) => p.s >= c.entryS && p.s <= c.exitS);
    if (slice.length < 3) return c;

    const targetTimeInCorner = slice[slice.length - 1].targetTime - slice[0].targetTime;
    const idealTimeInCorner = slice[slice.length - 1].idealTime - slice[0].idealTime;

    // Isolated corner limit starting from target's actual entry speed
    let isoTime = 0;
    const vIso = slice.map((p) => p.idealSpeedKmh / 3.6);
    vIso[0] = Math.min(vIso[0], Math.max(4, slice[0].targetSpeedKmh / 3.6));
    for (let i = 0; i < slice.length - 1; i++) {
      const ds = slice[i + 1].pbDistance - slice[i].pbDistance;
      const maxAccelG = engineAccelAtSpeedG(model, vIso[i] * 3.6);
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

    const localLatCeiling = lateralGripAtSpeed(model, c.targetMinSpeedKmh);
    const gripUtilizationPct = Math.min(
      105,
      Math.round((c.targetMaxLatG / Math.max(0.4, localLatCeiling)) * 100),
    );

    const peakCornerBrakeG = Math.max(
      0,
      ...slice.filter((p) => p.s <= c.apexS).map((p) => -p.targetLongG),
    );
    const brakeUtilizationPct = Math.min(
      105,
      Math.round((peakCornerBrakeG / Math.max(0.4, model.pureBrakeLimitG)) * 100),
    );

    const preSlice = slice.filter((p) => p.s < c.apexS);
    const postSlice = slice.filter((p) => p.s >= c.apexS);
    const maxPreK =
      preSlice.length > 0 ? Math.max(...preSlice.map((p) => Math.abs(p.trackCurvature))) : 0.01;
    const maxPostK =
      postSlice.length > 0 ? Math.max(...postSlice.map((p) => Math.abs(p.trackCurvature))) : 0.01;
    const lineAsymmetryRatio = maxPostK / Math.max(0.005, maxPreK);

    const speedRoomKmh = Math.max(0, idealMinSpeedKmh - c.targetMinSpeedKmh);
    let paceRating: CornerSegment['paceRating'] = 'good';
    if (physicsPotentialSec < 0.06 && speedRoomKmh < 1.8) {
      paceRating = 'at_limit';
    } else if (physicsPotentialSec < 0.14 && speedRoomKmh < 3.5) {
      paceRating = 'good';
    } else if (physicsPotentialSec < 0.3 || speedRoomKmh < 6.0) {
      paceRating = 'moderate_loss';
    } else {
      paceRating = 'slow_corner';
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

  const physicsLimitLapTime = idealTimes[n - 1];
  return {
    alignedPoints: updatedPoints,
    corners: updatedCorners,
    physicsLimitLapTime,
  };
}
