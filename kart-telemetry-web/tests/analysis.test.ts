import { expect, it, describe } from 'vitest';
import { readFileSync } from 'node:fs';
import { NoValidLapError, sampleAtSessionTime } from '../src/telemetry/analyzeSession';
import { comparisonGaps } from '../src/telemetry/coachEngine';
import { currentLapAt, videoLaps } from '../src/telemetry/videoTimeline';
import { parseVbo } from '../src/telemetry/vboParser';
import { processSessionPhysics } from '../src/telemetry/physics';
import { splitLaps } from '../src/telemetry/lapEngine';
import { availableAccelG, availableBrakeG, engineAccelAtSpeedG } from '../src/telemetry/vehicleDynamics';
import { SIM_LAP_NUMBER } from '../src/telemetry/types';
import { run, sample, csv, circle, scale } from './helpers';

const base = run();
describe('timing invariants', () => {
  it.each([1, 2, 3, 4, 5])('L%i vs itself has exactly zero difference', (n) => {
    const a = run({ referenceLapNumber: n, targetLapNumber: n });
    expect(a.corners.length).toBeGreaterThan(0);
    expect(
      a.alignedPoints.every(
        (p) => p.deltaT === 0 && p.speedDiffKmh === 0 && p.lateralOffsetM === 0,
      ),
    ).toBe(true);
    for (const c of a.corners) {
      expect(c.refMinSpeedKmh).toBe(c.targetMinSpeedKmh);
      expect(c.deltaSeconds).toBe(0);
    }
  });

  it.each([
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 1],
  ])('L%i vs L%i closes at actual crossing time', (r, t) => {
    const a = run({ referenceLapNumber: r, targetLapNumber: t });
    const end = a.alignedPoints.at(-1)!;
    expect(a.alignedPoints[0].deltaT).toBe(0);
    expect(end.deltaT).toBe(a.laps[t - 1].lapTime - a.laps[r - 1].lapTime);
    expect(end.s).toBeCloseTo(a.laps[2].distanceM, 7);
    expect(a.corners.map((c) => [c.entryS, c.apexS, c.exitS, c.direction])).toEqual(
      base.corners.map((c) => [c.entryS, c.apexS, c.exitS, c.direction]),
    );
    expect(a.theoreticalBestLapTime).toBe(base.theoreticalBestLapTime);
    expect(a.physicsLimitLapTime).toBe(base.physicsLimitLapTime);
    expect(a.alignedPoints.every((p, i, pts) => !i || p.targetTime >= pts[i - 1].targetTime)).toBe(
      true,
    );
  });

  it('does not fabricate a valid lap for a straight line or bad finish gate', () => {
    expect(() => run(csv(201, (i) => [i / 10, i, 0, 36]))).toThrow(NoValidLapError);
    expect(() =>
      run({ customGatePoints: { p1: { x: 900, y: 0 }, p2: { x: 900, y: 20 } } }),
    ).toThrow(NoValidLapError);
  });
  it('rejects parked data before spatial projection', () => {
    expect(() => run(csv(201, (i) => [i / 10, 0, 0, 0]))).toThrow(/静止/);
  });
  it('rejects a reversed gate', () => {
    const g = base.startFinishLine;
    const reversed = { ...g, direction: { dx: -g.direction.dx, dy: -g.direction.dy } };
    expect(splitLaps(base.allSamples, reversed)).toHaveLength(0);
  });
  it('matches a known circular period and curvature without inventing scrub', () => {
    const a = run(circle());
    expect(a.laps.length).toBeGreaterThan(2);
    for (const l of a.laps) expect(l.lapTime).toBeCloseTo((2 * Math.PI * 25) / 13, 3);
    expect(a.allSamples[200].curvature).toBeCloseTo(1 / 25, 4);
    expect(a.allSamples[200].latG).toBeCloseTo(13 ** 2 / (9.80665 * 25), 3);
    expect(a.allSamples.every((p) => p.driverState !== 'scrub')).toBe(true);
    expect(a.insights.some((i) => i.category === 'scrub')).toBe(false);
    expect(a.brakeSource).toBe('默认值');
  });
  it('marks a lap spanning a gap invalid and never selects it', () => {
    const [head, body] = sample.fileText.split('[data]\n');
    const rows = body.split('\n');
    rows.splice(Math.round((base.laps[2].startTime + 5) * 10), 3);
    const a = run({
      fileText: head + '[data]\n' + rows.join('\n'),
      customGatePoints: base.startFinishLine,
      referenceLapNumber: 3,
      targetLapNumber: 3,
    });
    expect(a.quality.gapCount).toBe(1);
    expect(a.laps[2].isValidFlyingLap).toBe(false);
    expect([a.targetLapNumber, a.referenceLapNumber, a.bestLapNumber]).not.toContain(3);
  });
});

