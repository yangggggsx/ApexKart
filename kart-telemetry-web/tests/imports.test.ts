import { expect, it } from 'vitest';
import { parseCsv, parseVbo } from '../src/telemetry/vboParser';
import { processSessionPhysics } from '../src/telemetry/physics';
import { csv, scale, sample } from './helpers';

function vbo(header = 'velocity kmh', speed = 36, units = '', format = 'minutes') {
  const data = Array.from({ length: 20 }, (_, i) => {
    const t = i < 10 ? (235959 + i / 10).toFixed(2) : ((i - 10) / 10).toFixed(2).padStart(9, '0');
    const lat = 38.1 + i / scale;
    const pos =
      format === 'degrees'
        ? [lat, -91.2]
        : format === 'ddmm'
          ? [3800 + (lat - 38) * 60, 9112]
          : [lat * 60, 5472];
    return [12, t, ...pos, speed, 0, 120, 0].join(' ');
  });
  return [
    '[header]',
    header,
    'vertical velocity m/s',
    '[channel units]',
    units,
    '[column names]',
    'sats time lat long velocity heading height vertvel',
    '[data]',
    ...data,
  ].join('\n');
}
it.each([
  ['velocity kmh', 36, 'mph'],
  ['velocity m/s', 10, ''],
  ['velocity mph', 36 / 1.609344, ''],
  ['velocity', 10, 'm/s'],
  ['velocity', 10, 'count s min min m/s deg m kmh'],
] as const)('parses only the speed channel %s %s %s', (header, speed, units) => {
  const a = parseVbo(vbo(header, speed, units), 'unit.vbo');
  expect(a.samples[0].velocityKmh).toBeCloseTo(36, 7);
  expect(a.samples[19].time).toBeCloseTo(1.9, 7);
  expect(a.sampleRateHz).toBe(10);
});

it.each([
  ['minutes', 'racelogic_minutes'],
  ['degrees', 'decimal_deg'],
  ['ddmm', 'ddmm'],
] as const)('decodes %s coordinates and W longitude', (format, coordFormat) => {
  const a = parseVbo(vbo('velocity kmh', 36, '', format), 'track.vbo', {
    coordFormat,
    invertLongitude: true,
  });
  expect(a.samples[0].lat).toBeCloseTo(38.1, 8);
  expect(a.samples[0].lon).toBeCloseTo(-91.2, 8);
  expect(processSessionPhysics(a).samples.at(-1)!.sessionDist).toBeCloseTo(19, 4);
});
it('detects sample minutes and preserves midnight and minute carry', () => {
  expect(sample.fileText).not.toMatch(/014 \d{4}60\.00 /);
  const a = parseVbo(sample.fileText, 'demo.vbo');
  expect(a.detectedCoordFormat).toBe('racelogic_minutes');
  expect(a.samples[0].lon).toBeCloseTo(121.184, 2);
  expect(a.quality.gapCount).toBe(0);
  expect(parseVbo(sample.fileText.replace('142500.00', '142460.00'), 'old.vbo').samples).toEqual(
    a.samples,
  );
});

const straight = csv(21, (i) => [i / 10, i, 0, 36]).fileText;
it('does not invent a CSV time channel', () => {
  expect(() => parseCsv(straight.replace('time,', ''), 'bad.csv')).toThrow(/时间戳/);
  expect(() => parseCsv(straight.replace('0.1,', ','), 'bad.csv')).toThrow(/时间戳/);
});
it('supports elapsed milliseconds and derives speed only when missing', () => {
  const text = csv(21, (i) => [100 * i, i, 0, NaN]).fileText.replace('time', 'time_ms');
  const p = parseCsv(text, 'time.csv');
  expect(p.sampleRateHz).toBe(10);
  expect(p.quality.derivedSpeedPoints).toBe(21);
  expect(processSessionPhysics(p).samples[10].speedKmh).toBeCloseTo(36, 4);
});
it('deduplicates identical timestamps, but rejects conflicting duplicates and reversed clocks', () => {
  const lines = straight.split('\n');
  lines.splice(3, 0, lines[2]);
  const a = parseCsv(lines.join('\n'), 'duplicate.csv');
  expect(a.quality.duplicateTimes).toBe(1);
  expect(a.samples).toHaveLength(21);
  expect(() => parseCsv(straight.replace('0.2,', '0.1,'), 'conflict.csv')).toThrow(/重复/);
  expect(() => parseCsv(straight.replace('0.2,', '0.05,'), 'reverse.csv')).toThrow(/逆序/);
});
it('flags gaps and variable sampling intervals', () => {
  const a = parseCsv(csv(20, (i) => [i / 10 + (i > 9 ? 0.6 : 0), i, 0, 36]).fileText, 'gaps.csv');
  expect(a.quality.gapCount).toBe(1);
  expect(a.quality.maxIntervalSec).toBeCloseTo(0.7);
  expect(a.quality.jitterPct).toBeCloseTo(100 / 19);
});
it('rejects jumps, out-of-range coordinates and sustained speed disagreement', () => {
  expect(() =>
    parseCsv(csv(20, (i) => [i / 10, i === 5 ? 100 : i, 0, 36]).fileText, 'jump.csv'),
  ).toThrow(/跳变/);
  expect(() => parseCsv(straight.replace('38,', '98,'), 'range.csv')).toThrow(/越界/);
  expect(() => parseCsv(csv(20, (i) => [i / 10, i, 0, 120]).fileText, 'speed.csv')).toThrow(/位移/);
});
it('supports elapsed clocks and keeps vertical speed out of CSV velocity', () => {
  const text =
    'time,lat,lon,vertical speed,speed m/s\n' +
    Array.from({ length: 16 }, (_, i) =>
      ['00:00:' + (i / 10).toFixed(1), 38 + i / scale, -90, 1, 10].join(','),
    ).join('\n');
  const a = parseCsv(text, 'timer.csv');
  expect(a.sampleRateHz).toBe(10);
  expect(a.samples[10].velocityKmh).toBe(36);
});
