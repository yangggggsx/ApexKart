import { makeTrack, trackFit, validateTrack, type TrackModel } from './trackModel';
import { reviewSession, modelEvidence } from './raceReview';
import { generateCoachingInsights } from './coachEngine';
import {
  alignAndSegmentLaps,
  buildCustomGate,
  detectStartFinishLine,
  splitLaps,
} from './lapEngine';
import { processSessionPhysics } from './physics';
import { estimateSessionLimits, solvePhysicsLimitLap } from './physicsLimitSolver';
import {
  solveFullLapOptimalLineCore,
  type FullLapOptimalLine,
} from './fullLapLineSolver';
import {
  AlignedPoint,
  CornerSegment,
  DriverState,
  LapData,
  ParseOptions,
  ProcessedSample,
  SessionAnalytics,
  SIM_LAP_NUMBER,
  StartFinishLine,
} from './types';
import { parseTelemetryFile } from './vboParser';

export interface AnalysisConfig {
  track?: TrackModel;
  fileName: string;
  fileText: string;
  parseOptions: ParseOptions;
  externalRefFile?: { fileName: string; fileText: string; parseOptions?: ParseOptions } | null;
  customGatePoints?: { p1: { x: number; y: number }; p2: { x: number; y: number } } | null;
  referenceLapNumber?: number | null;
  targetLapNumber?: number | null;
}

export class NoValidLapError extends Error {
  constructor(
    public samples: ProcessedSample[],
    warnings: string[],
  ) {
    super(
      [
        '未找到有效完整圈。需要同向两次过线、有效速度和连续采样。请检查数据或在下图重新画线。',
        ...warnings,
      ].join(' '),
    );
  }
}

// Compare positions at equal fractions of lap distance. A common gate alone
// cannot distinguish different layouts sharing the same start straight.
function trackResidual(a: LapData, b: LapData): number {
  const points = (lap: LapData) => {
    const pts = lap.samples;
    let j = 0;
    return Array.from({ length: 101 }, (_, i) => {
      const s = pts[0].sessionDist + (lap.distanceM * i) / 100;
      while (j + 2 < pts.length && pts[j + 1].sessionDist < s) j++;
      const p = pts[j],
        q = pts[j + 1];
      const u = (s - p.sessionDist) / (q.sessionDist - p.sessionDist || 1);
      return { x: p.x + u * (q.x - p.x), y: p.y + u * (q.y - p.y) };
    });
  };
  const other = points(b);
  return points(a)
    .map((p, i) => Math.hypot(p.x - other[i].x, p.y - other[i].y))
    .sort((x, y) => x - y)[95];
}

const G_ACCEL = 9.80665;