describe('comparison, model and video isolation', () => {
  it('uses the actual PB independent of reference and a single model gap', () => {
    const a = run({ referenceLapNumber: 2, targetLapNumber: 4 });
    expect(a.bestLapNumber).toBe(3);
    expect(comparisonGaps(a).pbGap).toBeCloseTo(0.099, 3);
    const insight = a.insights.find((i) => i.id === 'session-physics-limit')!;
    expect(insight.timeImpactSec).toBe(comparisonGaps(a).modelGap);
    expect(insight.title).toContain(comparisonGaps(a).modelGap.toFixed(2));
    expect(base.insights.find((i) => i.cornerId === 'T1')?.actionTip).toContain('入口');
    expect(JSON.stringify(a.insights)).not.toMatch(/晚刹|绝对空间|推迟/);
  });
  it.each([circle(42, 25), { fileName: 'bad.csv', fileText: 'not a log' }])(
    'ignores an unrelated or malformed external file',
    (file) => {
      const a = run({ externalRefFile: file, referenceLapNumber: 0 });
      expect(a.externalRefSourceName).toBeNull();
      expect(a.quality.warnings.join('')).toContain('已忽略');
      expect(a.referenceLapNumber).toBe(base.referenceLapNumber);
      expect(a.physicsLimitLapTime).toBe(base.physicsLimitLapTime);
      expect(a.sessionGripLimitG).toBe(base.sessionGripLimitG);
      expect(a.sessionBrakeLimitG).toBe(base.sessionBrakeLimitG);
      expect(a.theoreticalBestLapTime).toBe(base.theoreticalBestLapTime);
    },
  );
  it('keeps a same-track external reference out of the model, PB, cuts and HUD', () => {
    const a = run({ externalRefFile: sample });
    expect(a.referenceLapNumber).toBe(0);
    expect(a.externalResidualM).toBeCloseTo(0, 8);
    expect(a.physicsLimitLapTime).toBe(base.physicsLimitLapTime);
    expect(a.theoreticalBestLapTime).toBe(base.theoreticalBestLapTime);
    expect(a.alignedPoints.every((p) => Math.abs(p.deltaT) < 0.001)).toBe(true);
    expect(videoLaps(a.laps).map((l) => l.lapNumber)).toEqual([1, 2, 3, 4, 5]);
    expect(currentLapAt(a.laps, a.laps[0].startTime + 5)?.lapNumber).toBe(3);
    expect(currentLapAt(a.laps, a.laps[2].startTime)?.lapNumber).toBe(2);
    expect(sampleAtSessionTime(a.allSamples, -1)).toBeNull();
    expect(sampleAtSessionTime(a.allSamples, 1e6)).toBeNull();
  });
});

it('reads a 25 Hz real VBOX log and matches the recorded 1m54.62s best lap', () => {
  const fileText = readFileSync('tests/fixtures/road-america.vbo', 'utf8');
  const auto = run({ fileText });
  expect(auto.laps).toHaveLength(2);
  expect(auto.laps[auto.bestLapNumber - 1].lapTime).toBeCloseTo(114.62, 2);
  const log = parseVbo(fileText, 'road-america.vbo');
  expect(log.sampleRateHz).toBe(25);
  expect(log.samples).toHaveLength(5951);
  const { originLat, originLon } = processSessionPhysics(log);
  // Horizontal gate through the Start coordinate in the original [laptiming] section.
  const x = (-5279.37827 / 60 - originLon) * scale * Math.cos((originLat * Math.PI) / 180);
  const y = (2627.87441 / 60 - originLat) * scale;
  const a = run({ fileText, customGatePoints: { p1: { x: x - 20, y }, p2: { x: x + 20, y } } });
  expect(a.laps).toHaveLength(2);
  expect(a.laps[1].lapTime).toBeCloseTo(114.62, 2);
  expect(a.laps[1].distanceM).toBeGreaterThan(6400);
  expect(a.laps[1].maxSpeedKmh).toBeGreaterThan(240);
  expect(a.laps[1].maxSpeedKmh).toBeLessThan(320);
  // Real human 25Hz VBOX telemetry: unified first-principles ODE limit must be strictly <= real PB and realistic
  expect(a.physicsLimitLapTime).toBeLessThanOrEqual(a.laps[1].lapTime);
  expect(a.physicsLimitLapTime).toBeGreaterThan(a.laps[1].lapTime * 0.85);
});

