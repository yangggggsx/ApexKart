import type { AlignedPoint, CornerSegment, LogQuality } from './types';
import type { LocalProjection } from './trackModel';

type Timing = { s: number; elapsedTime: number };
type Split = { lapNumber: number; seconds: number };
export function statistics(times: Split[]) {
  const best = times.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
  const mean = times.reduce((a, b) => a + b.seconds, 0) / times.length;
  const sigma =
    times.length > 1
      ? Math.sqrt(times.reduce((s, t) => s + (t.seconds - mean) ** 2, 0) / (times.length - 1))
      : null;
  return { best, mean, meanLoss: mean - best.seconds, sigma, times };
}

function at<T extends { s: number }>(grid: T[], s: number, read: (p: T) => number) {
  if (!Number.isFinite(s) || s < 0 || s > grid.at(-1)!.s) throw new Error('分析距离超出本圈范围。');
  let lo = 0,
    hi = grid.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid].s < s) lo = mid;
    else hi = mid;
  }
  const a = grid[lo],
    b = grid[hi];
  if (s === a.s) return read(a);
  if (s === b.s) return read(b);
  return read(a) + ((read(b) - read(a)) * (s - a.s)) / (b.s - a.s);
}

function interval(
  points: AlignedPoint[],
  pool: { lapNumber: number; grid: Timing[] }[],
  start: number,
  end: number,
) {
  const ref = at(points, end, (p) => p.refTime) - at(points, start, (p) => p.refTime);
  const target = at(points, end, (p) => p.targetTime) - at(points, start, (p) => p.targetTime);
  const stats = statistics(
    pool.map(({ lapNumber, grid }) => ({
      lapNumber,
      seconds: at(grid, end, (p) => p.elapsedTime) - at(grid, start, (p) => p.elapsedTime),
    })),
  );
  return { start, end, ref, target, delta: target - ref, ...stats };
}

// Crossing the finish would require a different physical lap, so never wrap.
export function exitTrace(points: AlignedPoint[], entry: number, exit: number, nextEntry: number) {
  const finish = points.at(-1)!.s;
  const delta = (s: number) => at(points, s, (p) => p.deltaT);
  return [0, 30, 60].map((distance) => {
    const s = exit + distance;
    if (s > finish) return null;
    return {
      distance,
      s,
      ref: at(points, s, (p) => p.refSpeedKmh),
      target: at(points, s, (p) => p.targetSpeedKmh),
      afterExit: delta(s) - delta(exit),
      net: delta(s) - delta(entry),
      includesNext: s >= nextEntry && nextEntry < finish && distance > 0,
    };
  });
}

// First upward crossing after the individual speed minimum. Both laps
// use the same threshold. A later turn must not masquerade as recovery.
export function recovery(
  points: AlignedPoint[],
  start: number,
  end: number,
  limit: number,
  threshold: number,
  key: 'refSpeedKmh' | 'targetSpeedKmh',
) {
  let minimum = points.findIndex((p) => p.s >= start);
  for (let i = minimum; i < points.length && points[i].s <= end; i++)
    if (points[i][key] < points[minimum][key]) minimum = i;
  const low = points[minimum];
  if (low[key] >= threshold) return 0;
  for (let i = minimum + 1; i < points.length && points[i].s <= limit; i++) {
    const a = points[i - 1],
      b = points[i];
    if (b[key] >= threshold) {
      return a.s - low.s + ((b.s - a.s) * (threshold - a[key])) / (b[key] - a[key]);
    }
  }
  return null;
}