function buildSimulatedLapAndGrid(
  aligned: AlignedPoint[],
  pbGrid: { x: number; y: number }[],
  lapTime: number,
  brakeLimitG: number,
  accelEnvelope: { speedKmh: number; maxLongG: number }[],
  fullLapLine?: FullLapOptimalLine | null,
) {
  const n = aligned.length;
  const maxSpd = Math.max(40, ...aligned.map((p) => p.idealSpeedKmh));
  const lookupAccel = (spd: number) => {
    if (!accelEnvelope.length) return 0.25;
    if (spd <= accelEnvelope[0].speedKmh) return accelEnvelope[0].maxLongG;
    const last = accelEnvelope[accelEnvelope.length - 1];
    if (spd >= last.speedKmh) return last.maxLongG;
    for (let i = 0; i < accelEnvelope.length - 1; i++) {
      const a = accelEnvelope[i],
        b = accelEnvelope[i + 1];
      if (spd >= a.speedKmh && spd <= b.speedKmh) {
        return a.maxLongG + ((spd - a.speedKmh) / (b.speedKmh - a.speedKmh)) * (b.maxLongG - a.maxLongG);
      }
    }
    return 0.2;
  };

  let minSpeed = Infinity;
  let maxSpeed = 0;
  let maxLatG = 0;
  let maxBrakeG = 0;
  let maxAccelG = 0;

  const useFullLap = fullLapLine && fullLapLine.points.length === n;

  const grid = aligned.map((p, i) => {
    if (useFullLap) {
      const fp = fullLapLine.points[i];
      if (fp.speedKmh < minSpeed) minSpeed = fp.speedKmh;
      if (fp.speedKmh > maxSpeed) maxSpeed = fp.speedKmh;
      if (Math.abs(fp.latG) > maxLatG) maxLatG = Math.abs(fp.latG);
      if (fp.longG < -maxBrakeG) maxBrakeG = -fp.longG;
      if (fp.longG > maxAccelG) maxAccelG = fp.longG;
      return {
        time: fp.t,
        x: fp.x,
        y: fp.y,
        speedKmh: fp.speedKmh,
        longG: fp.longG,
        latG: fp.latG,
        throttle: fp.throttle,
        brake: fp.brake,
        state: fp.state,
      };
    }

    const v = p.idealSpeedKmh / 3.6;
    const prev = aligned[Math.max(0, i - 1)];
    const next = aligned[Math.min(n - 1, i + 1)];
    const ds = Math.max(0.25, next.pbDistance - prev.pbDistance);
    const vPrev = prev.idealSpeedKmh / 3.6;
    const vNext = next.idealSpeedKmh / 3.6;
    const longG = Math.max(-2.0, Math.min(1.5, (vNext * vNext - vPrev * vPrev) / (2 * ds * G_ACCEL)));
    const latG = Math.max(-2.5, Math.min(2.5, (v * v * p.trackCurvature) / G_ACCEL));

    let throttle = 0;
    let brake = 0;
    let state: DriverState = 'cruise';
    if (longG < -0.14) {
      brake = Math.min(100, Math.round((Math.abs(longG) / Math.max(0.45, brakeLimitG)) * 100));
      state = 'braking';
    } else if (longG > 0.03 || p.idealSpeedKmh >= maxSpd * 0.93) {
      const env = Math.max(0.05, lookupAccel(p.idealSpeedKmh));
      throttle =
        p.idealSpeedKmh >= maxSpd * 0.93
          ? 100
          : Math.min(100, Math.max(25, Math.round((longG / env) * 100)));
      state = 'throttle';
    } else {
      throttle = 50;
      state = 'cruise';
    }

    if (p.idealSpeedKmh < minSpeed) minSpeed = p.idealSpeedKmh;
    if (p.idealSpeedKmh > maxSpeed) maxSpeed = p.idealSpeedKmh;
    if (Math.abs(latG) > maxLatG) maxLatG = Math.abs(latG);
    if (longG < -maxBrakeG) maxBrakeG = -longG;
    if (longG > maxAccelG) maxAccelG = longG;

    return {
      time: p.idealTime,
      x: pbGrid[i]?.x ?? p.refX,
      y: pbGrid[i]?.y ?? p.refY,
      speedKmh: p.idealSpeedKmh,
      longG,
      latG,
      throttle,
      brake,
      state,
    };
  });

  const distanceM = useFullLap ? fullLapLine.totalDistanceM : aligned.at(-1)?.s ?? 0;
  const simulatedLap: LapData = {
    lapNumber: SIM_LAP_NUMBER,
    sessionTag: 'simulated',
    startTime: 0,
    endTime: lapTime,
    lapTime,
    distanceM,
    maxSpeedKmh: maxSpeed,
    minSpeedKmh: Number.isFinite(minSpeed) ? minSpeed : 0,
    avgSpeedKmh: distanceM > 0 && lapTime > 0 ? (distanceM / lapTime) * 3.6 : 0,
    maxLatG,
    maxBrakeG,
    maxAccelG,
    coastingSeconds: 0,
    coastingRatio: 0,
    isValidFlyingLap: false,
    samples: [],
  };

  return { simulatedLap, simGrid: grid };
}

