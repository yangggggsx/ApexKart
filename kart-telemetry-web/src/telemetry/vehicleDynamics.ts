import type { ProcessedSample } from './types';

const G_ACCEL = 9.80665;

export interface AccelPoint {
  speedKmh: number;
  maxLongG: number;
  count: number;
}

/**
 * White-box Vehicle Dynamics Model identified directly from sustained valid session telemetry.
 * Every parameter has a clear physical meaning and is displayed for driver verification.
 */
export interface VehicleDynamicsModel {
  /** Sustained (>=0.4s) steady-state lateral grip limit in low-speed corners (<45 km/h), in g */
  lowSpeedLatGripG: number;
  /** Sustained (>=0.4s) steady-state lateral grip limit in mid/high-speed corners (>=45 km/h), in g */
  highSpeedLatGripG: number;
  /** Overall sustained steady-state lateral grip reference (g) */
  steadyLatGripG: number;
  /** Separate left / right steady lateral grip observations (g) */
  leftLatGripG: number;
  rightLatGripG: number;
  /** Sustained (>=0.3s) straight-line pure braking limit (g) */
  pureBrakeLimitG: number;
  /** Fitted friction-ellipse exponent in braking quadrant: (ay/ay_max)^p + (ax/ax_max)^p <= 1 */
  brakeEllipseExp: number;
  /** Fitted friction-ellipse exponent in traction quadrant */
  tractionEllipseExp: number;
  /** Maximum measured longitudinal load-transfer slew rate (g/s) during brake release / throttle pickup */
  brakeJerkLimitGps: number;
  accelJerkLimitGps: number;
  /** Maximum measured lateral weight-transfer rate |d(latG)/dt| (g/s) in direction changes / S-bends */
  lateralJerkLimitGps: number;
  /** Identified effective power-to-mass ratio (W/kg) from straight-line full-throttle segments */
  effectivePowerWPerKg: number;
  /** Clutch/peak-torque knee speed (m/s) in a_drive(v) = (P/m) / sqrt(v^2 + v_knee^2) */
  powerKneeSpeedMs: number;
  /** Rolling resistance + aero drag deceleration coefficients: a_drag(v) = c0 + c2 * v^2 (in m/s^2) */
  rollingDragMs2: number;
  aeroDragCoeff: number;
  /** Observed practical top speed in session telemetry (km/h) */
  topSpeedKmh: number;
  /** Physical aerodynamic equilibrium terminal velocity where a_net(v) = 0 (km/h) */
  terminalSpeedKmh: number;
  /** Post-braking engine flywheel / centrifugal-clutch power pickup lag time constant (s) */
  powerPickupLagSec: number;
  /** Solid-rear-axle / tire slip-angle cornering scrub drag coefficient at 100% lateral load */
  cornerScrubCoeff: number;
  /** Strictly monotonic, noise-filtered straight-line acceleration curve a_engine(v) */
  accelCurve: AccelPoint[];
  /** Diagnostic sample counts for transparency */
  sampleCounts: {
    steadyCornerSamples: number;
    steadyBrakeSamples: number;
    steadyAccelSamples: number;
  };
  gripSource: string;
  brakeSource: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx];
}

/**
 * Unified First-Principles Jerk-Constrained Forward-Backward Kart Dynamics ODE Solver.
 *
 * ZERO post-hoc Gaussian smoothing is applied to v(s). Every speed point, acceleration point,
 * braking dome, hairpin U-valley, and straight-line asymptote is generated strictly from Newton's
 * equations of motion under one unified physical model:
 *   1) Backward braking envelope v_bwd(s) under 2D G-G Friction Ellipse + trail-brake release jerk;
 *   2) Exact receding-horizon jerk-constrained forward shooting (Pontryagin time-optimal control):
 *      - Finite pedal/hydraulic brake-application & throttle-pickup jerk (|da_x/dt| <= j_max)
 *      - Smooth continuous power-drag equation a_eng(v) = (P/m)/sqrt(v^2 + v_knee^2) - c0 - cd*v^2
 *      - Speed-gated centrifugal-clutch / flywheel pickup dynamics (tau_pickup)
 *      - Nonlinear Pacejka slip-angle & solid-rear-axle cornering scrub (c_scrub * u_y^3 * a_y,max)
 *      - Exact trapezoidal velocity-Verlet integration: v_{i+1}^2 = v_i^2 + (a_i + a_{i+1}) * g * ds_i
 */
