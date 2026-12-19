import { runFullAnalysis } from '../telemetry/analyzeSession';
import {
  trainingSignal,
  trainingTolerance,
  quantile,
  limitations,
  type Goal,
} from '../telemetry/personalCoach';
import { validateTrack, trackFit, type TrackModel } from '../telemetry/trackModel';
import { parseTelemetryFile } from '../telemetry/vboParser';
import { processSessionPhysics } from '../telemetry/physics';
import { splitLaps } from '../telemetry/lapEngine';
import type { ParseOptions, SessionAnalytics } from '../telemetry/types';

export type Source = { fileName: string; fileText: string; parseOptions: ParseOptions };
export type Metadata = Omit<Source, 'fileText'> & {
  id: string;
  trackId: string;
  day: string;
  note: string;
  created: number;
};
export type Course = { id: string; model: TrackModel };
export type Catalog = { entries: Entry[]; courses: Course[] };
export type Entry = ReturnType<typeof summarize>;
export type Item = { entry: Entry; course: Course; fileText: string };
const median = (v: number[]) => quantile(v, 0.5);
export const chronological = (a: Entry, b: Entry) =>
  a.day.localeCompare(b.day) || a.created - b.created || a.id.localeCompare(b.id);
export const validDay = (d: string) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
export function trainingDay(file: Pick<File, 'name' | 'lastModified'>, text: string) {
  const header = text.slice(0, 8192);
  const vbo = header.match(/File created on\s+(\d\d?)\/(\d\d?)\/(\d{4})/i);
  const iso = header.match(/<time>\s*(\d{4}-\d\d-\d\d)T/i);
  const filename = file.name.match(/(?:^|\D)((?:19|20)\d\d)[-_.]?(\d\d)[-_.]?(\d\d)(?!\d)/);
  const date = new Date(file.lastModified || Date.now());
  return (
    [
      iso?.[1],
      vbo && [vbo[3], vbo[2].padStart(2, '0'), vbo[1].padStart(2, '0')].join('-'),
      filename?.slice(1).join('-'),
    ].find((d): d is string => !!d && validDay(d)) ??
    new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  );
}
async function hash(s: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
}
export const logId = (text: string) => hash(text.replace(/\r\n?/g, '\n'));
export async function courseFor(model: TrackModel): Promise<Course> {
  validateTrack(model);
  const { originLat, originLon, gate, centerline, turns, splits } = model;
  const id = await hash(JSON.stringify([originLat, originLon, gate, centerline, turns, splits]));
  const name =
    model.name === '本场赛道'
      ? '赛道 ' + Math.round(centerline.at(-1)!.s) + ' m · ' + id.slice(0, 5)
      : model.name;
  return { id, model: { ...model, name } };
}

