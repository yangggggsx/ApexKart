import { describe, expect, it } from 'vitest';
import { calibrate, videoTiming } from '../src/telemetry/distanceVideo';
import {
  audioWindow,
  dualTimeline,
  presets,
  schedule,
  singleTimeline,
} from '../src/export/timeline';
import { run } from './helpers';

const g = run();
const pair = {
  ref: videoTiming(
    g.alignedPoints,
    'ref',
    g.laps[2],
    calibrate(300, { session: 1, media: 2 }, { session: 101, media: 102.1 }),
  ),
  target: videoTiming(
    g.alignedPoints,
    'target',
    g.laps[3],
    calibrate(52, { session: g.laps[3].startTime, media: 0 }),
  ),
};
const span = g.review.turns[0];

describe('offline composition', () => {
  it.each(['ref', 'target', 'mute'] as const)(
    'preserves the selected %s clock and matches both camera stations',
    (sound) => {
      const timeline = dualTimeline(pair, span, sound);
      const master = sound === 'target' ? 'target' : 'ref';
      const plan = schedule(timeline, 60);
      expect(timeline.audioStart).toBeCloseTo(pair[master].timeAt(span.start), 9);
      expect(timeline.duration).toBeCloseTo(span[master] * (master === 'target' ? 1 : 1.001), 8);
      for (let i = 0; i < plan.count; i++) {
        expect(plan[master][i]).toBeCloseTo(timeline.audioStart + i / 60, 9);
        expect(pair.ref.positionAt(plan.ref[i])).toBeCloseTo(
          pair.target.positionAt(plan.target[i]),
          7,
        );
        if (i) expect(plan.distance[i]).toBeGreaterThan(plan.distance[i - 1]);
      }
      expect(plan.distance[plan.count - 1]).toBeLessThan(span.end);
    },
  );
  it('uses full-rate monotone output through an entire lap without crossing the finish', () => {
    const all = dualTimeline(pair, { start: 0, end: g.alignedPoints.at(-1)!.s }, 'target');
    const frames = schedule(all, 60);
    expect(frames.count).toBe(Math.ceil(g.laps[3].lapTime * 60));
    expect(frames.target.at(-1)).toBeLessThan(g.laps[3].lapTime);
    expect(frames.target[0]).toBeCloseTo(0);
    expect(presets[0]).toMatchObject({ width: 1920, height: 1080, fps: 60 });
  });
  it('keeps frame counts stable for exact and fractional clip lengths', () => {
    expect(schedule(singleTimeline(12.1, 13.1), 60).count).toBe(60);
    const frames = schedule(singleTimeline(8, 9.01), 30);
    expect(frames.count).toBe(31);
    expect(frames.ref[30]).toBe(9);
  });
  it('rejects empty and out-of-range intervals', () => {
    for (const times of [
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, NaN],
    ])
      expect(() => schedule(singleTimeline(times[0], times[1]), 60)).toThrow();
  });
});
describe('soundtrack clipping', () => {
  it('trims both edges at the sample boundary', () => {
    expect(audioWindow(-200, 1024, 0, 480)).toEqual({ source: 200, destination: 0, count: 480 });
    expect(audioWindow(70, 1024, 0, 480)).toEqual({ source: 0, destination: 70, count: 410 });
  });
  it('neither duplicates nor skips samples spanning adjacent encoding batches', () => {
    const a = audioWindow(11700, 1024, 0, 12000)!;
    const b = audioWindow(11700, 1024, 12000, 24000)!;
    expect(a.count + b.count).toBe(1024);
    expect(b.source).toBe(a.count);
    expect(b.destination).toBe(0);
    expect(audioWindow(24000, 1024, 12000, 24000)).toBeNull();
    expect(audioWindow(-1024, 1024, 0, 12000)).toBeNull();
  });
});
