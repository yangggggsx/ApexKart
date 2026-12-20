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

export type AiRefinedTurn = {
  entryS: number;
  apexS: number;
  exitS: number;
  direction: Turn['direction'];
  peakRadiusM: number;
  confidence: 'high' | 'medium' | 'manual_fallback';
};

function snapHalfMeter(s: number, maxLen: number): number {
  const clamped = Math.max(0, Math.min(maxLen, s));
  if (Math.abs(clamped - maxLen) < 0.25) return maxLen;
  return Math.round(clamped * 2) / 2;
}

/**
 * AI-assisted corner detector/refiner operating on the track centerline.
 * Given a user's rough dragged span (or single click) and non-overlapping bounds,
 * computes signed Menger curvature along the centerline to precisely identify
 * turn direction (left / right / chicane), curvature-peak apex, and entry/exit stations.
 */
export function aiRefineTurnOnCenterline(
  centerline: Station[],
  roughStartS: number,
  roughEndS: number,
  minBoundS: number,
  maxBoundS: number,
): AiRefinedTurn {
  const n = centerline.length;
  const maxLen = centerline[n - 1]?.s ?? 0;
  const loBound = snapHalfMeter(Math.max(0, minBoundS), maxLen);
  const hiBound = snapHalfMeter(Math.min(maxLen, maxBoundS), maxLen);

  // Compute circular signed Menger curvature (positive = CCW = left, negative = CW = right)
  const rawK = new Float64Array(n);
  const w = Math.min(6, Math.max(2, Math.floor(n / 20)));
  for (let i = 0; i < n; i++) {
    const a = centerline[(i - w + n) % n];
    const b = centerline[i];
    const c = centerline[(i + w) % n];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const v3x = c.x - a.x;
    const v3y = c.y - a.y;
    const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) * Math.hypot(v3x, v3y);
    if (denom > 1e-4) {
      rawK[i] = (2 * (v1x * v2y - v1y * v2x)) / denom;
    }
  }
  // Light 5-point smoothing (~2.5m) to reject GPS micro-ripples without washing out chicanes
  const kappa = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += rawK[(i + k + n) % n];
    kappa[i] = sum / 5;
  }

  const idxOf = (s: number) => Math.max(0, Math.min(n - 1, Math.round(s * 2)));
  const rawLo = Math.min(roughStartS, roughEndS);
  const rawHi = Math.max(roughStartS, roughEndS);
  const isClick = rawHi - rawLo < 4;

  const coreLoS = Math.max(loBound, isClick ? rawLo - 18 : rawLo);
  const coreHiS = Math.min(hiBound, isClick ? rawHi + 18 : rawHi);
  const searchLoS = Math.max(loBound, coreLoS - 10);
  const searchHiS = Math.min(hiBound, coreHiS + 10);

  const coreLoIdx = idxOf(coreLoS);
  const coreHiIdx = idxOf(coreHiS);
  const searchLoIdx = idxOf(searchLoS);
  const searchHiIdx = idxOf(searchHiS);

  // Locate peak curvature inside the user's dragged core region
  let peakIdx = Math.round((coreLoIdx + coreHiIdx) * 0.5);
  let peakAbs = 0;
  let posPeakIdx = -1;
  let posPeak = 0;
  let negPeakIdx = -1;
  let negPeak = 0;
  for (let i = coreLoIdx; i <= coreHiIdx; i++) {
    const k = kappa[i];
    const ak = Math.abs(k);
    if (ak > peakAbs) {
      peakAbs = ak;
      peakIdx = i;
    }
    if (k > posPeak) {
      posPeak = k;
      posPeakIdx = i;
    }
    if (-k > negPeak) {
      negPeak = -k;
      negPeakIdx = i;
    }
  }

  // Fallback to slightly wider search window if user dragged just off the apex
  if (peakAbs < 0.012) {
    for (let i = searchLoIdx; i <= searchHiIdx; i++) {
      const ak = Math.abs(kappa[i]);
      if (ak > peakAbs) {
        peakAbs = ak;
        peakIdx = i;
      }
    }
  }

  const sigThresh = Math.max(0.012, peakAbs * 0.28);
  let posCount = 0;
  let negCount = 0;
  let posSum = 0;
  let negSum = 0;
  for (let i = coreLoIdx; i <= coreHiIdx; i++) {
    if (kappa[i] > sigThresh) {
      posCount++;
      posSum += kappa[i];
    } else if (kappa[i] < -sigThresh) {
      negCount++;
      negSum += -kappa[i];
    }
  }

  let direction: Turn['direction'] = 'left';
  if (posCount >= 3 && negCount >= 3 && posPeak >= 0.014 && negPeak >= 0.014) {
    direction = 'chicane';
  } else if (negSum > posSum || (negSum === posSum && kappa[peakIdx] < 0)) {
    direction = 'right';
  }

  const confidence: AiRefinedTurn['confidence'] =
    peakAbs >= 0.025 ? 'high' : peakAbs >= 0.012 ? 'medium' : 'manual_fallback';

  let entryIdx = coreLoIdx;
  let exitIdx = coreHiIdx;
  let apexIdx = peakIdx;

  if (confidence !== 'manual_fallback') {
    const edgeThresh = Math.max(0.008, peakAbs * 0.22);
    const startSeed =
      direction === 'chicane' && posPeakIdx >= 0 && negPeakIdx >= 0
        ? Math.min(posPeakIdx, negPeakIdx)
        : peakIdx;
    const endSeed =
      direction === 'chicane' && posPeakIdx >= 0 && negPeakIdx >= 0
        ? Math.max(posPeakIdx, negPeakIdx)
        : peakIdx;

    if (direction === 'chicane' && posPeakIdx >= 0 && negPeakIdx >= 0) {
      apexIdx = Math.round((posPeakIdx + negPeakIdx) * 0.5);
    }

    // Walk backward from startSeed until curvature relaxes cleanly
    let below = 0;
    let cur = startSeed;
    const minSearchIdx = idxOf(Math.max(loBound, coreLoS - 12));
    while (cur > minSearchIdx) {
      cur--;
      if (Math.abs(kappa[cur]) < edgeThresh) {
        below++;
        if (below >= 3) break;
      } else {
        below = 0;
      }
    }
    entryIdx = Math.max(idxOf(loBound), cur - 4); // ~2m turn-in buffer

    // Walk forward from endSeed until curvature relaxes cleanly
    below = 0;
    cur = endSeed;
    const maxSearchIdx = idxOf(Math.min(hiBound, coreHiS + 12));
    while (cur < maxSearchIdx) {
      cur++;
      if (Math.abs(kappa[cur]) < edgeThresh) {
        below++;
        if (below >= 3) break;
      } else {
        below = 0;
      }
    }
    exitIdx = Math.min(idxOf(hiBound), cur + 4); // ~2m exit unwind buffer
  }

  let entryS = snapHalfMeter(centerline[entryIdx]?.s ?? coreLoS, maxLen);
  let exitS = snapHalfMeter(centerline[exitIdx]?.s ?? coreHiS, maxLen);
  let apexS = snapHalfMeter(centerline[apexIdx]?.s ?? (entryS + exitS) * 0.5, maxLen);

  // Enforce strict validateTrack invariants: loBound <= entryS < apexS < exitS <= hiBound & span >= 3m
  entryS = Math.max(loBound, Math.min(hiBound - 3, entryS));
  exitS = Math.min(hiBound, Math.max(entryS + 3, exitS));
  if (apexS <= entryS) apexS = snapHalfMeter(entryS + (exitS - entryS) * 0.45, maxLen);
  if (apexS >= exitS) apexS = snapHalfMeter(entryS + (exitS - entryS) * 0.55, maxLen);
  if (apexS <= entryS) apexS = snapHalfMeter(entryS + 0.5, maxLen);
  if (apexS >= exitS) apexS = snapHalfMeter(exitS - 0.5, maxLen);

  return {
    entryS,
    apexS,
    exitS,
    direction,
    peakRadiusM: peakAbs > 1e-4 ? +(1 / peakAbs).toFixed(1) : 999,
    confidence,
  };
}

