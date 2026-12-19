import { describe, it, expect } from 'vitest';
import {
  feedback,
  initialOptions,
  metric,
  note,
  planSession,
  quantile,
  speedModel,
  trainingSteps,
} from '../src/telemetry/personalCoach';
import {
  buildCornerLineAnalysis,
  diagnoseLineComparison,
} from '../src/telemetry/cornerLineModel';
import { lonLatToTile, tileToLonLat, wgs84ToGcj02 } from '../src/telemetry/satelliteTiles';
import { run, sample } from './helpers';

const s = run(),
  pace = planSession(s, initialOptions);
const runs = s.review.turns[0].runs;
const synthetic = Array.from({ length: 12 }, (_, i) => ({
  ...runs[0],
  lapNumber: i + 1,
  seconds: 6 - 0.1 * i,
  speeds: [60 + i, 40, 55],
}));
describe('personalised multi-lap coach', () => {
  it('measures entry and exit on the same grid as lap review', () => {
    for (const [i, t] of s.review.turns.entries()) {
      expect(t.followEnd).toBeLessThanOrEqual(
        s.review.turns[i + 1]?.start ?? s.alignedPoints.at(-1)!.s,
      );
      expect(t.followEnd - t.end).toBeLessThanOrEqual(30);
      expect(t.runs.map((r) => r.lapNumber)).toEqual([1, 2, 3, 4, 5]);
      for (const r of t.runs) {
        expect(r.parts.reduce((a, b) => a + b, 0)).toBeCloseTo(r.seconds, 10);
        expect(r.seconds).toBeCloseTo(
          t.times.find((v) => v.lapNumber === r.lapNumber)!.seconds,
          10,
        );
        expect(r.finish).toBeCloseTo(r.parts[2] + r.extended - r.seconds, 10);
      }
      const c = s.corners[i];
      const target = t.runs.find((r) => r.lapNumber === s.targetLapNumber)!;
      expect(target.speeds[0]).toBeCloseTo(c.targetEntrySpeedKmh, 7);
      expect(target.speeds[1]).toBeCloseTo(c.targetMinSpeedKmh, 7);
      expect(target.speeds[2]).toBeCloseTo(c.targetExitSpeedKmh, 7);
    }
  });
  it('keeps rankings invariant to selected comparison and external PB', () => {
    const next = run({ externalRefFile: sample, referenceLapNumber: 0, targetLapNumber: 2 });
    const plan = planSession(next, initialOptions);
    expect(plan.baseline).toEqual([1, 2, 3, 4, 5]);
    expect(plan.cards.map((c) => [c.turn.id, c.score])).toEqual(
      pace.cards.map((c) => [c.turn.id, c.score]),
    );
  });
  it('uses repeated losses and identifies a one-off slow lap', () => {
    const c = pace.focus!;
    expect(c.turn.id).toBe('T1');
    expect(c.repeats).toBe(3);
    expect(c.fast.lapNumber).toBe(5);
    expect(c.slow.lapNumber).toBe(4);
    expect(c.phaseDiff[0]).toBeCloseTo(0.096, 3);
    expect(c.target).toBeCloseTo(5.683, 3);
    expect(pace.cards.find((v) => v.turn.id === 'T4')).toMatchObject({
      eligible: false,
      outlier: true,
    });
  });
  it('changes both the objective and assessment when priorities change', () => {
    const steady = planSession(s, { ...initialOptions, goal: 'steady' }).focus!;
    expect(steady.target).toBeCloseTo(steady.values.spread * 0.8, 10);
    const exit = planSession(s, { ...initialOptions, goal: 'exit' }).focus!;
    expect(exit.turn.id).toBe('T3');
    expect(exit.target).toBeCloseTo(
      quantile(
        exit.train.map((r) => r.finish),
        0.5,
      ),
      8,
    );
    expect(exit.values.value).toBeCloseTo(
      quantile(
        exit.train.map((r) => r.finish),
        0.75,
      ),
      8,
    );
  });
  it('excludes traffic and invalid laps before fitting or selecting examples', () => {
    const changed = {
      ...s,
      laps: s.laps.map((l) => (l.lapNumber === 2 ? { ...l, isValidFlyingLap: false } : l)),
    };
    const p = planSession(changed, { ...initialOptions, excluded: [4] });
    expect(p.baseline).toEqual([1, 3, 5]);
    expect(
      p.cards.every((v) => !v.model && v.train.every((r) => ![2, 4].includes(r.lapNumber))),
    ).toBe(true);
    expect(planSession(changed, { ...initialOptions, excluded: [1, 4] }).cards).toEqual([]);
  });
  it('does not propose a training target for clean equal laps or missing turns', () => {
    const empty = run({ track: { ...s.track, turns: [] } });
    expect(planSession(empty, initialOptions).focus).toBeUndefined();
    const clean = structuredClone(s);
    for (const t of clean.review.turns) for (const r of t.runs) r.seconds = 1;
    expect(planSession(clean, initialOptions).focus).toBeUndefined();
  });
  it('suppresses model on weak signals and warns the driver', () => {
    const weak = planSession(
      { ...s, sampleRateHz: 5, quality: { ...s.quality, derivedSpeedPoints: 200 } },
      initialOptions,
    );
    expect(weak.warnings.length).toBe(2);
    expect(weak.tolerance).toBeGreaterThan(pace.tolerance);
    expect(weak.cards.every((c) => c.model === null)).toBe(true);
  });
  it('generates coherent timed practice notes and no raw coordinates', () => {
    for (const budget of [6, 9, 12]) {
      const o = { ...initialOptions, budget },
        f = pace.focus!;
      const steps = trainingSteps(f, o, pace.tolerance);
      expect(steps.at(-1)!.laps.endsWith('–' + budget)).toBe(true);
      const memo = note(s, pace, f, o);
      expect(memo).toContain('5.683 秒');
      expect(memo).toContain('入口至 263.5 m');
      expect(memo).not.toContain(String(s.originLat));
    }
  });
});
describe('leave-one-out learning and retest isolation', () => {
  it('learns from local speed without using a lap to predict itself', () => {
    const model = speedModel(synthetic, 'pace')!;
    expect(model.accepted).toBe(true);
    expect(model.feature).toBe(0);
    expect(model.mae).toBeLessThan(model.blind);
    for (const p of model.predictions) expect(p.neighbours).not.toContain(p.lap);
    const change = structuredClone(synthetic);
    change[2].seconds = 80;
    expect(speedModel(change, 'pace')!.predictions[2].predicted).toBe(
      model.predictions[2].predicted,
    );
  });
  it('declines noisy or insufficient data and handles distance ties', () => {
    expect(speedModel(runs.slice(0, 4), 'pace')).toBeNull();
    const flat = synthetic.map((r) => ({ ...r, speeds: [40, 40, 40] }));
    const m = speedModel(flat, 'pace')!;
    expect(m.accepted).toBe(false);
    expect(m.predictions[0].neighbours).toHaveLength(11);
  });
  it('uses only earlier laps to select drills and thresholds', () => {
    const o = { ...initialOptions, holdout: 2 };
    const a = planSession(s, o),
      changed = structuredClone(s);
    for (const turn of changed.review.turns)
      for (const row of turn.runs)
        if (row.lapNumber >= 4) {
          row.seconds += 20;
          row.extended += 20;
          row.speeds.fill(0);
        }
    const b = planSession(changed, o);
    expect(a.baseline).toEqual([1, 2, 3]);
    expect(a.validation).toEqual([4, 5]);
    expect(a.cards.map((c) => [c.turn.id, c.score, c.target])).toEqual(
      b.cards.map((c) => [c.turn.id, c.score, c.target]),
    );
    expect(b.focus!.met).toBe(false);
    expect(a.focus!.check!.median).toBeLessThan(b.focus!.check!.median);
  });
  it('rejects a faster corner when the exit gives back the time', () => {
    const o = { ...initialOptions, holdout: 2 };
    const example = structuredClone(s);
    for (const r of example.review.turns[0].runs.slice(3)) {
      r.seconds = 4;
      r.extended = 10;
    }
    const before = planSession(example, o);
    expect(before.focus!.check!.value).toBeLessThan(before.focus!.target);
    expect(before.focus!.met).toBe(false);
    expect(feedback(before.focus!, o.goal, before.tolerance)).toContain('表现变慢');
    for (const r of example.review.turns[0].runs.slice(3)) r.extended = 5;
    expect(planSession(example, o).focus!.met).toBe(true);
  });
  it('scores only the exit window for exit exercises', () => {
    expect(metric(runs[0], 'exit')).toBe(runs[0].finish);
    expect(metric(runs[0], 'steady')).toBe(runs[0].seconds);
    expect(quantile([10, 2, 4, 1], 0.5)).toBe(3);
  });
  it('projects real multi-lap corner lines, builds an outside-inside-outside AI line, and diagnoses phases', () => {
    const corner = s.corners[0];
    const analysis = buildCornerLineAnalysis(s, corner, 8);
    expect(analysis).not.toBeNull();
    const a = analysis!;
    expect(a.realLaps.length).toBeGreaterThanOrEqual(3);
    // Real laps must be ranked fastest -> slowest
    for (let i = 1; i < a.realLaps.length; i++) {
      expect(a.realLaps[i].durationSec).toBeGreaterThanOrEqual(a.realLaps[i - 1].durationSec);
    }
    // Every real lap must remain inside the reconstructed track corridor
    for (const lap of a.realLaps) {
      for (let i = 0; i < a.spine.length; i++) {
        const sp = a.spine[i];
        const off = lap.points[i].offsetM;
        expect(off).toBeGreaterThanOrEqual(sp.rightEdgeOff - 0.1);
        expect(off).toBeLessThanOrEqual(sp.leftEdgeOff + 0.1);
      }
    }
    // True geometric AI line must sweep outside (entry) -> inside kerb (apex) -> outside (exit)
    const aiPts = a.aiLine.points;
    const entryInside = aiPts[0].insideM - a.spine[0].corridorCenterOff * a.insideSign;
    const apexInside = aiPts[a.apexIdx].insideM - a.spine[a.apexIdx].corridorCenterOff * a.insideSign;
    const exitInside =
      aiPts[aiPts.length - 1].insideM - a.spine[a.spine.length - 1].corridorCenterOff * a.insideSign;
    expect(entryInside).toBeLessThan(0);
    expect(apexInside).toBeGreaterThan(0.5);
    expect(exitInside).toBeLessThan(0);
    expect(apexInside).toBeGreaterThan(entryInside + 1.0);
    expect(apexInside).toBeGreaterThan(exitInside + 1.0);

    const diag = diagnoseLineComparison(a, a.aiLine, a.realLaps[a.realLaps.length - 1], true);
    expect(diag.apex.refRadiusM).toBeGreaterThan(3);
    expect(diag.apex.targetRadiusM).toBeGreaterThan(3);
    expect(diag.summaryAction.length).toBeGreaterThan(5);
  });
  it('converts WGS84/GCJ02 & Mercator tiles accurately and constrains AI line inside custom walls', () => {
    const gcj = wgs84ToGcj02(30.58, 114.22);
    expect(Math.abs(gcj.lat - 30.58)).toBeLessThan(0.01);
    expect(Math.abs(gcj.lon - 114.22)).toBeGreaterThan(0.001);
    const tile = lonLatToTile(114.22, 30.58, 18);
    const back = tileToLonLat(tile.x, tile.y, 18);
    expect(back.lon).toBeCloseTo(114.22, 6);
    expect(back.lat).toBeCloseTo(30.58, 6);

    const corner = s.corners[0];
    const base = buildCornerLineAnalysis(s, corner, 8)!;
    // Build narrow real custom walls (+/- 2.2m around corridor center) and verify AI line stays strictly inside
    const inner = base.spine.map((sp) => ({
      x: sp.x + sp.nx * (sp.corridorCenterOff + 2.2 * base.insideSign),
      y: sp.y + sp.ny * (sp.corridorCenterOff + 2.2 * base.insideSign),
    }));
    const outer = base.spine.map((sp) => ({
      x: sp.x + sp.nx * (sp.corridorCenterOff - 2.2 * base.insideSign),
      y: sp.y + sp.ny * (sp.corridorCenterOff - 2.2 * base.insideSign),
    }));
    const constrained = buildCornerLineAnalysis(s, corner, 8, { inner, outer })!;
    expect(constrained.hasCustomWalls).toBe(true);
    expect(constrained.trackWidthM).toBeCloseTo(4.4, 1);
    for (let i = 0; i < constrained.spine.length; i++) {
      const sp = constrained.spine[i];
      const off = constrained.aiLine.points[i].offsetM;
      expect(off).toBeGreaterThanOrEqual(sp.rightEdgeOff);
      expect(off).toBeLessThanOrEqual(sp.leftEdgeOff);
    }
  });
});
