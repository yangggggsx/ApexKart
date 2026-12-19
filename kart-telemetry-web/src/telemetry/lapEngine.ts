import type { LocalProjection, TrackModel, Station } from './trackModel';
import {
  AlignedPoint,
  CornerSegment,
  DriverState,
  LapData,
  ProcessedSample,
  StartFinishLine,
} from './types';

const MIN_LAP_SECONDS = 12;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Segment intersection between motion segment A(x1,y1)->B(x2,y2) and finish gate P1->P2.
 * Returns parameter u in [0, 1] along AB if crossed in forward direction, else null.
 */
function intersectGate(
  a: { x: number; y: number },
  b: { x: number; y: number },
  gate: StartFinishLine,
): number | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  // Require movement direction aligns positively with gate direction
  if (rx * gate.direction.dx + ry * gate.direction.dy <= 0) return null;

  const sx = gate.p2.x - gate.p1.x;
  const sy = gate.p2.y - gate.p1.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;

  const qpx = gate.p1.x - a.x;
  const qpy = gate.p1.y - a.y;
  const u = (qpx * sy - qpy * sx) / denom;
  const v = (qpx * ry - qpy * rx) / denom;

  if (u >= -1e-9 && u <= 1 + 1e-9 && v >= 0 && v <= 1) {
    return Math.max(0, Math.min(1, u));
  }
  return null;
}

/**
 * Build a StartFinishLine perpendicular to travel direction at a given sample index.
 */
export function buildGateAtIndex(
  samples: ProcessedSample[],
  idx: number,
  halfWidth = 14,
): StartFinishLine {
  const i0 = Math.max(0, idx - 2);
  const i1 = Math.min(samples.length - 1, idx + 2);
  let dx = samples[i1].x - samples[i0].x;
  let dy = samples[i1].y - samples[i0].y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const nx = -dy;
  const ny = dx;
  const cx = samples[idx].x;
  const cy = samples[idx].y;
  return {
    p1: { x: cx - nx * halfWidth, y: cy - ny * halfWidth },
    p2: { x: cx + nx * halfWidth, y: cy + ny * halfWidth },
    center: { x: cx, y: cy },
    direction: { dx, dy },
  };
}

/**
 * Build custom StartFinishLine from two user-clicked points on the track map.
 */
export function buildCustomGate(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  samples: ProcessedSample[],
): StartFinishLine {
  const cx = (p1.x + p2.x) * 0.5;
  const cy = (p1.y + p2.y) * 0.5;
  const gx = p2.x - p1.x;
  const gy = p2.y - p1.y;
  const glen = Math.hypot(gx, gy) || 1;
  // Candidate normal
  let dx = -gy / glen;
  let dy = gx / glen;

  // Pick direction matching closest moving sample's travel vector
  let bestDist = Infinity;
  let bestIdx = 0;
  for (let i = 1; i < samples.length - 1; i++) {
    if (samples[i].speedKmh < 15) continue;
    const d = Math.hypot(samples[i].x - cx, samples[i].y - cy);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx > 0 && bestIdx < samples.length - 1) {
    const vx = samples[bestIdx + 1].x - samples[bestIdx - 1].x;
    const vy = samples[bestIdx + 1].y - samples[bestIdx - 1].y;
    if (vx * dx + vy * dy < 0) {
      dx = -dx;
      dy = -dy;
    }
  }

  return {
    p1,
    p2,
    center: { x: cx, y: cy },
    direction: { dx, dy },
  };
}

/**
 * Automatically locate a reliable Start/Finish gate on the fastest straight segment where the track loops cleanly.
 */