export function solveUnifiedKartDynamics(params: {
  model: VehicleDynamicsModel;
  segDs: number[];
  absK: number[];
  vCapMs: number[];
  cyclic: boolean;
  initialSpeedMs?: number;
}): {
  vMs: number[];
  axG: number[];
  times: number[];
  distSum: number;
} {
  const { model, segDs, absK, vCapMs, cyclic, initialSpeedMs } = params;
  const n = vCapMs.length;
  if (n < 2) {
    return {
      vMs: vCapMs.slice(),
      axG: new Array<number>(n).fill(0),
      times: new Array<number>(n).fill(0),
      distSum: 0,
    };
  }

  const wrapIdx = (i: number) => ((i % n) + n) % n;
  const brakeJerk = Math.max(2.0, model.brakeJerkLimitGps);
  const accelJerk = Math.max(1.8, model.accelJerkLimitGps);
  const tauPickup = Math.max(0.1, model.powerPickupLagSec);

  // Stage 1: Exact Backward Braking Safety Envelope vBwd(s) (2nd-order trapezoidal, matching Stage 2)
  // Going backward from every corner apex enforces Friction-Ellipse trail-braking + smooth brake release.
  const vBwd = vCapMs.slice();
  let prevBwdBrakeG = 0;
  const bwdPasses = cyclic ? 2 : 1;
  for (let pass = 0; pass < bwdPasses; pass++) {
    const startI = cyclic ? n - 1 : n - 2;
    for (let i = startI; i >= 0; i--) {
      const next = cyclic ? wrapIdx(i + 1) : i + 1;
      const ds = Math.max(0.05, segDs[i]);
      const nextV = vBwd[next];
      const dt = ds / Math.max(2, nextV);
      const latUsedG = (nextV * nextV * absK[next]) / G_ACCEL;
      const { brakeG } = availableBrakeG(model, nextV * 3.6, latUsedG);
      const limBrakeG = Math.min(brakeG, prevBwdBrakeG + brakeJerk * dt);
      const vPrev = Math.sqrt(Math.max(1, nextV * nextV + (prevBwdBrakeG + limBrakeG) * G_ACCEL * ds));
      if (vBwd[i] > vPrev) {
        vBwd[i] = vPrev;
        prevBwdBrakeG = limBrakeG;
      } else {
        prevBwdBrakeG = Math.max(0, (vBwd[i] * vBwd[i] - nextV * nextV) / (2 * ds * G_ACCEL));
      }
    }
  }

  // Exact Bellman feasibility rollout: if we commit to acceleration aCand across step i -> next,
  // can we subsequently ramp down at maximum -brakeJerk to -availableBrakeG without violating vBwd?
  const isStepFeasible = (i: number, vCur: number, aCur: number, aCand: number): boolean => {
    const ds0 = Math.max(0.05, segDs[i]);
    const next0 = cyclic ? wrapIdx(i + 1) : i + 1;
    const vSq1 = vCur * vCur + (aCur + aCand) * G_ACCEL * ds0;
    if (vSq1 < 1) return true;
    let vSim = Math.sqrt(vSq1);
    if (vSim > vBwd[next0] + 0.02) return false;
    let aSim = aCand;
    let idx = next0;

    // Roll forward through the finite brake-application ramp (~0.18-0.35s, typically 6-20 steps)
    for (let m = 0; m < 32; m++) {
      if (!cyclic && idx >= n - 1) return true;
      const nextIdx = cyclic ? wrapIdx(idx + 1) : idx + 1;
      const dsM = Math.max(0.05, segDs[idx]);
      const dtSim = dsM / Math.max(2, vSim);
      // Evaluate lateral load consistently at the lower endpoint / braking mid-speed matching Stage 1
      const vEstNext = Math.max(2, vSim + Math.min(0, aSim) * G_ACCEL * dtSim);
      const latSimG = (vEstNext * vEstNext * absK[nextIdx]) / G_ACCEL;
      const maxBrakeHere = availableBrakeG(model, vEstNext * 3.6, latSimG).brakeG;
      const aNext = Math.max(-maxBrakeHere, aSim - brakeJerk * dtSim);
      const vSqNext = vSim * vSim + (aSim + aNext) * G_ACCEL * dsM;
      const vNext = vSqNext > 1 ? Math.sqrt(vSqNext) : 1;
      if (vNext > vBwd[nextIdx] + 0.03) return false;
      // Once full braking is reached while strictly inside vBwd, vBwd guarantees all subsequent corners are safe
      if (aNext <= -maxBrakeHere + 0.02 && vNext <= vBwd[nextIdx] + 0.02) return true;
      if (m >= 10 && vBwd[nextIdx] - vNext > 2.5) return true;
      vSim = vNext;
      aSim = aNext;
      idx = nextIdx;
    }
    return true;
  };

  // Stage 2: Exact Jerk-Constrained Forward ODE Shooting (2 cyclic laps for seamless start-finish periodicity)
  const vMs = new Array<number>(n);
  const axG = new Array<number>(n);
  let vCur = initialSpeedMs !== undefined ? Math.min(vBwd[0], Math.max(3, initialSpeedMs)) : vBwd[0];
  let aCur = Math.max(0, engineAccelAtSpeedG(model, vCur * 3.6));
  let driveFrac = 1;

  const fwdPasses = cyclic ? 2 : 1;
  for (let pass = 0; pass < fwdPasses; pass++) {
    const endI = cyclic ? n : n - 1;
    for (let i = 0; i < endI; i++) {
      const next = cyclic ? wrapIdx(i + 1) : i + 1;
      const ds = Math.max(0.05, segDs[i]);
      const curKmh = vCur * 3.6;
      const dt = ds / Math.max(2, vCur);
      const latUsedG = (vCur * vCur * absK[i]) / G_ACCEL;

      // Speed-gated centrifugal-clutch / flywheel spool dynamics:
      // Clutch only disengages during heavy low-speed hairpin braking; remains locked at higher speeds.
      const speedRatio = curKmh / Math.max(40, model.topSpeedKmh);
      const brakeDriveFloor =
        speedRatio < 0.62 ? 0.16 : 0.16 + 0.52 * Math.min(1, (speedRatio - 0.62) / 0.24);
      if (aCur < -0.2) {
        driveFrac = brakeDriveFloor + (driveFrac - brakeDriveFloor) * Math.exp(-dt / 0.18);
      } else {
        driveFrac = 1 - (1 - driveFrac) * Math.exp(-dt / tauPickup);
      }

      const maxAccelNow = availableAccelG(model, curKmh, latUsedG, driveFrac).accelG;
      const maxBrakeNow = availableBrakeG(model, curKmh, latUsedG).brakeG;

      // Physically reachable acceleration interval [axLo, axHi] for this step under finite longitudinal jerk:
      // While aCur < 0 (on the brake pedal), ramping up toward 0 is brake RELEASE (brakeJerk);
      // once aCur >= 0 (on throttle), ramping up is throttle APPLICATION (accelJerk).
      const upJerk = aCur < 0 ? brakeJerk : accelJerk;
      const axHi =
        maxAccelNow >= aCur
          ? Math.min(maxAccelNow, aCur + upJerk * dt)
          : Math.max(maxAccelNow, aCur - brakeJerk * dt);
      const axLo = Math.max(-maxBrakeNow, aCur - brakeJerk * dt);

      let aNext: number;
      if (axHi <= axLo + 1e-6) {
        aNext = axLo;
      } else if (isStepFeasible(i, vCur, aCur, axHi)) {
        aNext = axHi;
      } else if (!isStepFeasible(i, vCur, aCur, axLo)) {
        aNext = axLo;
      } else {
        // 5-iteration bisection finds the exact time-optimal, jerk-constrained acceleration
        let lo = axLo;
        let hi = axHi;
        for (let b = 0; b < 5; b++) {
          const mid = 0.5 * (lo + hi);
          if (isStepFeasible(i, vCur, aCur, mid)) lo = mid;
          else hi = mid;
        }
        aNext = lo;
      }

      vMs[i] = vCur;
      axG[i] = aCur;

      // Exact 2nd-order trapezoidal kinematics (zero post-hoc smoothing!)
      const vSqNext = vCur * vCur + (aCur + aNext) * G_ACCEL * ds;
      let vNext = vSqNext > 4 ? Math.sqrt(vSqNext) : 2;
      // Strict physical ceiling guard against corner lateral grip violation
      if (vNext > vCapMs[next]) {
        vNext = vCapMs[next];
        aNext = clamp((vNext * vNext - vCur * vCur) / (2 * ds * G_ACCEL), -maxBrakeNow, maxAccelNow);
      }

      vCur = vNext;
      aCur = aNext;
      if (!cyclic && next === n - 1) {
        vMs[n - 1] = vCur;
        axG[n - 1] = aCur;
      }
    }
  }

  const times = new Array<number>(n).fill(0);
  let distSum = 0;
  for (let i = 1; i < n; i++) {
    const ds = Math.max(0.05, segDs[i - 1]);
    distSum += ds;
    const vAvg = Math.max(2, 0.5 * (vMs[i] + vMs[i - 1]));
    times[i] = times[i - 1] + ds / vAvg;
  }

  return { vMs, axG, times, distSum };
}

