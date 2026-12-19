import { generateSampleDragyVbo } from '../telemetry/sampleSession';
import { runFullAnalysis } from '../telemetry/analyzeSession';
import { summarize } from './model';

// Preview is deliberately disconnected from the archive and uses the same timing pipeline.
export function preview() {
  const parseOptions = { coordFormat: 'auto' as const, invertLongitude: true };
  const sample = runFullAnalysis({
    fileName: 'example.vbo',
    fileText: generateSampleDragyVbo(),
    parseOptions,
  });
  const course = { id: 'demo', model: { ...sample.track, name: '示例赛道' } };
  const rows = [0.975, 0.99, 1].map((pace, i) => {
    const day = ['2026-12-03', '2026-12-10', '2026-12-17'][i];
    const fileText =
      'time,lat,lon,speed\n' +
      sample.allSamples
        .map((p) => [p.time / pace, p.lat, p.lon, p.velocityKmh * pace].join(','))
        .join('\n');
    const fileName = '模拟训练 ' + (i + 1) + '.csv';
    const session = runFullAnalysis({ fileText, fileName, track: course.model, parseOptions });
    return summarize(
      { fileName, parseOptions, id: 'demo' + i, day, trackId: course.id, created: i, note: '' },
      session,
    );
  });
  return { course, rows };
}