export function detectStartFinishLine(
  samples: ProcessedSample[],
  sampleRateHz = 10,
): StartFinishLine {
  const moving = samples.filter((s) => s.speedKmh > 25);
  if (moving.length < 40) {
    return buildGateAtIndex(samples, Math.floor(samples.length / 4));
  }

  // Index motion segments by the cells they touch. Rank candidates by
  // actual forward crossings, including the last partial lap only if it crosses.
  const cell = (v: number) => Math.floor(v / 20);
  const cells = new Map<string, number[]>();
  for (let j = 1; j < samples.length; j++) {
    const a = samples[j - 1],
      b = samples[j];
    if (b.time - a.time > 1.5 / sampleRateHz) continue;
    for (let x = cell(Math.min(a.x, b.x)); x <= cell(Math.max(a.x, b.x)); x++) {
      for (let y = cell(Math.min(a.y, b.y)); y <= cell(Math.max(a.y, b.y)); y++) {
        const key = x + ',' + y;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key)!.push(j);
      }
    }
  }

  let bestScore = -Infinity;
  let mostReturns = 0;
  let bestIdx = moving[0].index;
  const searchLimit = Math.min(samples.length - 20, Math.floor(samples.length * 0.5));
  for (let i = 10; i < searchLimit; i++) {
    const s = samples[i];
    if (s.speedKmh < 30 || Math.abs(s.curvature) > 0.012) continue;
    const gate = buildGateAtIndex(samples, i);
    const visits: number[] = [];
    for (let x = cell(s.x - 14); x <= cell(s.x + 14); x++) {
      for (let y = cell(s.y - 14); y <= cell(s.y + 14); y++) {
        for (const j of cells.get(x + ',' + y) ?? []) {
          if (samples[j].time < s.time + MIN_LAP_SECONDS) continue;
          const u = intersectGate(samples[j - 1], samples[j], gate);
          if (u !== null) visits.push(lerp(samples[j - 1].time, samples[j].time, u));
        }
      }
    }
    let last = s.time;
    let returns = 0;
    for (const time of visits.sort((a, b) => a - b)) {
      if (time - last < MIN_LAP_SECONDS) continue;
      last = time;
      returns++;
    }
    if (!returns) continue;
    const score = s.speedKmh - Math.abs(s.curvature) * 1500;
    if (returns > mostReturns || (returns === mostReturns && score > bestScore)) {
      mostReturns = returns;
      bestScore = score;
      bestIdx = i;
    }
  }
  return buildGateAtIndex(samples, bestIdx, 14);
}

function interpolateSample(a: ProcessedSample, b: ProcessedSample, u: number): ProcessedSample {
  return {
    ...a,
    index: a.index,
    time: lerp(a.time, b.time, u),
    utcSeconds: lerp(a.utcSeconds, b.utcSeconds, u),
    lat: lerp(a.lat, b.lat, u),
    lon: lerp(a.lon, b.lon, u),
    x: lerp(a.x, b.x, u),
    y: lerp(a.y, b.y, u),
    speedMs: lerp(a.speedMs, b.speedMs, u),
    speedKmh: lerp(a.speedKmh, b.speedKmh, u),
    velocityKmh: lerp(a.velocityKmh, b.velocityKmh, u),
    longG: lerp(a.longG, b.longG, u),
    latG: lerp(a.latG, b.latG, u),
    curvature: lerp(a.curvature, b.curvature, u),
    radiusM: lerp(a.radiusM, b.radiusM, u),
    sessionDist: lerp(a.sessionDist, b.sessionDist, u),
    inferredThrottle: lerp(a.inferredThrottle, b.inferredThrottle, u),
    inferredBrake: lerp(a.inferredBrake, b.inferredBrake, u),
    height: lerp(a.height, b.height, u),
  };
}

/**
 * Split session into laps using sub-sample linear interpolation across the Start/Finish gate.
 */
