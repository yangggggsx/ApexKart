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
  /** Rolling resistance + aero drag deceleration coefficients: a_drag(v) = c0 + c2 * v^2 (in m/s^2) */
  rollingDragMs2: number;
  aeroDragCoeff: number;
  /** Observed practical top speed (km/h) */
  topSpeedKmh: number;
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
 * Monotonically non-increasing straight-line engine acceleration at speed (in g).
 */
export function engineAccelAtSpeedG(model: VehicleDynamicsModel, speedKmh: number): number {
  const curve = model.accelCurve;
  if (curve.length === 0) return 0.16;
  if (speedKmh <= curve[0].speedKmh) return curve[0].maxLongG;
  const last = curve[curve.length - 1];
  if (speedKmh >= last.speedKmh) {
    // Decay smoothly toward 0 at top speed
    const over = Math.max(0, speedKmh - last.speedKmh);
    const span = Math.max(4, model.topSpeedKmh - last.speedKmh + 2);
    return Math.max(0.005, last.maxLongG * (1 - clamp(over / span, 0, 1)));
  }
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (speedKmh >= a.speedKmh && speedKmh <= b.speedKmh) {
      const t = (speedKmh - a.speedKmh) / Math.max(1e-3, b.speedKmh - a.speedKmh);
      return a.maxLongG + (b.maxLongG - a.maxLongG) * t;
    }
  }
  return 0.08;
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
): { accelG: number; latUsageRatio: number } {
  const latMax = Math.max(0.45, lateralGripAtSpeed(model, speedKmh));
  const uy = clamp(absLatG / latMax, 0, 1);
  const p = model.tractionEllipseExp;
  const rem = Math.pow(Math.max(0, 1 - Math.pow(uy, p)), 1 / p);
  const tireTractionG = Math.max(0.4, model.steadyLatGripG * 0.72) * rem;
  const engineG = engineAccelAtSpeedG(model, speedKmh);
  // Mild physical tire slip-angle induced drag (~0.025 * |ay|, ~0.025g at 1g cornering)
  const inducedCornerDragG = 0.025 * Math.min(absLatG, latMax);
  const netEngineG = Math.max(0, engineG - inducedCornerDragG);
  return {
    accelG: Math.min(tireTractionG, netEngineG),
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
      effectivePowerWPerKg: 35,
      rollingDragMs2: 0.18,
      aeroDragCoeff: 0.0018,
      topSpeedKmh: 78,
      accelCurve: [
        { speedKmh: 25, maxLongG: 0.24, count: 0 },
        { speedKmh: 35, maxLongG: 0.21, count: 0 },
        { speedKmh: 45, maxLongG: 0.17, count: 0 },
        { speedKmh: 55, maxLongG: 0.13, count: 0 },
        { speedKmh: 65, maxLongG: 0.09, count: 0 },
        { speedKmh: 75, maxLongG: 0.05, count: 0 },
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

  // 3. Monotonic straight-line engine acceleration outer hull a_engine(v) (0.3s sustained, |latG| < 0.25)
  const bucketSize = 8;
  const minBin = 20;
  const maxBin = Math.max(44, Math.ceil(topSpeedKmh / bucketSize) * bucketSize);
  const rawCurve: AccelPoint[] = [];
  let steadyAccelSamples = 0;

  for (let sMin = minBin; sMin < maxBin; sMin += bucketSize) {
    const vals: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i].speedKmh;
      if (v >= sMin && v < sMin + bucketSize && Math.abs(susLatG[i]) < 0.25 && susLongG[i] > 0.015) {
        vals.push(susLongG[i]);
      }
    }
    vals.sort((a, b) => a - b);
    steadyAccelSamples += vals.length;
    const midV = sMin + bucketSize * 0.5;
    const fallback = Math.max(0.025, 0.28 * (1 - midV / (topSpeedKmh * 1.06)));
    const obs = vals.length >= 5 ? percentile(vals, 0.96) : fallback;
    rawCurve.push({
      speedKmh: midV,
      maxLongG: clamp(obs, 0.02, 0.58),
      count: vals.length,
    });
  }

  // Enforce physical monotonicity: acceleration in a fixed-gear kart cannot rise with speed
  // Sweep backward from top speed so high-speed drag bounds low-speed spikes cleanly,
  // while keeping genuinely strong low-speed thrust.
  const accelCurve = rawCurve.map((pt) => ({ ...pt }));
  for (let i = accelCurve.length - 2; i >= 0; i--) {
    if (accelCurve[i].count < 5 && accelCurve[i].maxLongG < accelCurve[i + 1].maxLongG) {
      accelCurve[i].maxLongG = accelCurve[i + 1].maxLongG;
    }
  }
  // Smooth & enforce non-increasing from low speed to top speed
  for (let i = 1; i < accelCurve.length; i++) {
    if (accelCurve[i].maxLongG > accelCurve[i - 1].maxLongG) {
      // Blend toward physically consistent envelope instead of letting a high-speed GPS spike dominate
      const avg = 0.5 * (accelCurve[i].maxLongG + accelCurve[i - 1].maxLongG);
      accelCurve[i - 1].maxLongG = Math.max(accelCurve[i - 1].maxLongG, avg);
      accelCurve[i].maxLongG = Math.min(accelCurve[i - 1].maxLongG, avg);
    }
  }

  // Estimate effective Power-to-Mass (W/kg) from mid-speed acceleration points: P/m ≈ v * (a + a_drag)
  const powerSamples: number[] = [];
  const rollingDragMs2 = 0.18; // ~0.018 rolling resistance coeff * g
  const aeroDragCoeff = 0.0016; // Cd*A / (2m) for outdoor kart + driver (~0.55 / 340)
  for (const pt of accelCurve) {
    if (pt.count >= 4 && pt.speedKmh >= 32 && pt.speedKmh <= topSpeedKmh * 0.92) {
      const vMs = pt.speedKmh / 3.6;
      const aNet = pt.maxLongG * G_ACCEL;
      const aDrag = rollingDragMs2 + aeroDragCoeff * vMs * vMs;
      powerSamples.push(vMs * (aNet + aDrag));
    }
  }
  powerSamples.sort((a, b) => a - b);
  const effectivePowerWPerKg =
    powerSamples.length >= 2 ? clamp(percentile(powerSamples, 0.75), 15, 160) : 36;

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

    if (samples[i].speedKmh >= 22 && (Math.abs(susLatG[i]) > 0.2 || Math.abs(susLatG[i - 1]) > 0.2)) {
      latJerks.push(Math.abs(susLatG[i] - susLatG[i - 1]) / dt);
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
    latJerks.length >= 10 ? clamp(percentile(latJerks, 0.96), 4.0, 10.5) : 6.5;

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
    rollingDragMs2,
    aeroDragCoeff,
    topSpeedKmh,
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