// Check the original time gate and direction first, then compare the entire layout.
export function matchTrack(source: Source, models: TrackModel[]) {
  if (!models.length) return;
  const parsed = parseTelemetryFile(source.fileText, source.fileName, source.parseOptions);
  let best: TrackModel | undefined,
    distance = Infinity;
  const latitudes = parsed.samples.map((p) => p.lat);
  const north = latitudes.reduce((a, b) => Math.max(a, b));
  const south = latitudes.reduce((a, b) => Math.min(a, b));
  for (const t of models) {
    // A remote gate cannot be crossed. Keep a generous margin for long gates.
    const gateLat = t.originLat + t.gate.center.y / 111319.49;
    const margin =
      (Math.hypot(t.gate.p2.x - t.gate.p1.x, t.gate.p2.y - t.gate.p1.y) + 100) / 111319.49;
    if (gateLat > north + margin || gateLat < south - margin) continue;
    try {
      const { samples } = processSessionPhysics(parsed, t);
      const pb = splitLaps(samples, t.gate, parsed.sampleRateHz)
        .filter((l) => l.isValidFlyingLap)
        .sort((a, b) => a.lapTime - b.lapTime)[0];
      if (!pb) continue;
      const error = trackFit(t, pb);
      if (error < distance) {
        best = t;
        distance = error;
      }
    } catch {
      continue;
    }
  }
  return best;
}
export function summarize(meta: Metadata, s: SessionAnalytics) {
  const laps = s.laps
    .filter((l) => l.sessionTag === 'current' && l.isValidFlyingLap)
    .map((l) => ({ n: l.lapNumber, time: l.lapTime }))
    .sort((a, b) => a.time - b.time);
  const values = laps.map((l) => l.time);
  const warnings = limitations(s);
  const tolerance = trainingTolerance(s, warnings.length > 0);
  // Reuse the coach's threshold without refitting its nearest-neighbour model on import.
  const turns = s.review.turns.map((t) => {
    const measure = (goal: Goal) => {
      const { eligible, values } = trainingSignal(t.runs, goal, tolerance);
      return { eligible, value: values.value };
    };
    const pace = measure('pace');
    return {
      id: t.id,
      median: pace.value,
      best: t.best.seconds,
      signals: { pace, steady: measure('steady'), exit: measure('exit') },
    };
  });
  return {
    ...meta,
    laps,
    pb: laps[0].time,
    median: median(values),
    spread: values.length >= 2 ? quantile(values, 0.75) - quantile(values, 0.25) : null,
    turns,
    warnings,
  };
}
export function earlier(entries: Entry[], current?: Entry) {
  return current
    ? entries
        .filter(
          (e) =>
            e.id !== current.id &&
            e.trackId === current.trackId &&
            e.day < current.day &&
            e.laps.length >= 3,
        )
        .sort(chronological)
    : [];
}
export function rank(entries: Entry[]) {
  return entries
    .flatMap((e) => e.laps.map((l) => ({ ...l, entry: e })))
    .sort((a, b) => a.time - b.time || chronological(a.entry, b.entry));
}
export function backup(entries: Entry[], courses: Course[], texts: string[]) {
  return JSON.stringify({
    format: 'apexkart.history',
    version: 1,
    courses,
    logs: entries.map(({ id, trackId, fileName, parseOptions, day, note, created }, i) => ({
      id,
      trackId,
      fileName,
      parseOptions,
      day,
      note,
      created,
      fileText: texts[i],
    })),
  });
}
export async function decodeBackup(json: string): Promise<Item[]> {
  const data = JSON.parse(json);
  const invalid = new Error('备份格式或内容校验失败');
  if (
    data?.format !== 'apexkart.history' ||
    data.version !== 1 ||
    !Array.isArray(data.courses) ||
    !Array.isArray(data.logs)
  )
    throw invalid;
  const tracks = new Map<string, Course>();
  for (const c of data.courses) {
    const course = await courseFor(c.model);
    if (course.id !== c.id || tracks.has(c.id)) throw invalid;
    tracks.set(c.id, course);
  }
  const seen = new Set<string>(),
    items: Item[] = [];
  for (const { id, trackId, fileText, fileName, parseOptions, day, note, created } of data.logs) {
    const course = tracks.get(trackId);
    if (
      !course ||
      seen.has(id) ||
      !validDay(day) ||
      typeof fileName !== 'string' ||
      !fileName ||
      typeof note !== 'string' ||
      note.length > 300 ||
      !Number.isSafeInteger(created) ||
      typeof fileText !== 'string' ||
      typeof parseOptions?.invertLongitude !== 'boolean' ||
      !['auto', 'ddmm', 'decimal_deg', 'racelogic_minutes'].includes(parseOptions.coordFormat) ||
      (await logId(fileText)) !== id
    )
      throw invalid;
    const s = runFullAnalysis({ fileText, fileName, parseOptions, track: course.model });
    items.push({
      course,
      fileText,
      entry: summarize({ id, trackId, fileName, parseOptions, day, note, created }, s),
    });
    seen.add(id);
  }
  return items;
}