export function splitLaps(
  samples: ProcessedSample[],
  gate: StartFinishLine,
  sampleRateHz = 10,
): LapData[] {
  const crossings: { idx: number; u: number; time: number; sample: ProcessedSample }[] = [];
  let lastCrossTime = -100;
  const gapLimit = 1.5 / sampleRateHz;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (b.time - a.time > gapLimit) continue;
    const u = intersectGate(a, b, gate);
    if (u !== null) {
      const tCross = lerp(a.time, b.time, u);
      // Debounce minimum 12 seconds per lap
      if (tCross - lastCrossTime >= MIN_LAP_SECONDS) {
        crossings.push({
          idx: i,
          u,
          time: tCross,
          sample: interpolateSample(a, b, u),
        });
        lastCrossTime = tCross;
      }
    }
  }

  const rawLaps: Omit<LapData, 'isValidFlyingLap'>[] = [];
  for (let k = 0; k < crossings.length - 1; k++) {
    const cStart = crossings[k];
    const cEnd = crossings[k + 1];
    const lapSamples: ProcessedSample[] = [
      cStart.sample,
      ...samples
        .slice(cStart.idx + 1, cEnd.idx + 1)
        .filter((s) => s.time > cStart.time && s.time < cEnd.time),
      cEnd.sample,
    ];
    if (lapSamples.length < 20) continue;

    let dist = 0;
    let maxSpeed = 0;
    let minSpeed = Infinity;
    let maxLatG = 0;
    let maxBrakeG = 0;
    let maxAccelG = 0;
    let coastingSec = 0;

    for (let i = 0; i < lapSamples.length; i++) {
      const s = lapSamples[i];
      if (i > 0) {
        dist += Math.hypot(s.x - lapSamples[i - 1].x, s.y - lapSamples[i - 1].y);
        const dt = Math.max(0, s.time - lapSamples[i - 1].time);
        if (s.driverState === 'coasting') coastingSec += dt;
      }
      if (s.speedKmh > maxSpeed) maxSpeed = s.speedKmh;
      if (s.speedKmh < minSpeed) minSpeed = s.speedKmh;
      if (Math.abs(s.latG) > maxLatG) maxLatG = Math.abs(s.latG);
      if (s.longG < -maxBrakeG) maxBrakeG = -s.longG;
      if (s.longG > maxAccelG) maxAccelG = s.longG;
    }

    const lapTime = cEnd.time - cStart.time;
    rawLaps.push({
      lapNumber: k + 1,
      startTime: cStart.time,
      endTime: cEnd.time,
      lapTime,
      distanceM: dist,
      maxSpeedKmh: maxSpeed,
      minSpeedKmh: minSpeed === Infinity ? 0 : minSpeed,
      avgSpeedKmh: dist > 0 && lapTime > 0 ? (dist / lapTime) * 3.6 : 0,
      maxLatG,
      maxBrakeG,
      maxAccelG,
      coastingSeconds: coastingSec,
      coastingRatio: lapTime > 0 ? coastingSec / lapTime : 0,
      samples: lapSamples,
    });
  }

  if (rawLaps.length === 0) return [];

  const uninterrupted = (lap: (typeof rawLaps)[number]) =>
    lap.samples.every((s, i, pts) => !i || s.time - pts[i - 1].time <= gapLimit);
  const candidates = rawLaps.filter((l) => uninterrupted(l) && l.minSpeedKmh >= 12);
  if (!candidates.length) return rawLaps.map((l) => ({ ...l, isValidFlyingLap: false }));

  // Median lap time to filter pit-in / yellow-flag outlier laps
  const sortedTimes = candidates.map((l) => l.lapTime).sort((a, b) => a - b);
  const medianTime = sortedTimes[Math.floor(sortedTimes.length / 2)];
  const sortedDists = candidates.map((l) => l.distanceM).sort((a, b) => a - b);
  const medianDist = sortedDists[Math.floor(sortedDists.length / 2)];

  return rawLaps.map((l) => ({
    ...l,
    isValidFlyingLap:
      uninterrupted(l) &&
      l.lapTime <= medianTime * 1.18 &&
      l.lapTime >= medianTime * 0.8 &&
      Math.abs(l.distanceM - medianDist) <= Math.max(40, medianDist * 0.12) &&
      l.minSpeedKmh >= 12,
  }));
}

interface RefPoint {
  s: number;
  x: number;
  y: number;
  time: number;
  speedKmh: number;
  longG: number;
  latG: number;
  curvature: number;
  throttle: number;
  brake: number;
  state: DriverState;
}