function recomputeCornersForAligned(corners: CornerSegment[], points: AlignedPoint[]): CornerSegment[] {
  return corners.map((c) => {
    const slice = points.filter((p) => p.s >= c.entryS && p.s <= c.exitS);
    if (slice.length < 2) return c;
    const first = slice[0];
    const last = slice[slice.length - 1];
    let refMin = Infinity;
    let targetMin = Infinity;
    let refMaxLat = 0;
    let targetMaxLat = 0;
    let refCoast = 0;
    let targetCoast = 0;
    for (let i = 0; i < slice.length; i++) {
      const p = slice[i];
      if (p.refSpeedKmh < refMin) refMin = p.refSpeedKmh;
      if (p.targetSpeedKmh < targetMin) targetMin = p.targetSpeedKmh;
      if (Math.abs(p.refLatG) > refMaxLat) refMaxLat = Math.abs(p.refLatG);
      if (Math.abs(p.targetLatG) > targetMaxLat) targetMaxLat = Math.abs(p.targetLatG);
      if (i > 0) {
        if (p.refState === 'coasting') refCoast += Math.max(0, p.refTime - slice[i - 1].refTime);
        if (p.targetState === 'coasting')
          targetCoast += Math.max(0, p.targetTime - slice[i - 1].targetTime);
      }
    }
    return {
      ...c,
      deltaSeconds: last.deltaT - first.deltaT,
      refMinSpeedKmh: refMin,
      targetMinSpeedKmh: targetMin,
      refEntrySpeedKmh: first.refSpeedKmh,
      targetEntrySpeedKmh: first.targetSpeedKmh,
      refExitSpeedKmh: last.refSpeedKmh,
      targetExitSpeedKmh: last.targetSpeedKmh,
      refMaxLatG: refMaxLat,
      targetMaxLatG: targetMaxLat,
      refCoastingSeconds: refCoast,
      targetCoastingSeconds: targetCoast,
    };
  });
}