it('keeps substantially faster same-track data out of the local model and sector pool', () => {
  const ext = csv(base.allSamples.length, (i) => {
    const s = base.allSamples[i];
    return [
      s.time / 1.2,
      (s.lon + 90) * scale * Math.cos((38 * Math.PI) / 180),
      (s.lat - 38) * scale,
      s.velocityKmh * 1.2,
    ];
  });
  const a = run({ externalRefFile: ext });
  expect(a.referenceLapNumber).toBe(0);
  expect(a.laps[0].lapTime).toBeLessThan(base.laps[2].lapTime - 6);
  expect(a.sessionGripLimitG).toBe(base.sessionGripLimitG);
  expect(a.physicsLimitLapTime).toBe(base.physicsLimitLapTime);
  expect(a.theoreticalBestLapTime).toBe(base.theoreticalBestLapTime);
  expect(a.corners.every((c) => c.bestSegmentLapNumber !== 0)).toBe(true);
});

it('supports selecting the simulated physics-limit lap as benchmark or target', () => {
  const asRef = run({ referenceLapNumber: SIM_LAP_NUMBER, targetLapNumber: 2 });
  expect(asRef.referenceLapNumber).toBe(SIM_LAP_NUMBER);
  expect(asRef.targetLapNumber).toBe(2);
  expect(asRef.simulatedLap.lapTime).toBeCloseTo(asRef.physicsLimitLapTime, 6);
  expect(asRef.alignedPoints.at(-1)?.deltaT).toBeCloseTo(
    asRef.laps[1].lapTime - asRef.physicsLimitLapTime,
    5,
  );
  expect(asRef.alignedPoints.some((p) => p.refBrake > 0)).toBe(true);
  expect(asRef.alignedPoints.some((p) => p.refThrottle > 50)).toBe(true);

  const asTarget = run({ referenceLapNumber: 3, targetLapNumber: SIM_LAP_NUMBER });
  expect(asTarget.targetLapNumber).toBe(SIM_LAP_NUMBER);
  expect(asTarget.alignedPoints.at(-1)?.deltaT).toBeCloseTo(
    asTarget.physicsLimitLapTime - asTarget.laps[2].lapTime,
    5,
  );
});