export function reviewSession(
  points: AlignedPoint[],
  corners: CornerSegment[],
  pool: LocalProjection[],
  splits: number[],
) {
  const finish = points.at(-1)!.s;
  const delta = (s: number) => at(points, s, (p) => p.deltaT);
  const turns = corners.map((c, i) => {
    const { entryS: start, exitS: end, apexS: apex } = c;
    const next = corners[i + 1]?.entryS ?? finish;
    const before = Math.max(apex - 4, (start + apex) / 2),
      after = Math.min(apex + 4, (apex + end) / 2);
    const threshold = c.refEntrySpeedKmh * 0.95;
    // Keep a compact feature row instead of retaining the per-lap projection grids.
    // Never attribute the next turn or a new lap to this exit.
    const followEnd = Math.min(end + 30, next, finish);
    const runs = pool.map(({ lapNumber, grid }) => {
      const time = (s: number) => at(grid, s, (p) => p.elapsedTime);
      const speed = (s: number) => at(grid, s, (p) => p.speedKmh);
      const entry = time(start),
        mid = time(before),
        late = time(after),
        exit = time(end);
      let minSpeed = Infinity;
      // Station spacing is 0.5 m, except for the final interval.
      for (let j = Math.floor(start * 2); j < grid.length && grid[j].s <= end; j++) {
        if (grid[j].s >= start) minSpeed = Math.min(minSpeed, grid[j].speedKmh);
      }
      return {
        lapNumber,
        seconds: exit - entry,
        extended: time(followEnd) - entry,
        finish: time(followEnd) - late,
        parts: [mid - entry, late - mid, exit - late],
        speeds: [speed(start), minSpeed, speed(end)],
      };
    });
    return {
      ...interval(points, pool, start, end),
      runs,
      followEnd,
      id: c.id,
      name: c.name,
      threshold,
      before,
      after,
      phases: [
        delta(before) - delta(start),
        delta(after) - delta(before),
        delta(end) - delta(after),
      ],
      trace: exitTrace(points, start, end, next),
      refRecovery: recovery(points, start, end, next, threshold, 'refSpeedKmh'),
      targetRecovery: recovery(points, start, end, next, threshold, 'targetSpeedKmh'),
    };
  });
  const bounds = [0, ...splits, finish];
  const sectors = bounds
    .slice(1)
    .map((s, i) => ({ ...interval(points, pool, bounds[i], s), id: 'S' + (i + 1) }));
  // Preserve per-lap times at turn boundaries. A chain can be recomputed
  // without retaining the full projection grid for every lap.
  const starts = corners.map((c) => pool.map((l) => at(l.grid, c.entryS, (p) => p.elapsedTime)));
  const ends = corners.map((c) => pool.map((l) => at(l.grid, c.exitS, (p) => p.elapsedTime)));
  const splitsByLap = pool.map(({ lapNumber }, i) => ({
    lapNumber,
    starts: starts.map((v) => v[i]),
    ends: ends.map((v) => v[i]),
  }));
  return { turns, sectors, splitsByLap };
}
export type RaceReview = ReturnType<typeof reviewSession>;

export function combination(
  review: RaceReview,
  points: AlignedPoint[],
  first: number,
  last: number,
) {
  if (first < 0 || last < first || last >= review.turns.length) throw new Error('弯组顺序无效。');
  const start = review.turns[first].start,
    end = review.turns[last].end;
  const ref = at(points, end, (p) => p.refTime) - at(points, start, (p) => p.refTime);
  const target = at(points, end, (p) => p.targetTime) - at(points, start, (p) => p.targetTime);
  const delta = target - ref;
  const turnDelta = review.turns.slice(first, last + 1).reduce((sum, c) => sum + c.delta, 0);
  return {
    start,
    end,
    ref,
    target,
    delta,
    connection: delta - turnDelta,
    trace: exitTrace(points, start, end, review.turns[last + 1]?.start ?? points.at(-1)!.s),
    ...statistics(
      review.splitsByLap.map((l) => ({
        lapNumber: l.lapNumber,
        seconds: l.ends[last] - l.starts[first],
      })),
    ),
  };
}

export function modelEvidence(
  quality: LogQuality,
  hz: number,
  laps: number,
  limits: { gripCount: number; brakeCount: number; gripSource: string; brakeSource: string },
  envelope: { count: number; speedKmh: number; maxLongG: number }[],
  speedRange: [number, number],
  modelGap: number,
) {
  const reasons: string[] = [];
  const bins = envelope.filter(
    (b) => b.speedKmh + 5 >= speedRange[0] && b.speedKmh - 5 <= speedRange[1],
  );
  const observed = bins.filter((b) => b.count >= 5).length;
  if (hz < 8) reasons.push('采样率低于 8 Hz');
  if (laps < 3) reasons.push('少于 3 个有效圈');
  if (quality.derivedSpeedPoints) reasons.push('含位置差分推算速度');
  if (quality.gapCount || quality.jitterPct > 5) reasons.push('日志存在采样缺口或间隔波动');
  if ((quality.speedMismatchPct ?? 0) > 5) reasons.push('速度与位置差异较多');
  const prior = [limits.gripSource, limits.brakeSource].some((s) => s.includes('默认'));
  if (prior) reasons.push('横向或制动参数采用默认值');
  if ([limits.gripSource, limits.brakeSource].some((s) => s.includes('限幅')))
    reasons.push('模型参数已限幅');
  if (!bins.length || observed < bins.length) reasons.push('部分速度区间采用经验加速曲线');
  if (modelGap < -0.01) reasons.push('实际 PB 已快于模拟圈');
  const level =
    prior || laps < 2 || hz < 8 || modelGap < -0.01 || observed === 0
      ? '低'
      : reasons.length || laps < 5
        ? '中等'
        : '较充分';
  if (!reasons.length && laps < 5) reasons.push('有效圈少于 5 圈');
  return {
    level,
    reasons,
    observed,
    bins,
    gripCount: limits.gripCount,
    brakeCount: limits.brakeCount,
  };
}
export type ModelEvidence = ReturnType<typeof modelEvidence>;
