import { DriverState, ParsedLog, ProcessedSample } from './types';

const G_ACCEL = 9.80665;
const EARTH_RADIUS = 6378137;

/**
 * 5-point quadratic Savitzky-Golay smoothing filter (zero-phase, preserves peaks).
 */
function smoothSG5(arr: number[]): number[] {
  const n = arr.length;
  if (n < 5) return arr.slice();
  const out = new Array<number>(n);
  out[0] = arr[0];
  out[1] = (arr[0] + arr[1] + arr[2]) / 3;
  for (let i = 2; i < n - 2; i++) {
    out[i] =
      (-3 * arr[i - 2] + 12 * arr[i - 1] + 17 * arr[i] + 12 * arr[i + 1] - 3 * arr[i + 2]) / 35;
  }
  out[n - 2] = (arr[n - 3] + arr[n - 2] + arr[n - 1]) / 3;
  out[n - 1] = arr[n - 1];
  return out;
}

/**
 * 5-point Savitzky-Golay first derivative with non-uniform time support via local central diff.
 */
function derivativeRespectToTime(values: number[], times: number[]): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(0);
  if (n < 3) return out;

  out[0] = (values[1] - values[0]) / Math.max(times[1] - times[0], 1e-3);
  out[n - 1] = (values[n - 1] - values[n - 2]) / Math.max(times[n - 1] - times[n - 2], 1e-3);

  for (let i = 1; i < n - 1; i++) {
    if (i >= 2 && i <= n - 3) {
      const dtAvg = (times[i + 2] - times[i - 2]) / 4;
      if (dtAvg > 0.005 && dtAvg < 1.0) {
        out[i] =
          (-2 * values[i - 2] - values[i - 1] + values[i + 1] + 2 * values[i + 2]) / (10 * dtAvg);
        continue;
      }
    }
    const dt = times[i + 1] - times[i - 1];
    out[i] = dt > 1e-3 ? (values[i + 1] - values[i - 1]) / dt : 0;
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

/**
 * Edge-preserving rolling median filter: rejects 0.1-0.2s GPS Doppler ripples
 * without smearing sharp braking onset or full-throttle corner-exit snaps.
 */
function medianFilter(arr: number[], halfWin: number): number[] {
  const n = arr.length;
  if (n === 0 || halfWin <= 0) return arr.slice();
  const out = new Array<number>(n);
  const buf: number[] = [];
  for (let i = 0; i < n; i++) {
    buf.length = 0;
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    for (let j = lo; j <= hi; j++) buf.push(arr[j]);
    buf.sort((a, b) => a - b);
    out[i] = buf[buf.length >> 1];
  }
  return out;
}

export interface PhysicsResult {
  originLat: number;
  originLon: number;
  samples: ProcessedSample[];
  accelEnvelope: { speedKmh: number; maxLongG: number }[];
}

export function buildAccelEnvelope(speedKmh: number[], longG: number[], latG: number[]) {
  const maxSessionSpeed = Math.max(
    40,
    percentile(
      [...speedKmh].sort((a, b) => a - b),
      0.99,
    ),
  );
  const bucketSize = 10;
  const accelEnvelope: { speedKmh: number; maxLongG: number; count: number }[] = [];
  for (let sMin = 20; sMin <= Math.ceil(maxSessionSpeed / 10) * 10; sMin += bucketSize) {
    const bucketAccels = longG
      .filter(
        (_, idx) =>
          speedKmh[idx] >= sMin &&
          speedKmh[idx] < sMin + bucketSize &&
          longG[idx] > 0.02 &&
          Math.abs(latG[idx]) < 0.3,
      )
      .sort((a, b) => a - b);
    // Physical fallback curve for 4-stroke outdoor karting (~0.32g low speed -> ~0.05g near top speed)
    const fallback = Math.max(0.05, 0.34 * (1 - sMin / (maxSessionSpeed * 1.12)));
    const observed = bucketAccels.length >= 5 ? percentile(bucketAccels, 0.95) : fallback;
    accelEnvelope.push({
      speedKmh: sMin + bucketSize * 0.5,
      count: bucketAccels.length,
      maxLongG: Math.max(0.05, observed),
    });
  }

  return accelEnvelope;
}

export function processSessionPhysics(
  log: ParsedLog,
  origin?: { originLat: number; originLon: number },
): PhysicsResult {
  const raw = log.samples;
  const n = raw.length;

  // Compute median origin to avoid outlier drift
  const lats = raw.map((s) => s.lat).sort((a, b) => a - b);
  const lons = raw.map((s) => s.lon).sort((a, b) => a - b);
  const originLat = origin?.originLat ?? lats[Math.floor(n / 2)];
  const originLon = origin?.originLon ?? lons[Math.floor(n / 2)];
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const degToRad = Math.PI / 180;

  const rawX = new Array<number>(n);
  const rawY = new Array<number>(n);
  const times = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    rawX[i] = (raw[i].lon - originLon) * degToRad * EARTH_RADIUS * cosLat;
    rawY[i] = (raw[i].lat - originLat) * degToRad * EARTH_RADIUS;
    times[i] = raw[i].time;
  }

  // Smooth coordinates slightly (double pass SG5 works cleanly on 10Hz)
  const x = smoothSG5(smoothSG5(rawX));
  const y = smoothSG5(smoothSG5(rawY));

  const vxPos = derivativeRespectToTime(x, times);
  const vyPos = derivativeRespectToTime(y, times);

  // Use Doppler velocity if available and finite; otherwise derive from position
  const rawSpeedMs = raw.map((s, i) =>
    Number.isFinite(s.velocityKmh) && s.velocityKmh >= 0
      ? s.velocityKmh / 3.6
      : Math.hypot(vxPos[i], vyPos[i]),
  );
  const speedMs = smoothSG5(rawSpeedMs).map((v) => Math.max(0, v));
  const speedKmh = speedMs.map((v) => v * 3.6);

  // Longitudinal acceleration (m/s^2 -> g)
  const dvdt = derivativeRespectToTime(speedMs, times);
  const longG = smoothSG5(dvdt.map((a) => a / G_ACCEL));

  // Path derivatives for curvature & lateral G
  const dx = smoothSG5(derivativeRespectToTime(x, times));
  const dy = smoothSG5(derivativeRespectToTime(y, times));
  const ddx = derivativeRespectToTime(dx, times);
  const ddy = derivativeRespectToTime(dy, times);

  const curvature = new Array<number>(n).fill(0);
  const rawLatG = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const vSq = dx[i] * dx[i] + dy[i] * dy[i];
    const vNorm = Math.sqrt(vSq);
    if (vNorm < 2.2 || speedMs[i] < 2.2) {
      curvature[i] = 0;
      rawLatG[i] = 0;
      continue;
    }
    // Signed curvature: positive = counter-clockwise (left turn), negative = clockwise (right turn)
    const cross = dx[i] * ddy[i] - dy[i] * ddx[i];
    const kSigned = cross / Math.pow(vSq, 1.5);
    // Clamp extreme GPS spike curvature to physically plausible karting turn radius >= 2.5m
    const clampedK = Math.max(-0.4, Math.min(0.4, kSigned));
    curvature[i] = clampedK;
    rawLatG[i] = (speedMs[i] * speedMs[i] * clampedK) / G_ACCEL;
  }

  const latG = smoothSG5(rawLatG).map((g) => Math.max(-2.5, Math.min(2.5, g)));

  // Cumulative distance
  const sessionDist = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    sessionDist[i] = sessionDist[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
  }

  // Build 4-stroke kart speed-bucketed acceleration envelope + peak brake G
  const sortedSpeeds = [...speedKmh].sort((a, b) => a - b);
  const maxSessionSpeed = Math.max(40, percentile(sortedSpeeds, 0.99));

  const negGs = longG
    .filter((g) => g < -0.15)
    .map((g) => -g)
    .sort((a, b) => a - b);
  const maxBrakeG = Math.max(0.55, percentile(negGs, 0.97));

  const accelEnvelope = buildAccelEnvelope(speedKmh, longG, latG);

  const lookupMaxAccelAtSpeed = (spdKmh: number): number => {
    if (accelEnvelope.length === 0) return 0.25;
    if (spdKmh <= accelEnvelope[0].speedKmh) return accelEnvelope[0].maxLongG;
    const last = accelEnvelope[accelEnvelope.length - 1];
    if (spdKmh >= last.speedKmh) return last.maxLongG;
    for (let i = 0; i < accelEnvelope.length - 1; i++) {
      const a = accelEnvelope[i];
      const b = accelEnvelope[i + 1];
      if (spdKmh >= a.speedKmh && spdKmh <= b.speedKmh) {
        const t = (spdKmh - a.speedKmh) / (b.speedKmh - a.speedKmh);
        return a.maxLongG + t * (b.maxLongG - a.maxLongG);
      }
    }
    return 0.2;
  };

  // Infer Throttle / Brake / Coasting / Scrub using scrub-compensated longitudinal force balance:
  //   ax_measured = a_engine(v)*u_throttle - a_coast0(v) - a_scrub(latG) - a_brake
  // This ensures high-G turning friction bleed (solid rear axle / tire slip drag) is NOT
  // misclassified as lifting off the throttle or touching the brakes.
  const absLatSorted = latG.map((g) => Math.abs(g)).sort((a, b) => a - b);
  const latRef = Math.max(0.85, percentile(absLatSorted, 0.98));

  const dts: number[] = [];
  for (let i = 1; i < n; i++) {
    const dt = times[i] - times[i - 1];
    if (dt > 0.005 && dt < 0.5) dts.push(dt);
  }
  dts.sort((a, b) => a - b);
  const dtMed = dts.length > 0 ? percentile(dts, 0.5) : 0.1;
  const sampleRateHz = Math.max(5, Math.min(50, 1 / Math.max(0.01, dtMed)));

  const rawThrottle = new Array<number>(n).fill(0);
  const rawBrake = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const vKmh = speedKmh[i];
    const ax = longG[i];
    const ay = Math.abs(latG[i]);
    const maxAccelAtV = lookupMaxAccelAtSpeed(vKmh);

    if (vKmh < 10) continue;

    // Straight-line coasting drag (rolling + aero + off-throttle engine drag, positive magnitude in g)
    const vRatio = Math.min(1.1, vKmh / maxSessionSpeed);
    const aCoast0 = 0.032 + 0.052 * vRatio * vRatio;
    // Cornering induced drag (tire slip-angle + solid-rear-axle differential scrub, positive magnitude in g)
    const uLat = Math.min(1.3, ay / latRef);
    const aScrub = 0.145 * Math.pow(uLat, 2.2);
    // Expected net longG when coasting (0% throttle, 0% brake) while cornering at ay
    const aCoastTotal = -aCoast0 - aScrub;

    if (ax < aCoastTotal - 0.085) {
      // Active braking strictly beyond natural aero + cornering friction drag
      const brakeG = aCoastTotal - ax;
      const effMaxBrake = Math.max(0.35, maxBrakeG - aCoast0);
      rawBrake[i] = Math.min(100, Math.max(0, Math.round((brakeG / effMaxBrake) * 100)));
      rawThrottle[i] = 0;
    } else {
      // Scrub-compensated throttle demand: denominator (maxAccelAtV + aCoast0) prevents GPS noise amplification at top speed
      let u = (ax - aCoastTotal) / Math.max(0.08, maxAccelAtV + aCoast0);
      if (vKmh >= maxSessionSpeed * 0.9 && ax > aCoastTotal + 0.02) {
        u = Math.max(u, 0.95);
      }
      // Realistic kart pedal shaping: lock flat-out plateau (>=72% demand -> 100%) & clean lift deadzone (<=14% -> 0%)
      if (u >= 0.72) {
        rawThrottle[i] = 100;
      } else if (u <= 0.14) {
        rawThrottle[i] = 0;
      } else {
        rawThrottle[i] = Math.round(((u - 0.14) / (0.72 - 0.14)) * 100);
      }
      rawBrake[i] = 0;
    }
  }

  // Edge-preserving temporal median filter (~0.35s span) removes isolated GPS ripple jitter while keeping crisp pedal transitions
  const medHalfWin = Math.max(1, Math.min(3, Math.round(0.18 * sampleRateHz)));
  const cleanThrottle = medianFilter(rawThrottle, medHalfWin);
  const cleanBrake = medianFilter(rawBrake, medHalfWin);

  const samples: ProcessedSample[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const vKmh = speedKmh[i];
    const ax = longG[i];
    const ay = Math.abs(latG[i]);

    let inferredThrottle = 0;
    let inferredBrake = 0;
    let driverState: DriverState = 'cruise';

    if (vKmh < 10) {
      driverState = 'cruise';
    } else if (cleanBrake[i] >= 8) {
      inferredBrake = cleanBrake[i];
      inferredThrottle = 0;
      driverState = 'braking';
    } else if (cleanThrottle[i] >= 25) {
      inferredThrottle = cleanThrottle[i];
      inferredBrake = 0;
      // Foot is on throttle, but high lateral cornering friction is actively scrubbing speed
      driverState = ay >= 0.72 && ax < -0.045 ? 'scrub' : 'throttle';
    } else {
      inferredThrottle = 0;
      inferredBrake = 0;
      driverState = 'coasting';
    }

    samples[i] = {
      ...raw[i],
      index: i,
      x: x[i],
      y: y[i],
      speedMs: speedMs[i],
      speedKmh: vKmh,
      longG: ax,
      latG: latG[i],
      curvature: curvature[i],
      radiusM: Math.abs(curvature[i]) > 1e-4 ? Math.min(9999, 1 / Math.abs(curvature[i])) : 9999,
      sessionDist: sessionDist[i],
      inferredThrottle,
      inferredBrake,
      driverState,
    };
  }

  return {
    originLat,
    originLon,
    samples,
    accelEnvelope,
  };
}
