import { describe, expect, it } from 'vitest';
import {
  combination,
  exitTrace,
  recovery,
  statistics,
  modelEvidence,
} from '../src/telemetry/raceReview';
import { validateTrack, trackFit } from '../src/telemetry/trackModel';
import { run, sample, circle, csv, scale } from './helpers';

const base = run();
const { track, review, alignedPoints: points } = base;
const sum = (a: number[]) => a.reduce((m, n) => m + n, 0);

describe('distance-based review', () => {
  it('each phase shares exact endpoints with its neighbour', () => {
    for (const [i, t] of review.turns.entries()) {
      expect(sum(t.phases)).toBeCloseTo(t.delta, 10);
      expect(t.delta).toBeCloseTo(base.corners[i].deltaSeconds, 10);
      expect(t.trace[0]?.net).toBeCloseTo(t.delta, 10);
      expect(t.trace[0]?.afterExit).toBe(0);
      expect(t.best.seconds).toBeCloseTo(base.corners[i].bestSegmentTime, 10);
    }
  });
  it('counts connections exactly once and chooses the fastest real chain', () => {
    const c = combination(review, points, 0, 2);
    expect(c.delta).toBeCloseTo(
      sum(review.turns.slice(0, 3).map((t) => t.delta)) + c.connection,
      10,
    );
    expect(c.best.seconds).toBeCloseTo(Math.min(...c.times.map((l) => l.seconds)), 10);
    for (const lap of c.times) {
      expect(lap.seconds).toBeGreaterThanOrEqual(
        sum(
          review.turns
            .slice(0, 3)
            .map((t) => t.times.find((l) => l.lapNumber === lap.lapNumber)!.seconds),
        ),
      );
    }
    expect(c.times.find((l) => l.lapNumber === base.targetLapNumber)?.seconds).toBeCloseTo(
      c.target,
      10,
    );
    expect(c.connection).not.toBeCloseTo(0, 5);
    expect(() => combination(review, points, 4, 2)).toThrow();
  });
  it('accounts for next corner interference and does not wrap past finish', () => {
    expect(review.turns[0].trace[1]?.includesNext).toBe(true);
    expect(review.turns.at(-1)!.trace[2]).toBeNull();
    const data = [0, 20, 40, 70].map((s) => ({
      ...points[0],
      s,
      deltaT: 1 - s / 100,
      refSpeedKmh: 50,
      targetSpeedKmh: 30 + s,
    }));
    const trace = exitTrace(data, 0, 10, 45);
    expect(trace[1]?.afterExit).toBeCloseTo(-0.3);
    expect(trace[2]?.net).toBeCloseTo(-0.7);
    expect(trace[2]?.target).toBe(100);
    expect(trace[1]?.includesNext).toBe(false);
  });
  it('interpolates speed recovery and censors incomplete exits', () => {
    const data = [60, 50, 30, 40, 60].map((speed, i) => ({
      ...points[0],
      s: i * 10,
      targetSpeedKmh: speed,
    }));
    expect(recovery(data, 0, 30, 40, 50, 'targetSpeedKmh')).toBe(15);
    expect(recovery(data, 0, 30, 30, 50, 'targetSpeedKmh')).toBeNull();
    expect(recovery(data, 0, 30, 40, 30, 'targetSpeedKmh')).toBe(0);
  });
  it('self comparisons are zero throughout turns, sectors and chains', () => {
    const a = run({ targetLapNumber: 2, referenceLapNumber: 2, track });
    expect(
      a.review.turns.every(
        (t) => t.phases.every((v) => v === 0) && t.trace.every((p) => !p || p.net === 0),
      ),
    ).toBe(true);
    expect(a.review.sectors.every((s) => s.delta === 0)).toBe(true);
    expect(combination(a.review, a.alignedPoints, 0, 3).delta).toBe(0);
  });
  it('sectors and interpolated custom splits cover every local lap exactly once', () => {
    const a = run({ track: { ...track, splits: [120.15, 250.23, 440.66, 500.8] } });
    expect(a.review.sectors).toHaveLength(5);
    for (const [i, l] of a.laps.entries()) {
      expect(sum(a.review.sectors.map((s) => s.times[i].seconds))).toBeCloseTo(l.lapTime, 10);
    }
    expect(sum(a.review.sectors.map((s) => s.delta))).toBeCloseTo(
      a.alignedPoints.at(-1)!.deltaT,
      10,
    );
  });
  it('excludes foreign and invalid laps from local consistency', () => {
    const [head, body] = sample.fileText.split('[data]\n');
    const rows = body.split('\n');
    rows.splice(Math.round((base.laps[1].startTime + 10) * 10), 3);
    const a = run({
      fileText: head + '[data]\n' + rows.join('\n'),
      externalRefFile: sample,
      track,
    });
    expect(a.referenceLapNumber).toBe(0);
    expect(a.review.splitsByLap.map((l) => l.lapNumber)).toEqual([1, 3, 4, 5]);
    expect(a.review.turns.every((t) => t.times.length === 4)).toBe(true);
  });
  it('uses sample deviation, not population deviation or a single-lap zero', () => {
    const t = [1, 2, 3].map((seconds) => ({ seconds, lapNumber: seconds }));
    expect(statistics(t).meanLoss).toBe(1);
    expect(statistics(t).sigma).toBe(1);
    expect(statistics(t.slice(0, 1)).sigma).toBeNull();
  });
});