export type TrackExportBundle = {
  format: 'apexkart.track.v1';
  exportedAt: string;
  track: TrackModel;
  satellite?: {
    provider?: 'esri' | 'gaode' | 'none';
    offset?: { dxM: number; dyM: number };
  };
};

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

export function upsertTrack(model: TrackModel) {
  validateTrack(model);
  const tracks = readTracks().filter((t) => t.name !== model.name);
  localStorage.setItem(trackKey, JSON.stringify([...tracks, model]));
}

export function serializeTrackBundle(
  model: TrackModel,
  satellite?: TrackExportBundle['satellite'],
): string {
  validateTrack(model);
  const bundle: TrackExportBundle = {
    format: 'apexkart.track.v1',
    exportedAt: new Date().toISOString(),
    track: model,
    ...(satellite ? { satellite } : {}),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseTrackBundle(jsonText: string): {
  track: TrackModel;
  satellite?: TrackExportBundle['satellite'];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON 文件格式错误，无法解析。');
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('无效的赛道模板文件。');
  }
  const obj = raw as Record<string, unknown>;
  const track = (obj.format === 'apexkart.track.v1' && obj.track ? obj.track : obj) as TrackModel;
  validateTrack(track);

  let satellite: TrackExportBundle['satellite'];
  if (obj.satellite && typeof obj.satellite === 'object') {
    const sat = obj.satellite as Record<string, unknown>;
    const provider =
      sat.provider === 'esri' || sat.provider === 'gaode' || sat.provider === 'none'
        ? sat.provider
        : undefined;
    const off = sat.offset as Record<string, unknown> | undefined;
    const offset =
      off && Number.isFinite(off.dxM) && Number.isFinite(off.dyM)
        ? { dxM: Number(off.dxM), dyM: Number(off.dyM) }
        : undefined;
    if (provider || offset) {
      satellite = { ...(provider ? { provider } : {}), ...(offset ? { offset } : {}) };
    }
  }
  return { track, satellite };
}
