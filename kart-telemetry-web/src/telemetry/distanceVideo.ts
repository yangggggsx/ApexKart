import type { AlignedPoint, LapData } from './types';

export type Anchor = { session: number; media: number };
export type Clock = { offset: number; scale: number; duration: number };
export type Span = { start: number; end: number };
export type Side = 'ref' | 'target';

// Media seconds = offset + scale * session seconds. A second, distant
// crossing corrects linear clock drift. Reject likely wrong lap numbers.
export function calibrate(duration: number, first: Anchor, second?: Anchor): Clock {
  for (const a of second ? [first, second] : [first]) {
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isFinite(a.media) ||
      !Number.isFinite(a.session) ||
      a.media < 0 ||
      a.media > duration
    )
      throw new Error('请先加载视频并选择有效的过线画面。');
  }
  let scale = 1;
  if (second) {
    const span = second.session - first.session;
    if (Math.abs(span) < 10) throw new Error('两次过线至少相隔 10 秒，请选另一次过线。');
    scale = (second.media - first.media) / span;
    if (Math.abs(scale - 1) > 0.05)
      throw new Error('两点时间比例偏差超过 5%，请核对圈号、起终点和视频时间。');
  }
  return { duration, scale, offset: first.media - first.session * scale };
}

export function mediaAt(clock: Clock, session: number) {
  return clock.offset + session * clock.scale;
}
export function sessionAt(clock: Clock, media: number) {
  return (media - clock.offset) / clock.scale;
}

type Axis = 's' | 'refTime' | 'targetTime';
function interpolate(grid: AlignedPoint[], axis: Axis, value: number) {
  let lo = 0,
    hi = grid.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid][axis] <= value) lo = mid;
    else hi = mid;
  }
  const a = grid[lo],
    b = grid[hi];
  const t = Math.max(0, Math.min(1, (value - a[axis]) / (b[axis] - a[axis] || 1)));
  return (key: Exclude<keyof AlignedPoint, 'refState' | 'targetState'>) =>
    a[key] + (b[key] - a[key]) * t;
}

export function frameAt(grid: AlignedPoint[], s: number) {
  const get = interpolate(grid, 's', s);
  const lane = (side: Side) => ({
    time: get(`${side}Time`),
    speed: get(`${side}SpeedKmh`),
    throttle: get(`${side}Throttle`),
    brake: get(`${side}Brake`),
    lat: get(`${side}LatG`),
    long: get(`${side}LongG`),
    x: get(`${side}X`),
    y: get(`${side}Y`),
  });
  const ref = lane('ref'),
    target = lane('target');
  return {
    s: get('s'),
    ref,
    target,
    delta: target.time - ref.time,
    speedDiff: target.speed - ref.speed,
  };
}

export function distanceAt(grid: AlignedPoint[], side: Side, elapsed: number) {
  return interpolate(grid, side === 'ref' ? 'refTime' : 'targetTime', elapsed)('s');
}

export function videoTiming(grid: AlignedPoint[], side: Side, lap: LapData, clock: Clock) {
  if (!lap.isValidFlyingLap || lap.sessionTag === 'external_ref')
    throw new Error('请选择本场有效圈。');
  const timeAt = (s: number) =>
    mediaAt(
      clock,
      lap.startTime + interpolate(grid, 's', s)(side === 'ref' ? 'refTime' : 'targetTime'),
    );
  const positionAt = (media: number) =>
    distanceAt(grid, side, sessionAt(clock, media) - lap.startTime);
  return {
    timeAt,
    positionAt,
    scale: clock.scale,
    start: positionAt(0),
    end: positionAt(clock.duration),
  };
}

export type VideoTiming = ReturnType<typeof videoTiming>;

export function overlap(...ranges: Span[]): Span | null {
  const start = Math.max(...ranges.map((r) => r.start));
  const end = Math.min(...ranges.map((r) => r.end));
  return end - start > 0.01 ? { start, end } : null;
}

// A short window smooths local projection noise. Feed-forward accounts
// for changing speed ratios, feedback bounds decoder drift between seeks.
export function follow(
  ref: VideoTiming,
  target: VideoTiming,
  media: number,
  actual: number,
  rate: number,
) {
  const s = ref.positionAt(media);
  const desired = target.timeAt(s);
  const error = desired - actual;
  const a = Math.max(ref.timeAt(0), media - 0.1);
  const b = Math.min(ref.timeAt(ref.end), media + 0.1);
  const slope =
    (target.timeAt(ref.positionAt(b)) - target.timeAt(ref.positionAt(a))) / Math.max(0.001, b - a);
  const speed = Math.max(0.1, Math.min(4, slope * rate + error * 5));
  return { s, desired, error, speed, seek: Math.abs(error) > 0.085 };
}
