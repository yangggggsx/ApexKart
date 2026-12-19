import { describe, it, expect } from 'vitest';
import {
  calibrate,
  mediaAt,
  sessionAt,
  videoTiming,
  overlap,
  follow,
  frameAt,
  distanceAt,
} from '../src/telemetry/distanceVideo';
import { run } from './helpers';

const g = run();
const grid = g.alignedPoints;
const finish = grid.at(-1)!.s;
const ref = g.laps[2],
  target = g.laps[3];
const clock = calibrate(300, { session: 90, media: 85 });
const a = videoTiming(grid, 'ref', ref, clock);
const b = videoTiming(grid, 'target', target, clock);

describe('camera clocks', () => {
  it('maps one crossing in both directions', () => {
    expect(mediaAt(clock, 12)).toBe(7);
    expect(sessionAt(clock, 0)).toBe(5);
  });
  it('corrects linear drift with a second crossing in either order', () => {
    const x = { session: 10, media: 1 },
      y = { session: 210, media: 201.4 };
    for (const c of [calibrate(250, x, y), calibrate(250, y, x)]) {
      expect(mediaAt(c, 110)).toBeCloseTo(101.2, 10);
      expect(sessionAt(c, 101.2)).toBeCloseTo(110, 10);
    }
  });
  it('rejects invalid metadata, misordered, implausible and coincident crossings', () => {
    const x = { session: 25, media: 50 };
    for (const duration of [NaN, 0, Infinity, 45]) expect(() => calibrate(duration, x)).toThrow();
    for (const y of [
      x,
      { session: 27, media: 52 },
      { session: 75, media: 10 },
      { session: 75, media: 104 },
      { session: NaN, media: 100 },
    ])
      expect(() => calibrate(200, x, y)).toThrow();
  });
  it('keeps invalid and external laps off the local timeline', () => {
    expect(() => videoTiming(grid, 'ref', { ...ref, sessionTag: 'external_ref' }, clock)).toThrow();
    expect(() =>
      videoTiming(grid, 'target', { ...target, isValidFlyingLap: false }, clock),
    ).toThrow();
  });
});
describe('station synchronisation', () => {
  it('recovers separate passing times at the same station, not equal fractions of duration', () => {
    const p = frameAt(grid, 144);
    expect(a.timeAt(144)).toBeCloseTo(ref.startTime + p.ref.time - 5, 10);
    expect(b.timeAt(144)).toBeCloseTo(target.startTime + p.target.time - 5, 10);
    expect(p.target.time).not.toBeCloseTo((p.ref.time / ref.lapTime) * target.lapTime, 3);
    expect(p.speedDiff).toBeCloseTo(grid[288].speedDiffKmh, 10);
    expect(frameAt(grid, 251.5).delta - p.delta).toBeCloseTo(g.review.turns[0].delta, 10);
  });
  it('round trips non-grid seeks through separate camera clocks', () => {
    const c = videoTiming(
      grid,
      'target',
      target,
      calibrate(
        60,
        { session: target.startTime, media: 2 },
        { session: target.endTime, media: 2 + target.lapTime * 0.99 },
      ),
    );
    for (const s of [0, 1.23, 150.41, 315.72, finish - 0.02, finish]) {
      expect(a.positionAt(a.timeAt(s))).toBeCloseTo(s, 7);
      expect(c.positionAt(c.timeAt(s))).toBeCloseTo(s, 7);
      expect(distanceAt(grid, 'target', frameAt(grid, s).target.time)).toBeCloseTo(s, 7);
    }
  });
  it('preserves true finish and never rolls into the next lap', () => {
    expect(a.positionAt(900)).toBe(finish);
    expect(b.positionAt(-1)).toBe(0);
    expect(frameAt(grid, finish + 100).delta).toBeCloseTo(target.lapTime - ref.lapTime, 9);
    expect(b.timeAt(finish)).toBeCloseTo(target.endTime - 5, 9);
  });
  it('restricts partial clips to the intersection in space', () => {
    const cut = videoTiming(
      grid,
      'target',
      target,
      calibrate(10, { session: target.startTime + 3, media: 0 }),
    );
    const span = overlap(a, cut, { start: 0, end: finish })!;
    expect(span.start).toBeCloseTo(distanceAt(grid, 'target', 3), 8);
    expect(span.end).toBeCloseTo(distanceAt(grid, 'target', 13), 8);
    expect(overlap(cut, { start: span.end, end: finish })).toBeNull();
    expect(overlap(cut, { start: 150, end: 220 })).toEqual({ start: 150, end: 220 });
  });
  it('refuses footage ending before this lap', () => {
    const short = videoTiming(grid, 'ref', ref, calibrate(10, { session: 0, media: 0 }));
    expect(overlap(short, b)).toBeNull();
  });
  it('trims small drift with rate control and resynchronises large drift', () => {
    const t = a.timeAt(160),
      u = b.timeAt(160);
    const matched = follow(a, b, t, u, 1);
    expect(matched.seek).toBe(false);
    expect(matched.s).toBeCloseTo(160, 8);
    expect(follow(a, b, t, u - 0.03, 1).speed).toBeGreaterThan(matched.speed);
    expect(follow(a, b, t, u + 0.03, 1).speed).toBeLessThan(matched.speed);
    expect(follow(a, b, t, u + 0.2, 1).seek).toBe(true);
    expect(follow(a, b, t, u, 0.5).speed).toBeCloseTo(matched.speed / 2, 8);
  });
  it('follows a saved track even when the reference is not the PB', () => {
    const session = run({ track: g.track, referenceLapNumber: 5, targetLapNumber: 1 });
    const f = frameAt(session.alignedPoints, session.corners[1].exitS);
    expect(f.ref.speed).toBeCloseTo(session.corners[1].refExitSpeedKmh, 9);
    expect(f.target.speed).toBeCloseTo(session.corners[1].targetExitSpeedKmh, 9);
  });
});