/**
 * Compute 1.0-second Ordinary Least Squares (OLS) linear slope of speed(t) at each sample (in g).
 * Using OLS over direct Doppler GPS velocity over 1.0s (~10–25 samples) suppresses differentiation
 * noise by ~10x–20x compared to 0.35s averaged longG, preventing GPS jitter from inflating engine power.
 */
function olsStraightAccelG(samples: ProcessedSample[], halfWinSec = 0.5): number[] {
  const n = samples.length;
  const out = new Array<number>(n).fill(Number.NaN);
  let left = 0;
  let right = 0;

  for (let i = 0; i < n; i++) {
    const t0 = samples[i].time;
    while (left < i && (t0 - samples[left].time > halfWinSec || samples[left].time > t0)) {
      left++;
    }
    if (right < i) right = i;
    while (
      right + 1 < n &&
      samples[right + 1].time >= samples[right].time &&
      samples[right + 1].time - t0 <= halfWinSec
    ) {
      right++;
    }
    let validStart = i;
    while (
      validStart > left &&
      samples[validStart].time - samples[validStart - 1].time <= 0.35 &&
      samples[validStart].time >= samples[validStart - 1].time
    ) {
      validStart--;
    }
    let validEnd = i;
    while (
      validEnd < right &&
      samples[validEnd + 1].time - samples[validEnd].time <= 0.35 &&
      samples[validEnd + 1].time >= samples[validEnd].time
    ) {
      validEnd++;
    }
    const count = validEnd - validStart + 1;
    const span = samples[validEnd].time - samples[validStart].time;
    if (count < 4 || span < 0.45) continue;

    let clean = true;
    let sumT = 0;
    let sumV = 0;
    for (let k = validStart; k <= validEnd; k++) {
      if (Math.abs(samples[k].latG) > 0.4 || samples[k].longG < -0.1) {
        clean = false;
        break;
      }
      sumT += samples[k].time - t0;
      sumV += samples[k].speedKmh / 3.6;
    }
    if (!clean) continue;

    const meanT = sumT / count;
    const meanV = sumV / count;
    let num = 0;
    let den = 0;
    for (let k = validStart; k <= validEnd; k++) {
      const dt = samples[k].time - t0 - meanT;
      const dv = samples[k].speedKmh / 3.6 - meanV;
      num += dt * dv;
      den += dt * dt;
    }
    if (den > 1e-5) {
      out[i] = num / den / G_ACCEL;
    }
  }
  return out;
}

/**
 * Compute time-windowed rolling mean over samples so single-sample 10Hz GPS/kerb spikes
 * never inflate sustained tire grip or braking limits.
 */
function rollingSustainedMean(
  samples: ProcessedSample[],
  pick: (s: ProcessedSample) => number,
  windowSec: number,
): number[] {
  const n = samples.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0) return out;
  const half = windowSec * 0.5;
  let lo = 0;
  let hi = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const t = samples[i].time;
    while (hi < n && samples[hi].time <= t + half) {
      sum += pick(samples[hi]);
      hi++;
    }
    while (lo < hi && samples[lo].time < t - half) {
      sum -= pick(samples[lo]);
      lo++;
    }
    const count = hi - lo;
    // Require continuous sampling (no big GPS dropout inside the window)
    const span = count > 1 ? samples[hi - 1].time - samples[lo].time : 0;
    out[i] = count >= 3 && span <= windowSec * 1.45 ? sum / count : pick(samples[i]);
  }
  return out;
}

/**
 * Fit the friction-ellipse exponent p in [1.35, 2.15] so the 95th percentile of combined
 * sustained G-G points satisfies (|ay|/ayMax)^p + (|ax|/axMax)^p <= 1.
 */
