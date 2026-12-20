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
import {
  loadSatelliteOffset,
  lonLatToTile,
  saveSatelliteOffset,
  subscribeSatelliteOffsetUpdates,
  tileToLonLat,
  trackVenueKey,
  wgs84ToGcj02,
} from '../src/telemetry/satelliteTiles';
import { detectWallsFromImageBuffer } from '../src/telemetry/satelliteWallDetector';
import { solveFullLapOptimalLine } from '../src/telemetry/fullLapLineSolver';
import { buildSessionStabilityReport } from '../src/telemetry/stabilityDiagnostics';
import {
  aiRefineTurnOnCenterline,
  parseTrackBundle,
  serializeTrackBundle,
} from '../src/telemetry/trackModel';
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
    // Pure single-session GPS inner/outer envelope: AI line stays strictly inside proven GPS bounds
    // (zero fabricated 8m asphalt) and achieves realistic turning radius & unified ODE physics time
    const aiPts = a.aiLine.points;
    for (let i = 0; i < aiPts.length; i++) {
      expect(aiPts[i].offsetM).toBeGreaterThanOrEqual(a.spine[i].rightEdgeOff - 0.1);
      expect(aiPts[i].offsetM).toBeLessThanOrEqual(a.spine[i].leftEdgeOff + 0.1);
    }
    expect(a.aiLine.apexRadiusM).toBeGreaterThan(5);
    expect(a.aiLine.apexRadiusM).toBeLessThan(65);
    expect(a.aiLine.durationSec).toBeGreaterThan(a.realLaps[0].durationSec * 0.7);
    expect(a.aiLine.durationSec).toBeLessThan(a.realLaps[0].durationSec * 1.15);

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
  it('auto-detects real asymmetric asphalt boundaries from satellite pixels and adapts AI racing line', () => {
    const corner = s.corners[0];
    const base = buildCornerLineAnalysis(s, corner, 8)!;
    // Build a synthetic 256x256 satellite RGBA image: green grass outside, dark grey asphalt strictly
    // inside [outer=-1.2m, inner=+3.2m] around the real driven spine
    const W = 256;
    const H = 256;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const sp of base.spine) {
      minX = Math.min(minX, sp.x - 10);
      maxX = Math.max(maxX, sp.x + 10);
      minY = Math.min(minY, sp.y - 10);
      maxY = Math.max(maxY, sp.y + 10);
    }
    const scale = Math.min((W - 20) / (maxX - minX), (H - 20) / (maxY - minY));
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const toScreen = (wx: number, wy: number) => ({
      sx: W * 0.5 + (wx - cx) * scale,
      sy: H * 0.5 - (wy - cy) * scale,
    });
    const data = new Uint8ClampedArray(W * H * 4);
    for (let py = 0; py < H; py++) {
      const wy = cy - (py - H * 0.5) / scale;
      for (let px = 0; px < W; px++) {
        const wx = cx + (px - W * 0.5) / scale;
        // Find nearest spine point
        let bestIdx = 0;
        let bestD2 = Infinity;
        for (let i = 0; i < base.spine.length; i++) {
          const d2 = (wx - base.spine[i].x) ** 2 + (wy - base.spine[i].y) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = i;
          }
        }
        const sp = base.spine[bestIdx];
        const inside = ((wx - sp.x) * sp.nx + (wy - sp.y) * sp.ny) * base.insideSign;
        const onAsphalt = inside >= -1.2 && inside <= 3.2;
        const idx = (py * W + px) * 4;
        if (onAsphalt) {
          data[idx] = 68;
          data[idx + 1] = 70;
          data[idx + 2] = 74;
        } else {
          data[idx] = 42;
          data[idx + 1] = 128;
          data[idx + 2] = 48;
        }
        data[idx + 3] = 255;
      }
    }
    const detected = detectWallsFromImageBuffer(data, W, H, base, toScreen);
    expect(detected).not.toBeNull();
    // Should detect close to the real 4.4m asphalt width (not default 8m!)
    expect(detected!.avgWidthM).toBeGreaterThan(3.5);
    expect(detected!.avgWidthM).toBeLessThan(6.0);
    const adapted = buildCornerLineAnalysis(s, corner, 8, detected!.walls)!;
    expect(adapted.hasCustomWalls).toBe(true);
    expect(adapted.trackWidthM).toBeLessThan(6.0);
  });
  it('solves a continuous closed-loop full-lap racing line with lateral weight-transfer smoothness', () => {
    const full = solveFullLapOptimalLine(s, {}, 7);
    expect(full).not.toBeNull();
    const fl = full!;
    expect(fl.points.length).toBe(s.alignedPoints.length);
    expect(fl.boundarySource).toBe('gps-envelope');
    // Workbench simulated limit lap & AI coach full-lap line are 100% unified (same trajectory + same ODE)
    expect(s.physicsLimitLapTime).toBeCloseTo(fl.lapTimeSec, 6);
    expect(s.simulatedLap.lapTime).toBeCloseTo(fl.lapTimeSec, 6);
    // Per-corner physical feasibility: simulated limit apex speed must not fall materially below proven PB apex speed
    for (const c of s.corners) {
      expect(c.idealMinSpeedKmh).toBeGreaterThanOrEqual(c.refMinSpeedKmh - 1.0);
    }
    // Closed-loop continuity: start and end lateral offsets & positions must connect seamlessly
    const first = fl.points[0];
    const last = fl.points[fl.points.length - 1];
    expect(Math.abs(first.offsetM - last.offsetM)).toBeLessThan(0.5);
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeLessThan(3.0);
    // Physical feasibility invariant: full-lap optimal line <= same-line ODE <= real PB
    // (Note: synthetic sampleSession PB uses 0ms step braking ignoring Kamm's circle, so same-line finite-jerk ODE sits within 0.4%)
    const pbTime = s.laps.find((l) => l.lapNumber === s.bestLapNumber)!.lapTime;
    expect(fl.sameLineLapTimeSec).toBeLessThanOrEqual(pbTime + 0.25);
    expect(fl.lapTimeSec).toBeLessThanOrEqual(fl.sameLineLapTimeSec + 1e-6);
    expect(fl.lapTimeSec).toBeLessThan(pbTime);
    expect(fl.lapTimeSec).toBeGreaterThan(pbTime * 0.78);
    expect(fl.totalLineGainSec).toBeGreaterThanOrEqual(0);
    // Per-corner line vs driving decomposition exists for corners
    const decompKeys = Object.keys(fl.cornerDecomposition);
    expect(decompKeys.length).toBeGreaterThanOrEqual(1);
    for (const k of decompKeys) {
      expect(fl.cornerDecomposition[k].lineGainSec).toBeGreaterThanOrEqual(0);
      expect(fl.cornerDecomposition[k].drivingGainSec).toBeGreaterThanOrEqual(0);
    }
    // Every point stays within corridor and reports valid weight-transfer %
    for (let i = 0; i < fl.points.length; i++) {
      expect(fl.points[i].offsetM).toBeGreaterThanOrEqual(fl.rightEdgeOff[i] - 0.1);
      expect(fl.points[i].offsetM).toBeLessThanOrEqual(fl.leftEdgeOff[i] + 0.1);
      expect(fl.points[i].weightTransferPct).toBeGreaterThanOrEqual(0);
      expect(fl.points[i].weightTransferPct).toBeLessThanOrEqual(100);
    }
    // Slicing linked consecutive corners from fullLapLine produces continuous coordinates
    if (s.corners.length >= 2) {
      const linked = buildCornerLineAnalysis(s, s.corners[0], 7, null, fl, s.corners[1])!;
      expect(linked.aiLine.points.length).toBeGreaterThan(10);
      expect(linked.aiLine.durationSec).toBeGreaterThan(1);
    }
  });
  it('diagnoses multi-lap corner stability, ranks volatility, and builds cross-lap speed overlays', () => {
    const report = buildSessionStabilityReport(s);
    expect(report.validLapNumbers.length).toBeGreaterThanOrEqual(3);
    expect(report.corners.length).toBe(s.corners.length);
    expect(report.rankedByVolatility.length).toBe(report.corners.length);
    expect(report.overallStabilityScore).toBeGreaterThanOrEqual(20);
    expect(report.overallStabilityScore).toBeLessThanOrEqual(100);
    expect(report.headline.length).toBeGreaterThan(10);
    for (const c of report.corners) {
      expect(c.laps.length).toBeGreaterThanOrEqual(3);
      expect(c.aiSpeedCurve.length).toBe(c.gridS.length);
      expect(c.bestDurationSec).toBeLessThanOrEqual(c.worstDurationSec);
      expect(c.sigmaSec).toBeGreaterThanOrEqual(0);
      expect(c.causes.length).toBeGreaterThanOrEqual(1);
      expect(c.primaryCause.title.length).toBeGreaterThan(4);
      for (const l of c.laps) {
        expect(l.speedCurve.length).toBe(c.gridS.length);
        expect(l.lossToBestSec).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('shares one unified satellite alignment offset across the entire venue and notifies subscribers', () => {
    const store = new Map<string, string>();
    const prevLS = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      let notified = 0;
      const unsub = subscribeSatelliteOffsetUpdates(() => {
        notified++;
      });
      // Two sessions at the same circuit ~30m apart share the same venue bucket
      expect(trackVenueKey(30.5812, 114.2214)).toBe(trackVenueKey(30.5815, 114.2211));
      saveSatelliteOffset(30.5812, 114.2214, { dxM: 2.35, dyM: -1.45 });
      expect(notified).toBe(1);
      expect(loadSatelliteOffset(30.5815, 114.2211)).toEqual({ dxM: 2.35, dyM: -1.45 });
      unsub();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLS });
    }
  });
  it('AI-refines a user rough-dragged turn on the centerline with valid direction, apex, and bounds', () => {
    const t0 = s.track.turns[0];
    const maxLen = s.track.centerline.at(-1)!.s;
    const minBound = 0;
    const maxBound = s.track.turns[1]?.entryS ?? maxLen;
    // Simulate a rough sloppy drag slightly shifted from the true corner
    const refined = aiRefineTurnOnCenterline(
      s.track.centerline,
      Math.max(minBound, t0.entryS - 4),
      Math.min(maxBound, t0.exitS + 5),
      minBound,
      maxBound,
    );
    expect(refined.entryS).toBeGreaterThanOrEqual(minBound);
    expect(refined.exitS).toBeLessThanOrEqual(maxBound);
    expect(refined.entryS).toBeLessThan(refined.apexS);
    expect(refined.apexS).toBeLessThan(refined.exitS);
    expect(refined.exitS - refined.entryS).toBeGreaterThanOrEqual(3);
    expect(Math.abs(refined.apexS - t0.apexS)).toBeLessThan(20);
    expect(['left', 'right', 'chicane']).toContain(refined.direction);
  });
  it('round-trips a track template JSON bundle with start/finish gate, turns, and satellite alignment', () => {
    const json = serializeTrackBundle(s.track, {
      provider: 'esri',
      offset: { dxM: 1.8, dyM: -2.4 },
    });
    const parsed = parseTrackBundle(json);
    expect(parsed.track.name).toBe(s.track.name);
    expect(parsed.track.turns.length).toBe(s.track.turns.length);
    expect(parsed.track.gate.center).toEqual(s.track.gate.center);
    expect(parsed.satellite?.provider).toBe('esri');
    expect(parsed.satellite?.offset).toEqual({ dxM: 1.8, dyM: -2.4 });
  });
});
