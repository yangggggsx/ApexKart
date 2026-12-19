import type { Side, Span, VideoTiming } from '../telemetry/distanceVideo';

export const presets = [
  { width: 1920, height: 1080, fps: 60, bitrate: 16_000_000 },
  { width: 1920, height: 1080, fps: 30, bitrate: 10_000_000 },
  { width: 1280, height: 720, fps: 30, bitrate: 5_000_000 },
] as const;
export type Preset = (typeof presets)[number];
export type Sound = Side | 'mute';
export type Timeline = {
  duration: number;
  audioStart: number;
  at: (elapsed: number) => { ref: number; target: number; s: number };
};

export function singleTimeline(start: number, end: number): Timeline {
  return {
    duration: end - start,
    audioStart: start,
    at: (t) => ({ ref: start + t, target: start + t, s: 0 }),
  };
}

export function dualTimeline(pair: Record<Side, VideoTiming>, span: Span, sound: Sound): Timeline {
  // The sound-bearing camera stays at its native speed, even with two drift anchors.
  const master = sound === 'target' ? 'target' : 'ref';
  const clock = pair[master];
  const audioStart = clock.timeAt(span.start);
  return {
    duration: clock.timeAt(span.end) - audioStart,
    audioStart,
    at: (elapsed) => {
      const time = audioStart + elapsed;
      const s = Math.max(span.start, Math.min(span.end, clock.positionAt(time)));
      return {
        s,
        ref: master === 'ref' ? time : pair.ref.timeAt(s),
        target: master === 'target' ? time : pair.target.timeAt(s),
      };
    },
  };
}

export function schedule(timeline: Timeline, fps: number) {
  const { duration } = timeline;
  if (!Number.isFinite(duration) || duration < 0.1 || !Number.isFinite(fps) || fps <= 0)
    throw new Error('可导出范围不足 0.1 秒，请重新选择区间。');
  const count = Math.ceil(duration * fps - 1e-7);
  const ref = new Float64Array(count),
    target = new Float64Array(count),
    distance = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const p = timeline.at(i / fps);
    if (![p.ref, p.target, p.s].every(Number.isFinite) || p.ref < -1e-5 || p.target < -1e-5)
      throw new Error('视频时间超出可用范围，请检查过线校准。');
    ref[i] = Math.max(0, p.ref);
    target[i] = Math.max(0, p.target);
    distance[i] = p.s;
  }
  return { count, ref, target, distance };
}

// Map a decoded audio packet to the requested sample window without shifting gaps.
export function audioWindow(offset: number, length: number, start: number, end: number) {
  const left = Math.max(start, offset),
    right = Math.min(end, offset + length);
  if (right <= left) return null;
  return { source: left - offset, destination: left - start, count: right - left };
}