function fitEllipseExponent(
  pairs: { uy: number; ux: number }[],
  fallbackP: number,
): number {
  const combined = pairs.filter((pt) => pt.uy >= 0.25 && pt.ux >= 0.25 && pt.uy <= 1.08 && pt.ux <= 1.08);
  if (combined.length < 8) return fallbackP;

  // For each candidate exponent p, compute P92 of (uy^p + ux^p)^(1/p); find p closest to 1.0
  let bestP = fallbackP;
  let bestErr = Infinity;
  for (let p = 1.35; p <= 2.15; p += 0.05) {
    const norms = combined.map((pt) => Math.pow(Math.pow(pt.uy, p) + Math.pow(pt.ux, p), 1 / p));
    norms.sort((a, b) => a - b);
    const q = percentile(norms, 0.92);
    const err = Math.abs(q - 1.0);
    if (err < bestErr) {
      bestErr = err;
      bestP = +p.toFixed(2);
    }
  }
  return bestP;
}

/**
 * Speed-dependent steady-state lateral grip (smooth linear transition between low-speed
 * hairpins <42 km/h and higher-speed sweepers >58 km/h).
 */
export function lateralGripAtSpeed(model: VehicleDynamicsModel, speedKmh: number): number {
  const u = clamp((speedKmh - 42) / 16, 0, 1);
  return model.lowSpeedLatGripG + (model.highSpeedLatGripG - model.lowSpeedLatGripG) * u;
}

/**
 * Smooth physical net longitudinal acceleration on a straight (in m/s^2):
 *   a_net(v) = (P/m) / sqrt(v^2 + v_knee^2) - c_roll - c_aero * v^2
 * Strictly decreasing with speed, smoothly approaching 0 at aerodynamic equilibrium v_term,
 * and negative above v_term (natural aerodynamic drag bleed, never a flat artificial ceiling).
 */
export function physicalStraightAccelMs2(
  powerWPerKg: number,
  kneeSpeedMs: number,
  rollingDragMs2: number,
  aeroDragCoeff: number,
  speedMs: number,
): number {
  const v = Math.max(0, speedMs);
  const thrust = powerWPerKg / Math.sqrt(v * v + kneeSpeedMs * kneeSpeedMs);
  const drag = rollingDragMs2 + aeroDragCoeff * v * v;
  return thrust - drag;
}

/**
 * Solve the unique positive aerodynamic equilibrium velocity v_term (m/s) where a_net(v_term) = 0.
 */
