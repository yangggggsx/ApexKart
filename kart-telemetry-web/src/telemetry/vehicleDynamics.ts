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
 * Smooth a QSS Forward-Backward velocity profile with a physical time-domain Gaussian filter
 * (sigmaSec ~ 0.24s) representing real driver pedal transition (throttle -> brake, brake -> throttle)
 * and kart chassis pitch/load transfer. Eliminates unphysical C0 sawtooth /\ and \/ corners while
 * preserving the smooth concave power-drag straight acceleration curve and respecting corner grip caps.
 */
export function smoothVelocityProfileTimeDomain(
  vRaw: number[],
  segDs: number[],
  vCapMs: number[],
  sigmaSec = 0.16,
  cyclic = true,
): number[] {
  const n = vRaw.length;
  if (n < 5) return vRaw.slice();

  const tCum = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const vAvg = Math.max(2, 0.5 * (vRaw[i] + vRaw[i - 1]));
    tCum[i] = tCum[i - 1] + Math.max(0.05, segDs[i - 1]) / vAvg;
  }
  const lastDs = segDs[n - 1] ?? segDs[n - 2] ?? 0.5;
  const totalT = tCum[n - 1] + Math.max(0.05, lastDs) / Math.max(2, 0.5 * (vRaw[0] + vRaw[n - 1]));
  const maxWin = sigmaSec * 2.75;
  const inv2Sig2 = 1 / (2 * sigmaSec * sigmaSec);

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const ti = tCum[i];
    let wSum = 0;
    let vSum = 0;

    for (let step = 0; step < n; step++) {
      const idx = cyclic ? (i - step + n) % n : i - step;
      if (!cyclic && idx < 0) break;
      let dt = ti - tCum[idx];
      if (cyclic && dt < 0) dt += totalT;
      if (dt > maxWin) break;
      const w = Math.exp(-dt * dt * inv2Sig2);
      wSum += w;
      vSum += w * vRaw[idx];
    }

    for (let step = 1; step < n; step++) {
      const idx = cyclic ? (i + step) % n : i + step;
      if (!cyclic && idx >= n) break;
      let dt = tCum[idx] - ti;
      if (cyclic && dt < 0) dt += totalT;
      if (dt > maxWin) break;
      const w = Math.exp(-dt * dt * inv2Sig2);
      wSum += w;
      vSum += w * vRaw[idx];
    }

    const smoothed = wSum > 0 ? vSum / wSum : vRaw[i];
    out[i] = Math.min(smoothed, vCapMs[i] * 1.015);
  }
  return out;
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

  // Use P97 outer hull of 0.3s sustained cornering so slow/warm-up laps don't underestimate true kart capability
  const rawSteadyLat = allLat.length >= 12 ? percentile(allLat, 0.97) : 1.05;
  const steadyLatGripG = clamp(rawSteadyLat, 0.65, 1.75);

  const rawLowLat = lowLat.length >= 10 ? percentile(lowLat, 0.97) : steadyLatGripG * 0.95;
  const rawHighLat = highLat.length >= 10 ? percentile(highLat, 0.97) : steadyLatGripG;
  const lowSpeedLatGripG = clamp(rawLowLat, 0.6, Math.min(1.75, rawHighLat * 1.05));
  const highSpeedLatGripG = clamp(rawHighLat, 0.65, 1.75);
  const leftLatGripG = leftLat.length >= 8 ? clamp(percentile(leftLat, 0.97), 0.6, 1.75) : steadyLatGripG;
  const rightLatGripG = rightLat.length >= 8 ? clamp(percentile(rightLat, 0.97), 0.6, 1.75) : steadyLatGripG;

  // 2. Sustained straight-line pure braking outer hull
  const pureBrakes: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].speedKmh >= 24 && Math.abs(susLatG[i]) < 0.32 && susLongG[i] <= -0.18) {
      pureBrakes.push(-susLongG[i]);
    }
  }
  if (pureBrakes.length < 8) {
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].speedKmh >= 24 && susLongG[i] <= -0.18) {
        pureBrakes.push(-susLongG[i]);
      }
    }
  }
  pureBrakes.sort((a, b) => a - b);
  const rawBrake = pureBrakes.length >= 6 ? percentile(pureBrakes, 0.97) : 0.7;
  const pureBrakeLimitG = clamp(rawBrake, 0.45, 1.45);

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
      // P88 of clean 0.7s OLS straight-line pulls rejects traffic/lift laps while matching true
      // PB full-throttle kart acceleration 1:1 with zero GPS differentiation spike inflation.
      const obsG = clamp(percentile(vals, 0.88), 0, 0.65);
      fitBins.push({ vMs: midV / 3.6, aMs2: obsG * G_ACCEL, count: vals.length });
    }
  }

  // Fit smooth physical Power-Drag equation directly to the unbiased 1.0s OLS straight-line pulls:
  //   a_net(v) = (P/m) / sqrt(v^2 + v_knee^2) - c_roll - c_aero * v^2
  // Guarantees realistic concave curvature approaching peak speed and smooth asymptotic equilibrium v_term.
  const rollingDragMs2 = 0.2; // ~0.02g tire rolling + chain/drivetrain resistance
  const obsTopSpeedMs = topSpeedKmh / 3.6;
  const cdPrior = clamp(0.0024 * Math.pow(22 / Math.max(12, obsTopSpeedMs), 2), 0.0003, 0.0052);
  const minTermMs = obsTopSpeedMs * 1.012;
  const maxTermMs = obsTopSpeedMs * 1.09;

  let effectivePowerWPerKg = clamp(
    obsTopSpeedMs * (rollingDragMs2 + cdPrior * obsTopSpeedMs * obsTopSpeedMs) * 1.12,
    18,
    260,
  );
  let powerKneeSpeedMs = clamp(obsTopSpeedMs * 0.42, 5, 16);
  let aeroDragCoeff = cdPrior;

  if (fitBins.length >= 3) {
    const totalW = fitBins.reduce((acc, b) => acc + Math.sqrt(b.count), 0);
    const lambdaCd = (0.14 * totalW) / Math.pow(Math.max(10, obsTopSpeedMs), 4);
    const kneeCandidates = [4, 6, 8, 10, 12, 15, 18];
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
      const pm = clamp(den > 1e-9 ? num / den : effectivePowerWPerKg, 12, 340);
      const cd = clamp((pm * invRt - rollingDragMs2) / vt2, 0.00022, 0.0068);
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
      let pm = clamp((b1 * a22 - b2 * a12) / det, 12, 340);
      let cd = clamp((a11 * b2 - a12 * b1) / det, 0.00022, 0.0068);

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
  const brakeJerks: number[] = [];
  const accelJerks: number[] = [];
  const latJerks: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].time - samples[i - 1].time;
    if (dt < 0.04 || dt > 0.25) continue;
    const jLong = Math.abs(susLongG[i] - susLongG[i - 1]) / dt;
    if (susLongG[i] < -0.15 || susLongG[i - 1] < -0.15) brakeJerks.push(jLong);
    else if (susLongG[i] > 0.05 || susLongG[i - 1] > 0.05) accelJerks.push(jLong);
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
    brakeJerks.length >= 10 ? clamp(percentile(brakeJerks, 0.96), 2.5, 8.0) : 4.5;
  const accelJerkLimitGps =
    accelJerks.length >= 10 ? clamp(percentile(accelJerks, 0.96), 2.0, 6.5) : 3.5;
  const lateralJerkLimitGps =
    latJerks.length >= 10 ? clamp(percentile(latJerks, 0.95), 3.5, 8.0) : 5.2;

  // 6. Measure post-braking engine/centrifugal-clutch power-pickup lag (tau_pickup) directly from hairpin exits
  const pickupTimes: number[] = [];
  for (let i = 3; i < samples.length - 5; i++) {
    const v = samples[i].speedKmh;
    if (v > topSpeedKmh * 0.78) continue;
    // Detect local apex minimum speed
    if (v > samples[i - 1].speedKmh || v > samples[i + 1].speedKmh) continue;
    // Verify real braking occurred within the prior 1.3s of the same lap
    let hadBrake = false;
    for (let k = i - 1; k >= 0; k--) {
      const dtBack = samples[i].time - samples[k].time;
      if (dtBack < 0 || dtBack > 1.3) break;
      if (susLongG[k] < -0.22) {
        hadBrake = true;
        break;
      }
    }
    if (!hadBrake) continue;
    // Measure time from apex until sustained acceleration reaches 68% of straight engine thrust at that speed
    for (let j = i + 1; j < samples.length; j++) {
      const dtFwd = samples[j].time - samples[i].time;
      if (dtFwd < 0 || dtFwd > 1.8) break;
      const straightG =
        physicalStraightAccelMs2(
          effectivePowerWPerKg,
          powerKneeSpeedMs,
          rollingDragMs2,
          aeroDragCoeff,
          samples[j].speedKmh / 3.6,
        ) / G_ACCEL;
      if (straightG > 0.05 && susLongG[j] >= Math.max(0.055, straightG * 0.68)) {
        if (dtFwd >= 0.14) pickupTimes.push(dtFwd);
        break;
      }
    }
  }
  pickupTimes.sort((a, b) => a - b);
  // Use P20 (fastest clean exits) so late-throttle mistakes don't inflate mechanical clutch lag,
  // while faithfully capturing the kart's true physical flywheel/clutch engagement time constant.
  const powerPickupLagSec =
    pickupTimes.length >= 4 ? clamp(percentile(pickupTimes, 0.2) / 1.35, 0.14, 0.42) : 0.28;

  // 7. Measure solid-rear-axle / slip-angle cornering scrub drag from high-lateral-G corner exits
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
    if (deficit > 0.01 && deficit < straightG + 0.12) {
      scrubEstimates.push(deficit / (uy * uy * uy * latMax));
    }
  }
  scrubEstimates.sort((a, b) => a - b);
  // Physical Pacejka tire slip-angle + solid-axle cornering drag at 100% lateral load (~0.045-0.12g, calibrated per session)
  const cornerScrubCoeff =
    scrubEstimates.length >= 8 ? clamp(percentile(scrubEstimates, 0.35), 0.045, 0.12) : 0.075;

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
    gripSource: allLat.length < 12 ? '默认值' : '0.3s 外包络 P97',
    brakeSource: pureBrakes.length < 6 ? '默认值' : '0.3s 外包络 P97',
  };
}