function buildArcLengthSeries(lap: LapData, stepM = 0.5): { totalS: number; grid: RefPoint[] } {
  const pts = lap.samples;
  const cumS = new Array<number>(pts.length).fill(0);
  for (let i = 1; i < pts.length; i++) {
    cumS[i] = cumS[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const totalS = cumS[cumS.length - 1];
  if (!Number.isFinite(totalS) || totalS < 1 || totalS > 30000)
    throw new Error('圈长不合理，请检查时间、坐标和起终点线。');
  const grid: RefPoint[] = [];

  let segIdx = 0;
  for (let i = 0; i <= Math.ceil(totalS / stepM); i++) {
    const s = Math.min(totalS, i * stepM);
    while (segIdx < cumS.length - 2 && cumS[segIdx + 1] < s) {
      segIdx++;
    }
    const s0 = cumS[segIdx];
    const s1 = cumS[segIdx + 1];
    const u = s1 > s0 ? Math.max(0, Math.min(1, (s - s0) / (s1 - s0))) : 0;
    const a = pts[segIdx];
    const b = pts[segIdx + 1];
    grid.push({
      s,
      x: lerp(a.x, b.x, u),
      y: lerp(a.y, b.y, u),
      time: lerp(a.time - lap.startTime, b.time - lap.startTime, u),
      speedKmh: lerp(a.speedKmh, b.speedKmh, u),
      longG: lerp(a.longG, b.longG, u),
      latG: lerp(a.latG, b.latG, u),
      curvature: lerp(a.curvature, b.curvature, u),
      throttle: lerp(a.inferredThrottle, b.inferredThrottle, u),
      brake: lerp(a.inferredBrake, b.inferredBrake, u),
      state: u < 0.5 ? a.driverState : b.driverState,
    });
  }
  grid[grid.length - 1].time = lap.lapTime;
  return { totalS, grid };
}

/**
 * Project a lap onto the reference lap's arc-length grid using monotonic local segment matching.
 */
type ProjectedPoint = Omit<RefPoint, 'time'> & {
  elapsedTime: number;
  lateralOffsetM: number;
  distance: number;
};
function projectLapOntoReference(lap: LapData, refGrid: Station[]): ProjectedPoint[] {
  const nRef = refGrid.length;
  const projected: ProjectedPoint[] = [];

  let cursor = 0;

  for (let i = 0; i < lap.samples.length; i++) {
    const p = lap.samples[i];
    // Search within forward window first to prevent cross-matching on close hairpins
    const searchStart = Math.max(0, cursor - 25);
    const searchEnd = Math.min(nRef - 2, cursor + 160);
    let bestIdx = cursor;
    let bestDistSq = Infinity;
    let bestU = 0;

    const searchRange = (from: number, to: number) => {
      for (let j = from; j <= to; j++) {
        const ax = refGrid[j].x;
        const ay = refGrid[j].y;
        const bx = refGrid[j + 1].x;
        const by = refGrid[j + 1].y;
        const vx = bx - ax;
        const vy = by - ay;
        const lenSq = vx * vx + vy * vy || 1e-6;
        const u = Math.max(0, Math.min(1, ((p.x - ax) * vx + (p.y - ay) * vy) / lenSq));
        const px = ax + u * vx;
        const py = ay + u * vy;
        const dSq = (p.x - px) ** 2 + (p.y - py) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = j;
          bestU = u;
        }
      }
    };

    searchRange(searchStart, searchEnd);
    if (bestDistSq > 225) {
      // Fallback global search if local window lost track
      searchRange(0, nRef - 2);
    }

    cursor = bestIdx;
    const a = refGrid[bestIdx];
    const b = refGrid[bestIdx + 1];
    const s = lerp(a.s, b.s, bestU);

    // Signed lateral offset relative to reference forward tangent (+ left, - right)
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const tLen = Math.hypot(tx, ty) || 1;
    const rx = lerp(a.x, b.x, bestU);
    const ry = lerp(a.y, b.y, bestU);
    const cross = (tx * (p.y - ry) - ty * (p.x - rx)) / tLen;

    projected.push({
      s,
      elapsedTime: p.time - lap.startTime,
      distance: p.sessionDist - lap.samples[0].sessionDist,
      curvature: p.curvature,
      x: p.x,
      y: p.y,
      speedKmh: p.speedKmh,
      longG: p.longG,
      latG: p.latG,
      throttle: p.inferredThrottle,
      brake: p.inferredBrake,
      state: p.driverState,
      lateralOffsetM: cross,
    });
  }

  // Both measured gate crossings are hard anchors. A projection onto an
  // adjacent branch must never move an endpoint beyond the timing gate.
  const endS = refGrid[nRef - 1].s;
  const eps = Math.min(0.001, endS / projected.length / 2);
  projected[0].s = 0;
  projected[0].elapsedTime = 0;
  for (let i = 1; i < projected.length - 1; i++) {
    const upper = endS - (projected.length - 1 - i) * eps;
    projected[i].s = Math.min(upper, Math.max(projected[i].s, projected[i - 1].s + eps));
  }
  projected[projected.length - 1].s = endS;
  projected[projected.length - 1].elapsedTime = lap.lapTime;

  // Resample onto exact refGrid s coordinates
  const resampled: typeof projected = [];
  let pIdx = 0;
  for (const r of refGrid) {
    while (pIdx < projected.length - 2 && projected[pIdx + 1].s < r.s) {
      pIdx++;
    }
    const p0 = projected[pIdx];
    const p1 = projected[Math.min(projected.length - 1, pIdx + 1)];
    const ds = p1.s - p0.s;
    const u = ds > 0 ? Math.max(0, Math.min(1, (r.s - p0.s) / ds)) : 0;
    resampled.push({
      s: r.s,
      elapsedTime: lerp(p0.elapsedTime, p1.elapsedTime, u),
      distance: lerp(p0.distance, p1.distance, u),
      curvature: lerp(p0.curvature, p1.curvature, u),
      x: lerp(p0.x, p1.x, u),
      y: lerp(p0.y, p1.y, u),
      speedKmh: lerp(p0.speedKmh, p1.speedKmh, u),
      longG: lerp(p0.longG, p1.longG, u),
      latG: lerp(p0.latG, p1.latG, u),
      throttle: lerp(p0.throttle, p1.throttle, u),
      brake: lerp(p0.brake, p1.brake, u),
      state: u < 0.5 ? p0.state : p1.state,
      lateralOffsetM: lerp(p0.lateralOffsetM, p1.lateralOffsetM, u),
    });
  }

  resampled[resampled.length - 1].elapsedTime = lap.lapTime;
  return resampled;
}

/**
 * Segment reference lap into corners using path curvature and compute Delta-T + Theoretical Best.
 */
export function alignAndSegmentLaps(
  laps: LapData[],
  referenceLapNumber: number,
  targetLapNumber: number,
  model?: TrackModel,
): {
  projectedPool: LocalProjection[];
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  theoreticalBestLapTime: number;
} {
  const refLap = laps.find((l) => l.lapNumber === referenceLapNumber) || laps[0];
  const targetLap = laps.find((l) => l.lapNumber === targetLapNumber) || refLap;

  // The local PB defines one geometry even when an external comparison
  // is selected. Each lap is interpolated exactly once onto that geometry.
  const validLaps = laps.filter((l) => l.isValidFlyingLap && l.sessionTag !== 'external_ref');
  if (!validLaps.length) throw new Error('缺少有效的本场飞行圈。');
  const pb = validLaps.reduce((a, b) => (a.lapTime <= b.lapTime ? a : b));
  const pbGrid = buildArcLengthSeries(pb, 0.5).grid;
  const refGrid = model?.centerline ?? pbGrid;
  const grids = new Map<number, ReturnType<typeof projectLapOntoReference>>();
  function gridFor(lap: LapData) {
    let grid = grids.get(lap.lapNumber);
    if (!grid) {
      grid =
        lap === pb && !model
          ? pbGrid.map((p) => ({ ...p, distance: p.s, elapsedTime: p.time, lateralOffsetM: 0 }))
          : projectLapOntoReference(lap, refGrid);
      grids.set(lap.lapNumber, grid);
    }
    return grid;
  }
  const refOnGrid = gridFor(refLap);
  const targetOnGrid = gridFor(targetLap);

  const alignedPoints: AlignedPoint[] = gridFor(pb).map((track, idx) => {
    const r = refOnGrid[idx];
    const t = targetOnGrid[idx];
    return {
      s: r.s,
      refTime: r.elapsedTime,
      refX: r.x,
      refY: r.y,
      refSpeedKmh: r.speedKmh,
      refLongG: r.longG,
      refLatG: r.latG,
      pbDistance: track.distance,
      trackCurvature: track.curvature,
      trackLatG: track.latG,
      trackSpeedKmh: track.speedKmh,
      refThrottle: r.throttle,
      refBrake: r.brake,
      refState: r.state,
      targetTime: t.elapsedTime,
      targetX: t.x,
      targetY: t.y,
      targetSpeedKmh: t.speedKmh,
      targetLongG: t.longG,
      targetLatG: t.latG,
      targetThrottle: t.throttle,
      targetBrake: t.brake,
      targetState: t.state,
      idealSpeedKmh: r.speedKmh,
      idealTime: r.elapsedTime,
      deltaT: t.elapsedTime - r.elapsedTime,
      speedDiffKmh: t.speedKmh - r.speedKmh,
      lateralOffsetM: t.lateralOffsetM - r.lateralOffsetM,
    };
  });

  // Segment corners using curvature threshold (~0.014 1/m corresponds to R <= 71m, typical kart corner)
  const curvThresh = 0.014;
  const rawBands: { startIdx: number; endIdx: number }[] = [];
  let inCorner = false;
  let startIdx = 0;

  for (let i = 0; i < alignedPoints.length; i++) {
    const active = Math.abs(alignedPoints[i].trackCurvature) > curvThresh;
    if (active && !inCorner) {
      inCorner = true;
      startIdx = i;
    } else if (!active && inCorner) {
      inCorner = false;
      rawBands.push({ startIdx, endIdx: i });
    }
  }
  if (inCorner) rawBands.push({ startIdx, endIdx: alignedPoints.length - 1 });

  // Merge adjacent bands separated by < 12 meters (chicanes / double-apex) and filter micro-ripples < 10m
  const mergedBands: { startIdx: number; endIdx: number }[] = [];
  for (const b of rawBands) {
    if (alignedPoints[b.endIdx].s - alignedPoints[b.startIdx].s < 8) continue;
    const prev = mergedBands[mergedBands.length - 1];
    if (prev && alignedPoints[b.startIdx].s - alignedPoints[prev.endIdx].s < 12) {
      prev.endIdx = b.endIdx;
    } else {
      mergedBands.push({ ...b });
    }
  }

  // Project all valid flying laps to compute Theoretical Best Lap across segments
  const projectedPool = validLaps.map((l) => ({
    lapNumber: l.lapNumber,
    grid: gridFor(l),
  }));

  // Expand corner entry/exit margins by ~10m to capture braking zone & exit pickup
  const padSteps = 20; // 20 * 0.5m = 10m
  const indexAt = (s: number) => (s === refGrid.at(-1)!.s ? refGrid.length - 1 : Math.round(s * 2));
  const bands = model
    ? model.turns.map((c) => ({
        startIdx: indexAt(c.entryS),
        endIdx: indexAt(c.exitS),
        eIdx: indexAt(c.entryS),
        xIdx: indexAt(c.exitS),
      }))
    : mergedBands.map((band, i) => {
        const prev = mergedBands[i - 1],
          next = mergedBands[i + 1];
        // Share a single boundary when neighbouring analysis margins would overlap.
        return {
          ...band,
          eIdx: Math.max(
            prev ? Math.floor((prev.endIdx + band.startIdx) / 2) : 0,
            band.startIdx - padSteps,
          ),
          xIdx: Math.min(
            next ? Math.floor((next.startIdx + band.endIdx) / 2) : alignedPoints.length - 1,
            band.endIdx + padSteps,
          ),
        };
      });
  const corners: CornerSegment[] = bands.map((band, idx) => {
    const { eIdx, xIdx } = band;
    const defined = model?.turns[idx];

    // Use the core PB minimum as an anchor. Compare minima on identical entry-to-exit intervals.
    let apexIdx = band.startIdx;
    let minRefSpd = Infinity;
    let targetMinSpd = Infinity;
    let posCurvCount = 0;
    let negCurvCount = 0;
    for (let i = band.startIdx; i <= band.endIdx; i++) {
      if (alignedPoints[i].trackSpeedKmh < alignedPoints[apexIdx].trackSpeedKmh) apexIdx = i;
      if (alignedPoints[i].trackCurvature > curvThresh) posCurvCount++;
      if (alignedPoints[i].trackCurvature < -curvThresh) negCurvCount++;
    }

    let direction: 'left' | 'right' | 'chicane' = 'left';
    if (posCurvCount > 4 && negCurvCount > 4) direction = 'chicane';
    else if (negCurvCount > posCurvCount) direction = 'right';

    apexIdx = defined ? indexAt(defined.apexS) : Math.max(eIdx + 1, Math.min(xIdx - 1, apexIdx));
    if (defined) direction = defined.direction;
    let targetMaxLatG = 0;
    let refMaxLatG = 0;
    let targetCoastingSec = 0;
    let refCoastingSec = 0;

    for (let i = eIdx; i <= xIdx; i++) {
      targetMinSpd = Math.min(targetMinSpd, alignedPoints[i].targetSpeedKmh);
      minRefSpd = Math.min(minRefSpd, alignedPoints[i].refSpeedKmh);
      const p = alignedPoints[i];
      if (Math.abs(p.targetLatG) > targetMaxLatG) targetMaxLatG = Math.abs(p.targetLatG);
      if (Math.abs(p.refLatG) > refMaxLatG) refMaxLatG = Math.abs(p.refLatG);
      if (i > eIdx) {
        const dtTarget = Math.max(0, p.targetTime - alignedPoints[i - 1].targetTime);
        const dtRef = Math.max(0, p.refTime - alignedPoints[i - 1].refTime);
        if (p.targetState === 'coasting') targetCoastingSec += dtTarget;
        if (p.refState === 'coasting') refCoastingSec += dtRef;
      }
    }

    // Detect braking initiation point (first index before apex where longG < -0.18g)
    const findBrakeStartS = (isTarget: boolean): number | null => {
      for (let i = Math.max(0, eIdx - 20); i < apexIdx; i++) {
        const g = isTarget ? alignedPoints[i].targetLongG : alignedPoints[i].refLongG;
        if (g < -0.18) return alignedPoints[i].s;
      }
      return null;
    };
    const refBrakeS = findBrakeStartS(false);
    const targetBrakeS = findBrakeStartS(true);
    const brakePointDiffM =
      refBrakeS !== null && targetBrakeS !== null ? targetBrakeS - refBrakeS : 0;

    // Detect exit throttle pickup (first index after apex where throttle >= 55%)
    const findThrottlePickupS = (isTarget: boolean): number | null => {
      for (let i = apexIdx; i <= Math.min(alignedPoints.length - 1, xIdx + 12); i++) {
        const thr = isTarget ? alignedPoints[i].targetThrottle : alignedPoints[i].refThrottle;
        if (thr >= 55) return alignedPoints[i].s;
      }
      return null;
    };
    const refThrS = findThrottlePickupS(false);
    const targetThrS = findThrottlePickupS(true);
    const throttlePickupDiffM = refThrS !== null && targetThrS !== null ? targetThrS - refThrS : 0;

    // Average lateral offset around apex (+/- 4m)
    const apexWinStart = Math.max(0, apexIdx - 8);
    const apexWinEnd = Math.min(alignedPoints.length - 1, apexIdx + 8);
    let latOffSum = 0;
    for (let i = apexWinStart; i <= apexWinEnd; i++) {
      latOffSum += alignedPoints[i].lateralOffsetM;
    }
    const apexLineOffsetM = latOffSum / (apexWinEnd - apexWinStart + 1);

    // Best segment time across valid laps
    let bestSegmentTime = Infinity;
    let bestSegmentLapNumber = refLap.lapNumber;
    for (const lp of projectedPool) {
      const segT = lp.grid[xIdx].elapsedTime - lp.grid[eIdx].elapsedTime;
      if (segT > 0 && segT < bestSegmentTime) {
        bestSegmentTime = segT;
        bestSegmentLapNumber = lp.lapNumber;
      }
    }

    return {
      id: `T${idx + 1}`,
      name:
        defined?.name ??
        `T${idx + 1} ${direction === 'left' ? '左弯' : direction === 'right' ? '右弯' : 'S弯'}`,
      direction,
      entryS: alignedPoints[eIdx].s,
      apexS: alignedPoints[apexIdx].s,
      exitS: alignedPoints[xIdx].s,
      deltaSeconds: alignedPoints[xIdx].deltaT - alignedPoints[eIdx].deltaT,
      refMinSpeedKmh: minRefSpd,
      targetMinSpeedKmh: targetMinSpd,
      refEntrySpeedKmh: alignedPoints[eIdx].refSpeedKmh,
      targetEntrySpeedKmh: alignedPoints[eIdx].targetSpeedKmh,
      refExitSpeedKmh: alignedPoints[xIdx].refSpeedKmh,
      targetExitSpeedKmh: alignedPoints[xIdx].targetSpeedKmh,
      brakePointDiffM,
      throttlePickupDiffM,
      apexLineOffsetM,
      targetCoastingSeconds: targetCoastingSec,
      refCoastingSeconds: refCoastingSec,
      targetMaxLatG,
      refMaxLatG,
      bestSegmentTime,
      bestSegmentLapNumber,
      idealMinSpeedKmh: minRefSpd,
      idealExitSpeedKmh: alignedPoints[xIdx].refSpeedKmh,
      physicsPotentialSec: 0,
      gripUtilizationPct: 0,
      brakeUtilizationPct: 0,
      lineAsymmetryRatio: 1,
      paceRating: 'good',
    };
  });

  // Compute Theoretical Best Lap by partitioning [0, totalS] at corner midpoints/boundaries
  let theoreticalBestLapTime = 0;
  const boundaries: number[] = [0];
  for (const { eIdx, xIdx } of bands) {
    if (eIdx > boundaries[boundaries.length - 1] + 4) boundaries.push(eIdx);
    if (xIdx > boundaries[boundaries.length - 1] + 4) boundaries.push(xIdx);
  }
  if (alignedPoints.length - 1 > boundaries[boundaries.length - 1]) {
    boundaries.push(alignedPoints.length - 1);
  }

  for (let b = 0; b < boundaries.length - 1; b++) {
    const i0 = boundaries[b];
    const i1 = boundaries[b + 1];
    let bestSplit = Infinity;
    for (const lp of projectedPool) {
      const dt = lp.grid[i1].elapsedTime - lp.grid[i0].elapsedTime;
      if (dt > 0 && dt < bestSplit) bestSplit = dt;
    }
    theoreticalBestLapTime += Number.isFinite(bestSplit) ? bestSplit : 0;
  }

  return {
    projectedPool,
    alignedPoints,
    corners,
    theoreticalBestLapTime: theoreticalBestLapTime > 0 ? theoreticalBestLapTime : refLap.lapTime,
  };
}