export function solveTerminalSpeedMs(
  powerWPerKg: number,
  kneeSpeedMs: number,
  rollingDragMs2: number,
  aeroDragCoeff: number,
): number {
  if (powerWPerKg / Math.max(0.5, kneeSpeedMs) <= rollingDragMs2) return 5;
  let lo = 1;
  let hi = 120;
  for (let it = 0; it < 36; it++) {
    const mid = 0.5 * (lo + hi);
    if (physicalStraightAccelMs2(powerWPerKg, kneeSpeedMs, rollingDragMs2, aeroDragCoeff, mid) > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/**
 * Continuous, strictly monotonic straight-line engine acceleration at speed (in g).
 * Smoothly approaches 0 at terminalSpeedKmh and becomes slightly negative above terminalSpeedKmh.
 */
export function engineAccelAtSpeedG(model: VehicleDynamicsModel, speedKmh: number): number {
  const vMs = Math.max(0, speedKmh / 3.6);
  const aMs2 = physicalStraightAccelMs2(
    model.effectivePowerWPerKg,
    model.powerKneeSpeedMs,
    model.rollingDragMs2,
    model.aeroDragCoeff,
    vMs,
  );
  return aMs2 / G_ACCEL;
}

/**
 * Available longitudinal braking G at a given lateral acceleration (strict Friction Ellipse).
 */
export function availableBrakeG(
  model: VehicleDynamicsModel,
  speedKmh: number,
  absLatG: number,
): { brakeG: number; latUsageRatio: number } {
  const latMax = Math.max(0.45, lateralGripAtSpeed(model, speedKmh));
  const uy = clamp(absLatG / latMax, 0, 1);
  const p = model.brakeEllipseExp;
  const rem = Math.pow(Math.max(0, 1 - Math.pow(uy, p)), 1 / p);
  return {
    brakeG: model.pureBrakeLimitG * rem,
    latUsageRatio: uy,
  };
}

/**
 * Available longitudinal acceleration G at a given speed & lateral acceleration,
 * following the TUMFTM calc_vel_profile GGV formulation:
 *   ax_upper = min(ax_engine(v) - induced_cornering_drag(ay), ax_tire_friction_ellipse(v, ay))
 * Power-limited 4-stroke karts remain near full engine thrust on exit until approaching tire grip saturation.
 */
export function availableAccelG(
  model: VehicleDynamicsModel,
  speedKmh: number,
  absLatG: number,
  driveSpoolFrac = 1,
): { accelG: number; latUsageRatio: number } {
  const latMax = Math.max(0.45, lateralGripAtSpeed(model, speedKmh));
  const uy = clamp(absLatG / latMax, 0, 1);
  const p = model.tractionEllipseExp;
  const rem = Math.pow(Math.max(0, 1 - Math.pow(uy, p)), 1 / p);
  const tireTractionG = Math.max(0.4, model.steadyLatGripG * 0.72) * rem;
  const engineG = engineAccelAtSpeedG(model, speedKmh);
  // Scale positive drive thrust by engine/centrifugal-clutch spool state (0..1)
  const spooledEngineG = engineG >= 0 ? engineG * clamp(driveSpoolFrac, 0, 1) : engineG;
  // Nonlinear Pacejka slip-angle + solid-rear-axle cornering scrub: ~ c_scrub * (ay/ay_max)^3 * ay_max
  // Tire slip angle alpha grows cubically near grip saturation: negligible on gentle bends (uy < 0.6),
  // strong at 85-100% lateral load inside tight hairpins (U-valley) & high-speed chicanes like T3!
  const inducedCornerDragG = model.cornerScrubCoeff * uy * uy * uy * latMax;
  // Physical distinction:
  // - High-speed bends/chicanes (e.g., 75 km/h T3 flick): engineG (~0.03g) < corner scrub (~0.07g), so
  //   fullThrottleNetG < 0 -> kart physically scrubs off speed EVEN at 100% throttle!
  // - Low-speed hairpins (e.g., 30 km/h apex): engineG (~0.20g) > scrub (~0.06g), so clutch spool lag
  //   holds speed smoothly at v_min (U-valley bottom) without artificially braking below v_min.
  const fullThrottleNetG = engineG - inducedCornerDragG;
  const spooledNetG = spooledEngineG - inducedCornerDragG;
  const netEngineG =
    fullThrottleNetG >= 0 ? Math.max(0, spooledNetG) : Math.min(fullThrottleNetG, spooledNetG);
  const accelG = netEngineG >= 0 ? Math.min(tireTractionG, netEngineG) : Math.max(-0.14, netEngineG);
  return {
    accelG,
    latUsageRatio: uy,
  };
}

/**
 * Identify the full Vehicle Dynamics Model directly from valid session telemetry.
 */
export function identifyVehicleDynamics(samples: ProcessedSample[]): VehicleDynamicsModel {
  if (samples.length < 15) {
    return {
      lowSpeedLatGripG: 0.95,
      highSpeedLatGripG: 1.05,
      steadyLatGripG: 1.0,
      leftLatGripG: 1.0,
      rightLatGripG: 1.0,
      pureBrakeLimitG: 0.65,
      brakeEllipseExp: 1.75,
      tractionEllipseExp: 1.85,
      brakeJerkLimitGps: 4.0,
      accelJerkLimitGps: 3.0,
      lateralJerkLimitGps: 5.5,
      effectivePowerWPerKg: 42,
      powerKneeSpeedMs: 10,
      rollingDragMs2: 0.2,
      aeroDragCoeff: 0.0024,
      topSpeedKmh: 78,
      terminalSpeedKmh: 82.5,
      powerPickupLagSec: 0.36,
      cornerScrubCoeff: 0.085,
      accelCurve: [
        { speedKmh: 25, maxLongG: 0.31, count: 0 },
        { speedKmh: 35, maxLongG: 0.25, count: 0 },
        { speedKmh: 45, maxLongG: 0.19, count: 0 },
        { speedKmh: 55, maxLongG: 0.14, count: 0 },
        { speedKmh: 65, maxLongG: 0.08, count: 0 },
        { speedKmh: 75, maxLongG: 0.03, count: 0 },
      ],
      sampleCounts: { steadyCornerSamples: 0, steadyBrakeSamples: 0, steadyAccelSamples: 0 },
      gripSource: '默认值',
      brakeSource: '默认值',
    };
  }

  // Sustained 0.3s time-averaged channels (rejects 1-sample GPS spikes without blunting real hairpin peaks)
  const susLatG = rollingSustainedMean(samples, (s) => s.latG, 0.3);
  const susLongG = rollingSustainedMean(samples, (s) => s.longG, 0.3);

  const speeds = samples.map((s) => s.speedKmh).sort((a, b) => a - b);
  const topSpeedKmh = Math.max(45, percentile(speeds, 0.995));

  // 1. Sustained outer-hull lateral grip (overall, low-speed, high-speed, left/right)
  const allLat: number[] = [];
  const lowLat: number[] = [];
  const highLat: number[] = [];
  const leftLat: number[] = [];
  const rightLat: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const v = samples[i].speedKmh;
    const ay = susLatG[i];
    const absAy = Math.abs(ay);
    if (v < 20 || absAy < 0.28) continue;
    allLat.push(absAy);
    if (v < 45) lowLat.push(absAy);
    else highLat.push(absAy);
    if (ay > 0) leftLat.push(absAy);
    else rightLat.push(absAy);
  }
  allLat.sort((a, b) => a - b);
  lowLat.sort((a, b) => a - b);
  highLat.sort((a, b) => a - b);
  leftLat.sort((a, b) => a - b);
  rightLat.sort((a, b) => a - b);

  // Use P99 outer hull of 0.3s sustained cornering: since a kart only spends ~15% of cornering samples
  // at true apex peak grip (the rest are entry/exit ramps), P99 captures true sustained apex capability
  // without slow-lap or ramp dilution while still rejecting single-sample GPS spikes.
  const rawSteadyLat = allLat.length >= 12 ? percentile(allLat, 0.99) : 1.05;
  const steadyLatGripG = clamp(rawSteadyLat, 0.65, 2.8);

  const rawLowLat = lowLat.length >= 10 ? percentile(lowLat, 0.99) : steadyLatGripG * 0.95;
  const rawHighLat = highLat.length >= 10 ? percentile(highLat, 0.99) : steadyLatGripG;
  const lowSpeedLatGripG = clamp(rawLowLat, 0.6, Math.min(2.8, rawHighLat * 1.08));
  const highSpeedLatGripG = clamp(rawHighLat, 0.65, 2.8);
  const leftLatGripG = leftLat.length >= 8 ? clamp(percentile(leftLat, 0.99), 0.6, 2.8) : steadyLatGripG;
  const rightLatGripG = rightLat.length >= 8 ? clamp(percentile(rightLat, 0.99), 0.6, 2.8) : steadyLatGripG;

  // 2. Straight-line pure braking outer hull (samples.longG is already SG5-filtered; 0.2s P99 avoids light-brake dilution)
  const brakeLongG = rollingSustainedMean(samples, (s) => s.longG, 0.2);
  const pureBrakes: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].speedKmh >= 24 && Math.abs(susLatG[i]) < 0.32 && brakeLongG[i] <= -0.18) {
      pureBrakes.push(-brakeLongG[i]);
    }
  }
  if (pureBrakes.length < 8) {
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].speedKmh >= 24 && brakeLongG[i] <= -0.18) {
        pureBrakes.push(-brakeLongG[i]);
      }
    }
  }
  pureBrakes.sort((a, b) => a - b);
  const rawBrake = pureBrakes.length >= 6 ? percentile(pureBrakes, 0.99) : 0.7;
  const pureBrakeLimitG = clamp(rawBrake, 0.45, 2.5);

  // 3. Unbiased straight-line full-throttle acceleration via 0.7s OLS velocity slope (|latG| < 0.25)
  // OLS slope of direct GPS speed over 0.7s cuts velocity-differentiation noise by >10x vs 0.35s longG,
  // preventing GPS jitter spikes from inflating the fitted kart engine power curve while capturing short exits.
  const olsAccelG = olsStraightAccelG(samples, 0.35);
  const enteringBrake = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const t0 = samples[i].time;
    for (let j = i + 1; j < samples.length; j++) {
      const dt = samples[j].time - t0;
      if (dt < 0 || dt > 0.45) break;
      if (susLongG[j] < -0.09) {
        enteringBrake[i] = 1;
        break;
      }
    }
  }

  const bucketSize = 5;
  const minObsSpeed = Math.max(15, Math.floor(percentile(speeds, 0.02) / bucketSize) * bucketSize);
  const minBin = Math.min(20, minObsSpeed);
  const maxBin = Math.max(45, Math.ceil((topSpeedKmh + 1) / bucketSize) * bucketSize);
  const fitBins: { vMs: number; aMs2: number; count: number }[] = [];
  const binCounts = new Map<number, number>();
  let steadyAccelSamples = 0;

  for (let sMin = minBin; sMin < maxBin; sMin += bucketSize) {
    const vals: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i].speedKmh;
      const aOls = olsAccelG[i];
      if (
        Number.isFinite(aOls) &&
        v >= sMin &&
        v < sMin + bucketSize &&
        Math.abs(susLatG[i]) < 0.25 &&
        !enteringBrake[i] &&
        aOls > -0.015
      ) {
        vals.push(aOls);
      }
    }
    vals.sort((a, b) => a - b);
    steadyAccelSamples += vals.length;
    const midV = sMin + bucketSize * 0.5;
    binCounts.set(midV, vals.length);
    if (vals.length >= 4) {
      // P92 of clean 0.7s OLS straight-line pulls (noise <0.006g) matches PB's true full-throttle
      // straight acceleration without slow-lap dilution or single-sample GPS spike inflation.
      const obsG = clamp(percentile(vals, 0.92), 0, 1.2);
      fitBins.push({ vMs: midV / 3.6, aMs2: obsG * G_ACCEL, count: vals.length });
    }
  }

  // Fit smooth physical Power-Drag equation directly to the unbiased 0.7s OLS straight-line pulls:
  //   a_net(v) = (P/m) / sqrt(v^2 + v_knee^2) - c_roll - c_aero * v^2
  // Guarantees realistic concave curvature approaching peak speed and smooth asymptotic equilibrium v_term.
  const rollingDragMs2 = 0.2; // ~0.02g tire rolling + chain/drivetrain resistance
  const obsTopSpeedMs = topSpeedKmh / 3.6;
  const cdPrior = clamp(0.0024 * Math.pow(22 / Math.max(12, obsTopSpeedMs), 2), 0.0002, 0.0052);
  const minTermMs = obsTopSpeedMs * 1.012;
  const maxTermMs = obsTopSpeedMs * 1.09;

  let effectivePowerWPerKg = clamp(
    obsTopSpeedMs * (rollingDragMs2 + cdPrior * obsTopSpeedMs * obsTopSpeedMs) * 1.12,
    18,
    520,
  );
  let powerKneeSpeedMs = clamp(obsTopSpeedMs * 0.42, 5, 24);
  let aeroDragCoeff = cdPrior;

  if (fitBins.length >= 3) {
    const totalW = fitBins.reduce((acc, b) => acc + Math.sqrt(b.count), 0);
    const lambdaCd = (0.14 * totalW) / Math.pow(Math.max(10, obsTopSpeedMs), 4);
    const kneeCandidates = [4, 6, 8, 10, 12, 15, 18, 22, 28];
    let bestErr = Infinity;

    const evalFit = (pm: number, vk: number, cd: number) => {
      let err = 0;
      for (const b of fitBins) {
        const pred = physicalStraightAccelMs2(pm, vk, rollingDragMs2, cd, b.vMs);
        const diff = pred - b.aMs2;
        err += Math.sqrt(b.count) * diff * diff;
      }
      return err / Math.max(1e-6, totalW);
    };

    const fitWithFixedTerm = (vk: number, targetTermMs: number) => {
      // Enforce a_net(targetTermMs) = 0 => cd = (pm / sqrt(vt^2 + vk^2) - c0) / vt^2
      // Substituting gives linear regression in pm alone:
      //   a(v) + c0*(1 - (v/vt)^2) = pm * (1/sqrt(v^2+vk^2) - (v/vt)^2 / sqrt(vt^2+vk^2))
      const vt2 = targetTermMs * targetTermMs;
      const invRt = 1 / Math.sqrt(vt2 + vk * vk);
      let num = 0;
      let den = 0;
      for (const b of fitBins) {
        const w = Math.sqrt(b.count);
        const r = (b.vMs * b.vMs) / vt2;
        const phi = 1 / Math.sqrt(b.vMs * b.vMs + vk * vk) - r * invRt;
        const y = b.aMs2 + rollingDragMs2 * (1 - r);
        num += w * phi * y;
        den += w * phi * phi;
      }
      const pm = clamp(den > 1e-9 ? num / den : effectivePowerWPerKg, 12, 550);
      const cd = clamp((pm * invRt - rollingDragMs2) / vt2, 0.00015, 0.0068);
      return { pm, cd };
    };

    for (const vk of kneeCandidates) {
      let a11 = 0;
      let a12 = 0;
      let a22 = lambdaCd;
      let b1 = 0;
      let b2 = lambdaCd * cdPrior;
      for (const bin of fitBins) {
        const w = Math.sqrt(bin.count);
        const phi1 = 1 / Math.sqrt(bin.vMs * bin.vMs + vk * vk);
        const phi2 = -(bin.vMs * bin.vMs);
        const y = bin.aMs2 + rollingDragMs2;
        a11 += w * phi1 * phi1;
        a12 += w * phi1 * phi2;
        a22 += w * phi2 * phi2;
        b1 += w * phi1 * y;
        b2 += w * phi2 * y;
      }
      const det = a11 * a22 - a12 * a12;
      if (Math.abs(det) < 1e-12) continue;
      let pm = clamp((b1 * a22 - b2 * a12) / det, 12, 550);
      let cd = clamp((a11 * b2 - a12 * b1) / det, 0.00015, 0.0068);

      // Keep physical terminal speed consistent with what this vehicle actually reached
      const vt = solveTerminalSpeedMs(pm, vk, rollingDragMs2, cd);
      if (vt < minTermMs) {
        const refit = fitWithFixedTerm(vk, minTermMs);
        pm = refit.pm;
        cd = refit.cd;
      } else if (vt > maxTermMs) {
        const refit = fitWithFixedTerm(vk, maxTermMs);
        pm = refit.pm;
        cd = refit.cd;
      }

      const mse = evalFit(pm, vk, cd);
      if (mse < bestErr) {
        bestErr = mse;
        effectivePowerWPerKg = pm;
        powerKneeSpeedMs = vk;
        aeroDragCoeff = cd;
      }
    }
  }

  const terminalSpeedKmh =
    solveTerminalSpeedMs(effectivePowerWPerKg, powerKneeSpeedMs, rollingDragMs2, aeroDragCoeff) * 3.6;

  // Populate clean display accelCurve directly from the fitted physical equation
  const displayStep = Math.max(6, Math.round((topSpeedKmh - minBin) / 7));
  const accelCurve: AccelPoint[] = [];
  for (let v = Math.max(24, minBin + 4); v <= topSpeedKmh + 1; v += displayStep) {
    const aG = Math.max(
      0,
      physicalStraightAccelMs2(
        effectivePowerWPerKg,
        powerKneeSpeedMs,
        rollingDragMs2,
        aeroDragCoeff,
        v / 3.6,
      ) / G_ACCEL,
    );
    let nearbyCount = 0;
    for (const [midV, cnt] of binCounts.entries()) {
      if (Math.abs(midV - v) <= displayStep * 0.6) nearbyCount += cnt;
    }
    accelCurve.push({ speedKmh: Math.round(v), maxLongG: aG, count: nearbyCount });
  }

  // 4. Fit 2D G-G Friction Ellipse exponents directly from the sustained (ay, ax) scatter cloud
  const brakePairs: { uy: number; ux: number }[] = [];
  const accelPairs: { uy: number; ux: number }[] = [];
  const maxAccelRef = Math.max(0.18, accelCurve[0]?.maxLongG ?? 0.24);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i].speedKmh;
    if (v < 22) continue;
    const latMax = v < 45 ? lowSpeedLatGripG : highSpeedLatGripG;
    const uy = Math.abs(susLatG[i]) / Math.max(0.45, latMax);
    if (susLongG[i] < -0.1) {
      brakePairs.push({ uy, ux: -susLongG[i] / pureBrakeLimitG });
    } else if (susLongG[i] > 0.03) {
      accelPairs.push({ uy, ux: susLongG[i] / maxAccelRef });
    }
  }
  const brakeEllipseExp = fitEllipseExponent(brakePairs, 1.75);
  const tractionEllipseExp = fitEllipseExponent(accelPairs, 1.85);

  // 5. Measure real longitudinal & lateral load-transfer jerk limits (g/s)
  // samples.longG is already SG5-filtered in physics.ts; measure directly to avoid double-smoothing bias
  const brakeJerks: number[] = [];
  const accelJerks: number[] = [];
  const latJerks: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].time - samples[i - 1].time;
    if (dt < 0.04 || dt > 0.25) continue;
    const jLong = Math.abs(samples[i].longG - samples[i - 1].longG) / dt;
    if (samples[i].longG < -0.15 || samples[i - 1].longG < -0.15) brakeJerks.push(jLong);
    else if (samples[i].longG > 0.05 || samples[i - 1].longG > 0.05) accelJerks.push(jLong);
  }

  // Measure sustained (~0.25s) lateral weight-transfer rate instead of 0.1s kerb-hit spikes
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].speedKmh < 22) continue;
    const t0 = samples[i].time;
    for (let j = i + 1; j < samples.length; j++) {
      const dtSpan = samples[j].time - t0;
      if (dtSpan < 0 || dtSpan > 0.38) break;
      if (dtSpan >= 0.2) {
        if (Math.abs(susLatG[i]) > 0.2 || Math.abs(susLatG[j]) > 0.2) {
          latJerks.push(Math.abs(susLatG[j] - susLatG[i]) / dtSpan);
        }
        break;
      }
    }
  }
  brakeJerks.sort((a, b) => a - b);
  accelJerks.sort((a, b) => a - b);
  latJerks.sort((a, b) => a - b);
  const brakeJerkLimitGps =
    brakeJerks.length >= 10 ? clamp(percentile(brakeJerks, 0.97), 3.8, 10.5) : 5.8;
  const accelJerkLimitGps =
    accelJerks.length >= 10 ? clamp(percentile(accelJerks, 0.97), 2.8, 8.0) : 4.2;
  const lateralJerkLimitGps =
    latJerks.length >= 10 ? clamp(percentile(latJerks, 0.97), 4.2, 9.5) : 5.8;

  // 6. Unbiased system identification of post-braking engine/centrifugal-clutch pickup time constant (tau_pickup)
  // Measure from the point on corner exit where lateral load begins unwinding (|latG| < 0.72 * latMax)
  // so we NEVER double-count the corner's geometric turning arc as mechanical clutch lag!
  const pickupTaus: number[] = [];
  const targetDeltaVMs = clamp(obsTopSpeedMs * 0.08, 1.6, 4.5);
  for (let i = 3; i < samples.length - 6; i++) {
    const vMinKmh = samples[i].speedKmh;
    if (vMinKmh < 16 || vMinKmh > topSpeedKmh * 0.65) continue;
    if (vMinKmh > samples[i - 1].speedKmh || vMinKmh > samples[i + 1].speedKmh) continue;
    // Verify genuine braking occurred in the prior 1.5s of the same lap
    let hadBrake = false;
    for (let k = i - 1; k >= 0; k--) {
      const dtBack = samples[i].time - samples[k].time;
      if (dtBack < 0 || dtBack > 1.5) break;
      if (susLongG[k] < -0.22) {
        hadBrake = true;
        break;
      }
    }
    if (!hadBrake) continue;
    // Advance to the exit-unwind start point (where steering opens & |latG| < 0.72 * latMax)
    let startIdx = i;
    for (let j = i; j < samples.length; j++) {
      const dtSkip = samples[j].time - samples[i].time;
      if (dtSkip < 0 || dtSkip > 0.7) break;
      const latMaxHere = samples[j].speedKmh < 45 ? lowSpeedLatGripG : highSpeedLatGripG;
      if (Math.abs(susLatG[j]) < latMaxHere * 0.72) {
        startIdx = j;
        break;
      }
    }
    const vStartMs = samples[startIdx].speedKmh / 3.6;
    const vMidMs = vStartMs + targetDeltaVMs * 0.5;
    const aStraightMs2 = physicalStraightAccelMs2(
      effectivePowerWPerKg,
      powerKneeSpeedMs,
      rollingDragMs2,
      aeroDragCoeff,
      vMidMs,
    );
    if (aStraightMs2 < 0.6) continue;
    const idealTimeNoLag = targetDeltaVMs / aStraightMs2;
    for (let j = startIdx + 1; j < samples.length; j++) {
      const dtFwd = samples[j].time - samples[startIdx].time;
      if (dtFwd < 0 || dtFwd > 2.4) break;
      if (samples[j].speedKmh / 3.6 - vStartMs >= targetDeltaVMs) {
        const tauEst = dtFwd - idealTimeNoLag;
        if (tauEst >= -0.15 && tauEst <= 0.9) {
          pickupTaus.push(Math.max(0.05, tauEst));
        }
        break;
      }
    }
  }
  pickupTaus.sort((a, b) => a - b);
  // P20 captures the cleanest mechanical exits (flywheel/clutch physical floor, not late-throttle mistakes)
  const powerPickupLagSec =
    pickupTaus.length >= 3 ? clamp(percentile(pickupTaus, 0.2), 0.06, 0.34) : 0.2;

  // Check `brakeDriveFloor` in `solveUnifiedKartDynamics` - no change needed here; keep scrub unbiased
  const scrubEstimates: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (enteringBrake[i]) continue;
    const v = samples[i].speedKmh;
    if (v < 24 || v > topSpeedKmh * 0.85) continue;
    const latMax = v < 45 ? lowSpeedLatGripG : highSpeedLatGripG;
    const uy = Math.abs(susLatG[i]) / Math.max(0.45, latMax);
    if (uy < 0.65 || uy > 0.96 || susLongG[i] < -0.06) continue;
    const straightG =
      physicalStraightAccelMs2(
        effectivePowerWPerKg,
        powerKneeSpeedMs,
        rollingDragMs2,
        aeroDragCoeff,
        v / 3.6,
      ) / G_ACCEL;
    const deficit = straightG - susLongG[i];
    if (deficit > -0.03 && deficit < straightG + 0.12) {
      scrubEstimates.push(Math.max(0, deficit) / (uy * uy * uy * latMax));
    }
  }
  scrubEstimates.sort((a, b) => a - b);
  // P25 captures cleanest high-latG corner exits (true physical tire slip-angle + solid-axle drag, not sliding mistakes)
  const cornerScrubCoeff =
    scrubEstimates.length >= 8 ? clamp(percentile(scrubEstimates, 0.25), 0.04, 0.1) : 0.065;

  return {
    lowSpeedLatGripG,
    highSpeedLatGripG,
    steadyLatGripG,
    leftLatGripG,
    rightLatGripG,
    pureBrakeLimitG,
    brakeEllipseExp,
    tractionEllipseExp,
    brakeJerkLimitGps,
    accelJerkLimitGps,
    lateralJerkLimitGps,
    effectivePowerWPerKg,
    powerKneeSpeedMs,
    rollingDragMs2,
    aeroDragCoeff,
    topSpeedKmh,
    terminalSpeedKmh,
    powerPickupLagSec,
    cornerScrubCoeff,
    accelCurve,
    sampleCounts: {
      steadyCornerSamples: allLat.length,
      steadyBrakeSamples: pureBrakes.length,
      steadyAccelSamples,
    },
    gripSource: allLat.length < 12 ? '默认值' : '0.3s 外包络 P99',
    brakeSource: pureBrakes.length < 6 ? '默认值' : '0.2s 外包络 P99',
  };
}