describe('stored course geometry', () => {
  it('round trips the template and freezes manual turns on different pace data', () => {
    const model = structuredClone(track);
    model.turns[0] = {
      ...model.turns[0],
      name: '手动左弯',
      entryS: 152.5,
      apexS: 225.5,
      exitS: 250,
    };
    const ext = csv(base.allSamples.length, (i) => {
      const p = base.allSamples[i];
      return [
        p.time / 1.1,
        (p.lon + 90) * scale * Math.cos((38 * Math.PI) / 180),
        (p.lat - 38) * scale,
        p.velocityKmh * 1.1,
      ];
    });
    const a = run({
      ...ext,
      track: JSON.parse(JSON.stringify(model)),
      referenceLapNumber: 1,
      targetLapNumber: 4,
    });
    expect(a.corners[0]).toMatchObject(model.turns[0]);
    expect(a.trackResidualM).toBeLessThan(2);
    expect(a.alignedPoints.at(-1)?.deltaT).toBeCloseTo(a.laps[3].lapTime - a.laps[0].lapTime, 10);
    expect(a.laps[0].lapTime).toBeCloseTo(base.laps[0].lapTime / 1.1, 5);
    expect(a.physicsLimitLapTime).not.toBeCloseTo(base.physicsLimitLapTime, 2);
  });
  it('rejects a mismatched location, direction and layout', () => {
    expect(() => run({ ...circle(), track })).toThrow(/计时线/);
    expect(() =>
      run({
        track: {
          ...track,
          gate: {
            ...track.gate,
            direction: { dx: -track.gate.direction.dx, dy: -track.gate.direction.dy },
          },
        },
      }),
    ).toThrow(/计时线/);
    expect(() =>
      trackFit(
        { ...track, centerline: track.centerline.map((p) => ({ ...p, x: p.x + 50 })) },
        base.laps[2],
      ),
    ).toThrow(/布局/);
    expect(() => trackFit(track, { ...base.laps[2], distanceM: 300 })).toThrow(/圈长/);
  });
  it('blocks bad grids, overlapping turns and invalid split points', () => {
    expect(() => validateTrack({ ...track, centerline: track.centerline.slice(1) })).toThrow(
      /距离轴/,
    );
    expect(() => validateTrack({ ...track, splits: [20, 10] })).toThrow(/分段/);
    for (const entryS of [0.11, Number.NaN, 240]) {
      const changed = structuredClone(track);
      changed.turns[1].entryS = entryS;
      expect(() => validateTrack(changed)).toThrow(/T2/);
    }
  });
  it('supports sectors and timing even with no turn definitions', () => {
    const a = run({ track: { ...track, turns: [], splits: [] } });
    expect(a.corners).toHaveLength(0);
    expect(a.review.sectors[0].best.seconds).toBeCloseTo(a.laps[2].lapTime);
  });
});

describe('model evidence', () => {
  it('reports real sample counts and flags default braking parameters', () => {
    expect(base.evidence.gripCount).toBeGreaterThan(0);
    expect(base.evidence.bins.length).toBeGreaterThan(1);
    const a = run(circle());
    expect(a.evidence.brakeCount).toBe(0);
    expect(a.evidence.level).toBe('低');
    expect(a.evidence.reasons.join('')).toContain('默认');
  });
  it('downgrades a simulation already beaten by PB and sparse data', () => {
    const a = modelEvidence(
      { ...base.quality, gapCount: 2 },
      5,
      2,
      { ...base.evidence, gripSource: 'P96', brakeSource: 'P95' },
      base.evidence.bins,
      [40, 80],
      -0.5,
    );
    expect(a.level).toBe('低');
    expect(a.reasons.join('')).toMatch(/采样率.*缺口.*快于模拟圈/);
  });
});
