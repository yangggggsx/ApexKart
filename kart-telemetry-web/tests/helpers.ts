import { runFullAnalysis, type AnalysisConfig } from '../src/telemetry/analyzeSession';
import { generateSampleDragyVbo } from '../src/telemetry/sampleSession';

export const sample = {
  fileName: 'sample.vbo',
  fileText: generateSampleDragyVbo(),
  parseOptions: { coordFormat: 'auto' as const, invertLongitude: true },
};

export function run(overrides: Partial<AnalysisConfig> = {}) {
  return runFullAnalysis({ ...sample, ...overrides });
}

export const scale = (6378137 * Math.PI) / 180;
export function csv(count: number, point: (i: number) => number[]) {
  return {
    fileName: 'track.csv',
    fileText:
      'time,lat,lon,speed\n' +
      Array.from({ length: count }, (_, i) => {
        const [time, x, y, speed] = point(i);
        return [
          time,
          38 + y / scale,
          -90 + x / (scale * Math.cos((38 * Math.PI) / 180)),
          speed,
        ].join(',');
      }).join('\n'),
  };
}
export const circle = (r = 25, v = 13) =>
  csv(1101, (i) => {
    const angle = (i * v) / (10 * r);
    return [i / 10, r * Math.cos(angle), r * Math.sin(angle), v * 3.6];
  });