it('identifies a physically monotonic vehicle dynamics model with strict friction-ellipse coupling', () => {
  const vm = base.vehicleModel;
  expect(vm.steadyLatGripG).toBeGreaterThan(0.6);
  expect(vm.pureBrakeLimitG).toBeGreaterThan(0.4);
  expect(vm.brakeEllipseExp).toBeGreaterThanOrEqual(1.35);
  expect(vm.brakeEllipseExp).toBeLessThanOrEqual(2.15);
  expect(vm.effectivePowerWPerKg).toBeGreaterThan(15);
  expect(vm.accelCurve.length).toBeGreaterThanOrEqual(3);
  // Acceleration curve must be monotonically non-increasing with speed
  for (let i = 1; i < vm.accelCurve.length; i++) {
    expect(vm.accelCurve[i].maxLongG).toBeLessThanOrEqual(vm.accelCurve[i - 1].maxLongG + 1e-6);
  }
  // Friction ellipse (TUM GGV): braking drops sharply at 95% lateral load;
  // power-limited kart exit accel decreases from induced cornering drag at 95% and saturates to 0 at 100% lateral grip
  const lat55 = Math.max(vm.lowSpeedLatGripG, vm.highSpeedLatGripG);
  const pureBrake = availableBrakeG(vm, 55, 0).brakeG;
  const trailBrake = availableBrakeG(vm, 55, lat55 * 0.95).brakeG;
  expect(trailBrake).toBeLessThan(pureBrake * 0.5);
  const pureAccel = availableAccelG(vm, 55, 0).accelG;
  const cornerAccel95 = availableAccelG(vm, 55, lat55 * 0.95).accelG;
  const cornerAccelSat = availableAccelG(vm, 55, lat55).accelG;
  expect(cornerAccel95).toBeLessThan(pureAccel);
  expect(cornerAccelSat).toBeLessThan(pureAccel * 0.5);

  // Smooth asymptotic power-drag longitudinal physics:
  // 1) Strictly decreasing straight acceleration that smoothly reaches 0 at terminalSpeedKmh (no artificial positive floor)
  // 2) Negative net acceleration (aero drag bleed) above terminalSpeedKmh
  // 3) No artificial dead-flat top-speed plateau on the simulated straight speed trace
  expect(vm.terminalSpeedKmh).toBeGreaterThan(vm.topSpeedKmh);
  const aLow = engineAccelAtSpeedG(vm, 30);
  const aMid = engineAccelAtSpeedG(vm, 55);
  const aHigh = engineAccelAtSpeedG(vm, vm.topSpeedKmh);
  const aTerm = engineAccelAtSpeedG(vm, vm.terminalSpeedKmh);
  const aOver = engineAccelAtSpeedG(vm, vm.terminalSpeedKmh * 1.05);
  expect(aLow).toBeGreaterThan(aMid);
  expect(aMid).toBeGreaterThan(aHigh);
  expect(Math.abs(aTerm)).toBeLessThan(0.002);
  expect(aOver).toBeLessThan(0);

  let maxFlatRun = 0;
  let curFlatRun = 0;
  for (let i = 1; i < base.alignedPoints.length; i++) {
    const prev = base.alignedPoints[i - 1].idealSpeedKmh;
    const cur = base.alignedPoints[i].idealSpeedKmh;
    if (cur >= vm.topSpeedKmh * 0.96 && Math.abs(cur - prev) < 0.005) {
      curFlatRun++;
      if (curFlatRun > maxFlatRun) maxFlatRun = curFlatRun;
    } else {
      curFlatRun = 0;
    }
  }
  expect(maxFlatRun).toBeLessThan(6);

  // Smooth pedal-transition arcs: no razor-sharp C0 sawtooth /\ or \/ kinks in idealSpeedKmh
  let maxSecondDiff = 0;
  for (let i = 1; i < base.alignedPoints.length - 1; i++) {
    const d2 = Math.abs(
      base.alignedPoints[i + 1].idealSpeedKmh -
        2 * base.alignedPoints[i].idealSpeedKmh +
        base.alignedPoints[i - 1].idealSpeedKmh,
    );
    if (d2 > maxSecondDiff) maxSecondDiff = d2;
  }
  expect(maxSecondDiff).toBeLessThan(0.65);

  // Kart powertrain pickup lag & solid-axle cornering scrub create realistic U-shaped hairpin valleys
  expect(vm.powerPickupLagSec).toBeGreaterThanOrEqual(0.06);
  expect(vm.powerPickupLagSec).toBeLessThanOrEqual(0.55);
  expect(vm.cornerScrubCoeff).toBeGreaterThanOrEqual(0.04);
  expect(vm.cornerScrubCoeff).toBeLessThanOrEqual(0.11);
  const fullClutchExit = availableAccelG(vm, 38, lat55 * 0.75, 1.0).accelG;
  const spoolingClutchExit = availableAccelG(vm, 38, lat55 * 0.75, 0.35).accelG;
  expect(spoolingClutchExit).toBeLessThan(fullClutchExit);

  // High-speed chicane/kink scrub (e.g. T3 flick at end of main straight before T4):
  // even at 100% full throttle near straight top speed, high lateral steering load must physically scrub off speed (< 0).
  const highSpeedChicaneAccel = availableAccelG(vm, vm.topSpeedKmh * 0.99, lat55 * 0.88, 1.0).accelG;
  expect(highSpeedChicaneAccel).toBeLessThan(0);

  // Scrub-compensated pedal inference: turning friction drag at high lateral G must NOT falsely trigger braking
  // or drop throttle to 0%, and real straights should maintain clean flat-out 100% throttle plateaus.
  const highLatMildDecel = base.allSamples.filter(
    (p) => Math.abs(p.latG) >= 0.95 && p.longG >= -0.14 && p.longG <= -0.04,
  );
  if (highLatMildDecel.length > 0) {
    const falselyBraking = highLatMildDecel.filter((p) => p.inferredBrake > 0).length;
    expect(falselyBraking).toBe(0);
  }
  const flatOutStraight = base.allSamples.filter(
    (p) => Math.abs(p.latG) < 0.2 && p.longG > 0.08 && p.speedKmh > 45,
  );
  expect(flatOutStraight.length).toBeGreaterThan(20);
  const fullThrottleShare =
    flatOutStraight.filter((p) => p.inferredThrottle === 100).length / flatOutStraight.length;
  expect(fullThrottleShare).toBeGreaterThan(0.7);
});