export function runFullAnalysis(config: AnalysisConfig): SessionAnalytics {
  const parsed = parseTelemetryFile(config.fileText, config.fileName, config.parseOptions);
  if (config.track) validateTrack(config.track);
  const physics = processSessionPhysics(parsed, config.track);
  const quality = parsed.quality;
  if (
    physics.samples[physics.samples.length - 1].sessionDist < 1 ||
    !physics.samples.some((p) => p.speedKmh >= 12)
  ) {
    throw new Error('轨迹静止或速度过低，无法计算飞行圈。');
  }

  const gate: StartFinishLine =
    config.track?.gate ??
    (config.customGatePoints
      ? buildCustomGate(config.customGatePoints.p1, config.customGatePoints.p2, physics.samples)
      : detectStartFinishLine(physics.samples, parsed.sampleRateHz));

  const currentLaps: LapData[] = splitLaps(physics.samples, gate, parsed.sampleRateHz).map((l) => ({
    ...l,
    sessionTag: 'current',
  }));

  const currentPool = currentLaps.filter((l) => l.isValidFlyingLap);
  if (!currentPool.length && config.track)
    throw new Error('没有通过模板计时线的有效圈。请核对赛道、行驶方向，或恢复自动识别。');
  if (!currentPool.length) throw new NoValidLapError(physics.samples, quality.warnings);
  const fastestCurrent = currentPool.reduce((a, b) => (a.lapTime <= b.lapTime ? a : b));

  const trackResidualM = config.track ? trackFit(config.track, fastestCurrent) : null;
  let externalBestLap: LapData | null = null;
  let externalResidualM: number | null = null;
  if (config.externalRefFile) {
    try {
      const { fileName, fileText } = config.externalRefFile;
      const ext = parseTelemetryFile(
        fileText,
        fileName,
        config.externalRefFile.parseOptions ?? config.parseOptions,
      );
      const extPhysics = processSessionPhysics(ext, physics);
      const candidates = splitLaps(extPhysics.samples, gate, ext.sampleRateHz)
        .filter(
          (l) => l.isValidFlyingLap && Math.abs(l.distanceM / fastestCurrent.distanceM - 1) <= 0.08,
        )
        .sort((a, b) => a.lapTime - b.lapTime);
      for (const lap of candidates) {
        const residual = trackResidual(fastestCurrent, lap);
        if (residual > 15) continue;
        externalBestLap = { ...lap, lapNumber: 0, sessionTag: 'external_ref' };
        externalResidualM = residual;
        quality.warnings.push(...ext.quality.warnings.map((w) => '外部基准 · ' + w));
        break;
      }
      if (!externalBestLap) quality.warnings.push('外部基准未匹配同向、同布局的有效圈，已忽略。');
    } catch (error) {
      quality.warnings.push(
        '外部基准已忽略。' + (error instanceof Error ? error.message : '解析失败'),
      );
    }
  }
  const allLaps = externalBestLap ? [externalBestLap, ...currentLaps] : currentLaps;

  const refIsSim = config.referenceLapNumber === SIM_LAP_NUMBER;
  const targetIsSim = config.targetLapNumber === SIM_LAP_NUMBER;

  // Default reference: external session best if loaded, else fastest lap in current session
  const realRefLapNum =
    !refIsSim &&
    config.referenceLapNumber !== null &&
    config.referenceLapNumber !== undefined &&
    allLaps.some((l) => l.isValidFlyingLap && l.lapNumber === config.referenceLapNumber)
      ? config.referenceLapNumber
      : externalBestLap
        ? 0
        : fastestCurrent.lapNumber;

  const defaultTarget = externalBestLap
    ? fastestCurrent.lapNumber
    : (currentPool.filter((l) => l.lapNumber !== realRefLapNum).sort((a, b) => a.lapTime - b.lapTime)[0]
        ?.lapNumber ?? fastestCurrent.lapNumber);

  const realTargetLapNum =
    !targetIsSim &&
    config.targetLapNumber !== null &&
    config.targetLapNumber !== undefined &&
    currentPool.some((l) => l.lapNumber === config.targetLapNumber)
      ? config.targetLapNumber
      : refIsSim
        ? fastestCurrent.lapNumber
        : defaultTarget;

  const refLapNum = refIsSim ? SIM_LAP_NUMBER : realRefLapNum;
  const targetLapNum = targetIsSim ? SIM_LAP_NUMBER : realTargetLapNum;

  const {
    alignedPoints: rawAligned,
    corners: rawCorners,
    projectedPool,
    theoreticalBestLapTime,
  } = alignAndSegmentLaps(allLaps, realRefLapNum, realTargetLapNum, config.track);

  // Rigorous Vehicle Dynamics identification + Friction-Ellipse QSS physics solver
  const validSamples = currentPool.flatMap((l) => l.samples);
  const limits = estimateSessionLimits(validSamples);
  const vehicleModel = limits.vehicleModel;
  const accelEnvelope = vehicleModel.accelCurve;

  const pbProj =
    projectedPool.find((p) => p.lapNumber === fastestCurrent.lapNumber)?.grid ??
    projectedPool[0].grid;

  const solvedPb = solvePhysicsLimitLap({
    alignedPoints: rawAligned,
    corners: rawCorners,
    accelEnvelope,
    ...limits,
  });

  // Solve ONE unified 360° optimal racing line strictly inside this session's pure GPS inner/outer envelope,
  // running the exact same first-principles ODE (solveUnifiedKartDynamics) for Workbench AND AI Coach!
  const fullLapLine = solveFullLapOptimalLineCore({
    aligned: solvedPb.alignedPoints,
    pbSpine: pbProj,
    validLaps: currentPool,
    corners: solvedPb.corners,
    vehicleModel,
    wallsByCorner: {},
  });

  const unifiedPhysicsLimitLapTime = fullLapLine?.lapTimeSec ?? solvedPb.physicsLimitLapTime;
  const unifiedAligned =
    fullLapLine && fullLapLine.points.length === solvedPb.alignedPoints.length
      ? solvedPb.alignedPoints.map((p, i) => ({
          ...p,
          idealSpeedKmh: fullLapLine.points[i].speedKmh,
          idealTime: fullLapLine.points[i].t,
        }))
      : solvedPb.alignedPoints;

  const unifiedCorners =
    fullLapLine && fullLapLine.points.length === solvedPb.alignedPoints.length
      ? solvedPb.corners.map((c) => {
          const slice = unifiedAligned.filter((p) => p.s >= c.entryS && p.s <= c.exitS);
          if (slice.length < 3) return c;
          const targetT = slice[slice.length - 1].targetTime - slice[0].targetTime;
          const idealT = slice[slice.length - 1].idealTime - slice[0].idealTime;
          let idealMin = Infinity;
          for (const pt of slice) {
            if (pt.idealSpeedKmh < idealMin) idealMin = pt.idealSpeedKmh;
          }
          return {
            ...c,
            idealMinSpeedKmh: Number.isFinite(idealMin) ? idealMin : c.idealMinSpeedKmh,
            idealExitSpeedKmh: slice[slice.length - 1].idealSpeedKmh,
            physicsPotentialSeconds: Math.max(0, targetT - idealT),
          };
        })
      : solvedPb.corners;

  const solved = {
    alignedPoints: unifiedAligned,
    corners: unifiedCorners,
    physicsLimitLapTime: unifiedPhysicsLimitLapTime,
  };

  const { simulatedLap, simGrid } = buildSimulatedLapAndGrid(
    solved.alignedPoints,
    pbProj,
    solved.physicsLimitLapTime,
    limits.sessionBrakeLimitG,
    accelEnvelope,
    fullLapLine,
  );

  let finalAligned = solved.alignedPoints;
  let finalCorners = solved.corners;
  if (refIsSim || targetIsSim) {
    finalAligned = solved.alignedPoints.map((p, i) => {
      const sim = simGrid[i];
      const next: AlignedPoint = { ...p };
      if (refIsSim) {
        next.refTime = sim.time;
        next.refX = sim.x;
        next.refY = sim.y;
        next.refSpeedKmh = sim.speedKmh;
        next.refLongG = sim.longG;
        next.refLatG = sim.latG;
        next.refThrottle = sim.throttle;
        next.refBrake = sim.brake;
        next.refState = sim.state;
      }
      if (targetIsSim) {
        next.targetTime = sim.time;
        next.targetX = sim.x;
        next.targetY = sim.y;
        next.targetSpeedKmh = sim.speedKmh;
        next.targetLongG = sim.longG;
        next.targetLatG = sim.latG;
        next.targetThrottle = sim.throttle;
        next.targetBrake = sim.brake;
        next.targetState = sim.state;
      }
      next.deltaT = next.targetTime - next.refTime;
      next.speedDiffKmh = next.targetSpeedKmh - next.refSpeedKmh;
      if (refIsSim && targetIsSim) next.lateralOffsetM = 0;
      return next;
    });
    finalCorners = recomputeCornersForAligned(solved.corners, finalAligned);
  }

  const track = config.track ?? makeTrack(physics, gate, projectedPool, rawCorners);
  const review = reviewSession(finalAligned, finalCorners, projectedPool, track.splits);
  const evidence = modelEvidence(
    quality,
    parsed.sampleRateHz,
    currentPool.length,
    limits,
    accelEnvelope,
    [fastestCurrent.minSpeedKmh, fastestCurrent.maxSpeedKmh],
    fastestCurrent.lapTime - solved.physicsLimitLapTime,
  );
  const insights = generateCoachingInsights({
    laps: allLaps,
    referenceLapNumber: refLapNum,
    targetLapNumber: targetLapNum,
    theoreticalBestLapTime,
    physicsLimitLapTime: solved.physicsLimitLapTime,
    corners: finalCorners,
  });

  return {
    track,
    trackResidualM,
    review,
    evidence,
    sourceName: parsed.sourceName,
    externalRefSourceName: externalBestLap ? config.externalRefFile!.fileName : null,
    quality,
    bestLapNumber: fastestCurrent.lapNumber,
    externalResidualM,
    gripSource: limits.gripSource,
    brakeSource: limits.brakeSource,
    sampleRateHz: parsed.sampleRateHz,
    detectedCoordFormat: parsed.detectedCoordFormat,
    originLat: physics.originLat,
    originLon: physics.originLon,
    allSamples: physics.samples,
    startFinishLine: gate,
    laps: allLaps,
    simulatedLap,
    referenceLapNumber: refLapNum,
    targetLapNumber: targetLapNum,
    theoreticalBestLapTime,
    physicsLimitLapTime: solved.physicsLimitLapTime,
    sessionGripLimitG: limits.sessionGripLimitG,
    sessionBrakeLimitG: limits.sessionBrakeLimitG,
    vehicleModel,
    fullLapLine,
    alignedPoints: finalAligned,
    corners: finalCorners,
    insights,
    maxObservedAccelEnvelope: accelEnvelope,
  };
}

/**
 * Interpolate a session sample at a given session elapsed time (seconds) for video overlay sync.
 */
export function sampleAtSessionTime(samples: ProcessedSample[], t: number): ProcessedSample | null {
  if (samples.length === 0) return null;
  if (t < samples[0].time || t > samples[samples.length - 1].time) return null;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].time <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const dt = b.time - a.time;
  const u = dt > 1e-5 ? (t - a.time) / dt : 0;

  return {
    ...a,
    time: t,
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    speedKmh: a.speedKmh + (b.speedKmh - a.speedKmh) * u,
    speedMs: a.speedMs + (b.speedMs - a.speedMs) * u,
    longG: a.longG + (b.longG - a.longG) * u,
    latG: a.latG + (b.latG - a.latG) * u,
    inferredThrottle: a.inferredThrottle + (b.inferredThrottle - a.inferredThrottle) * u,
    inferredBrake: a.inferredBrake + (b.inferredBrake - a.inferredBrake) * u,
    driverState: u < 0.5 ? a.driverState : b.driverState,
  };
}
