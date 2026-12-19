import type { CornerSegment, LapData, StartFinishLine } from './types';

export type Turn = Pick<CornerSegment, 'id' | 'name' | 'direction' | 'entryS' | 'apexS' | 'exitS'>;
export type Station = { x: number; y: number; s: number };
export type TrackModel = {
  version: 1;
  name: string;
  originLat: number;
  originLon: number;
  gate: StartFinishLine;
  centerline: Station[];
  lapCount: number;
  turns: Turn[];
  splits: number[];
};

export type LocalProjection = {
  lapNumber: number;
  grid: { x: number; y: number; s: number; elapsedTime: number; speedKmh: number }[];
};

function median(values: number[]) {
  const v = values.sort((a, b) => a - b);
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2;
}

// The local PB supplies station distances. Using a median at each station
// keeps a single wide or noisy line from defining the saved path.
export function makeTrack(
  origin: { originLat: number; originLon: number },
  gate: StartFinishLine,
  laps: LocalProjection[],
  corners: CornerSegment[],
): TrackModel {
  const centerline = laps[0].grid.map(({ s }, i) => ({
    s,
    x: median(laps.map((l) => l.grid[i].x)),
    y: median(laps.map((l) => l.grid[i].y)),
  }));
  const length = centerline.at(-1)!.s;
  return {
    version: 1,
    name: '本场赛道',
    originLat: origin.originLat,
    originLon: origin.originLon,
    gate,
    centerline,
    lapCount: laps.length,
    turns: corners.map(({ id, name, direction, entryS, apexS, exitS }) => ({
      id,
      name,
      direction,
      entryS,
      apexS,
      exitS,
    })),
    splits: [1, 2].map((k) => Math.round((length * k) / 3)),
  };
}

export function validateTrack(t: TrackModel) {
  const xy = (p: { x: number; y: number }) => Number.isFinite(p.x) && Number.isFinite(p.y);
  if (
    t.version !== 1 ||
    !t.name?.trim() ||
    t.name.length > 60 ||
    !(Math.abs(t.originLat) <= 90 && Math.abs(t.originLon) <= 180) ||
    !xy(t.gate.p1) ||
    !xy(t.gate.p2) ||
    !xy(t.gate.center) ||
    Math.abs(Math.hypot(t.gate.direction.dx, t.gate.direction.dy) - 1) > 0.01 ||
    !Number.isFinite(t.gate.direction.dx + t.gate.direction.dy) ||
    !Number.isInteger(t.lapCount) ||
    t.lapCount < 1 ||
    !Number.isFinite(t.originLat) ||
    !Number.isFinite(t.originLon)
  )
    throw new Error('模板名称或计时线无效。');
  const line = t.centerline;
  const length = line.at(-1)?.s;
  if (
    !length ||
    length < 1 ||
    length > 30000 ||
    line.length !== Math.ceil(length * 2) + 1 ||
    line.some((p, i) => !xy(p) || p.s !== Math.min(i / 2, length))
  )
    throw new Error('模板距离轴无效。');
  if (
    !Array.isArray(t.splits) ||
    t.splits.some((s, i) => !Number.isFinite(s) || s <= (t.splits[i - 1] ?? 0) || s >= length)
  )
    throw new Error('分段点须递增，且在起点与终点之间。');
  if (!Array.isArray(t.turns)) throw new Error('模板的弯道列表无效。');
  for (const [i, c] of t.turns.entries()) {
    const prev = t.turns[i - 1];
    if (
      c.id !== 'T' + (i + 1) ||
      !c.name.trim() ||
      c.name.length > 40 ||
      !['left', 'right', 'chicane'].includes(c.direction) ||
      ![c.entryS, c.apexS, c.exitS].every(
        (s) =>
          Number.isFinite(s) && s >= 0 && s <= length && (s === length || Number.isInteger(s * 2)),
      ) ||
      c.entryS >= c.apexS ||
      c.apexS >= c.exitS ||
      c.exitS - c.entryS < 3 ||
      (prev && prev.exitS > c.entryS)
    )
      throw new Error(
        '请检查 T' +
          (i + 1) +
          '。入口、弯心、出口须递增，按 0.5 m 刻度设置，长度至少 3 m，且不能与上一弯重叠。',
      );
  }
}

// Validate before projection. A nearby or shared timing line is insufficient.
export function trackFit(t: TrackModel, lap: LapData) {
  const length = t.centerline.at(-1)!.s;
  if (Math.abs(lap.distanceM / length - 1) > 0.08)
    throw new Error('赛道模板与本场圈长相差超过 8%。');
  const d: number[] = [];
  let j = 0;
  for (let i = 0; i <= 100; i++) {
    const p = t.centerline[Math.round(((t.centerline.length - 1) * i) / 100)];
    const s = lap.samples[0].sessionDist + (lap.distanceM * i) / 100;
    while (j + 2 < lap.samples.length && lap.samples[j + 1].sessionDist < s) j++;
    const a = lap.samples[j],
      b = lap.samples[j + 1];
    const u = (s - a.sessionDist) / (b.sessionDist - a.sessionDist || 1);
    d.push(Math.hypot(p.x - a.x - u * (b.x - a.x), p.y - a.y - u * (b.y - a.y)));
  }
  const p95 = d.sort((a, b) => a - b)[95];
  if (p95 > 15) throw new Error('赛道布局不匹配，位置差 P95 超过 15 m。');
  return p95;
}

export const trackKey = 'apexkart.tracks.v1';
export function readTracks(): TrackModel[] {
  const tracks: TrackModel[] = JSON.parse(localStorage.getItem(trackKey) ?? '[]');
  if (!Array.isArray(tracks)) throw new Error('模板存储格式错误。');
  tracks.forEach(validateTrack);
  return tracks;
}

export function saveTrack(model: TrackModel) {
  validateTrack(model);
  const tracks = readTracks();
  if (tracks.some((t) => t.name === model.name)) throw new Error('已有同名模板，请换个名字另存。');
  localStorage.setItem(trackKey, JSON.stringify([...tracks, model]));
}
