import { makeTrack, trackFit, validateTrack, type TrackModel } from './trackModel';
import { reviewSession, modelEvidence } from './raceReview';
import { generateCoachingInsights } from './coachEngine';
import {
  alignAndSegmentLaps,
  buildCustomGate,
  detectStartFinishLine,
  splitLaps,
} from './lapEngine';
import { buildAccelEnvelope, processSessionPhysics } from './physics';
import { estimateSessionLimits, solvePhysicsLimitLap } from './physicsLimitSolver';
import { LapData, ParseOptions, ProcessedSample, SessionAnalytics, StartFinishLine } from './types';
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

  // Default reference: external session best if loaded, else fastest lap in current session
  const refLapNum =
    config.referenceLapNumber !== null &&
    config.referenceLapNumber !== undefined &&
    allLaps.some((l) => l.isValidFlyingLap && l.lapNumber === config.referenceLapNumber)
      ? config.referenceLapNumber
      : externalBestLap
        ? 0
        : fastestCurrent.lapNumber;

  const defaultTarget = externalBestLap
    ? fastestCurrent.lapNumber
    : (currentPool.filter((l) => l.lapNumber !== refLapNum).sort((a, b) => a.lapTime - b.lapTime)[0]
        ?.lapNumber ?? fastestCurrent.lapNumber);

  const targetLapNum =
    config.targetLapNumber !== null &&
    config.targetLapNumber !== undefined &&
    currentPool.some((l) => l.lapNumber === config.targetLapNumber)
      ? config.targetLapNumber
      : defaultTarget;

  const {
    alignedPoints: rawAligned,
    corners: rawCorners,
    projectedPool,
    theoreticalBestLapTime,
  } = alignAndSegmentLaps(allLaps, refLapNum, targetLapNum, config.track);

  // Physics-limit solver using straight-line power + braking + GPS curvature + session grip limit
  const validSamples = currentPool.flatMap((l) => l.samples);
  const limits = estimateSessionLimits(validSamples);
  const accelEnvelope = buildAccelEnvelope(
    validSamples.map((p) => p.speedKmh),
    validSamples.map((p) => p.longG),
    validSamples.map((p) => p.latG),
  );

  const solved = solvePhysicsLimitLap({
    alignedPoints: rawAligned,
    corners: rawCorners,
    accelEnvelope,
    ...limits,
  });

  const track = config.track ?? makeTrack(physics, gate, projectedPool, rawCorners);
  const review = reviewSession(rawAligned, rawCorners, projectedPool, track.splits);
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
    corners: solved.corners,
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
    referenceLapNumber: refLapNum,
    targetLapNumber: targetLapNum,
    theoreticalBestLapTime,
    physicsLimitLapTime: solved.physicsLimitLapTime,
    sessionGripLimitG: limits.sessionGripLimitG,
    sessionBrakeLimitG: limits.sessionBrakeLimitG,
    alignedPoints: solved.alignedPoints,
    corners: solved.corners,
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
