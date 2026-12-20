import { useState, useEffect, useRef } from 'react';
import { readTracks, trackFit, type TrackModel } from '../telemetry/trackModel';
import { runFullAnalysis, type AnalysisConfig } from '../telemetry/analyzeSession';
import type { ParseOptions, SessionAnalytics } from '../telemetry/types';
import {
  matchTrack,
  trainingDay,
  logId,
  courseFor,
  summarize,
  earlier,
  type Entry,
  type Source,
  type Catalog,
} from './model';
import { catalog, logText, save } from './storage';

export type Loaded = Source & {
  track?: TrackModel;
  ref?: Source;
  id?: string;
  day?: string;
  note?: string;
  existing?: boolean;
};
const unavailable = '本地历史不可用，请检查浏览器存储权限和剩余空间。仍可使用单场分析。';
const sourceOf = async (e: Entry) => ({
  fileText: await logText(e.id),
  fileName: e.fileName,
  parseOptions: e.parseOptions,
});
export async function reopen(data: Catalog, b: Entry, a?: Entry): Promise<Loaded> {
  const track = data.courses.find((c) => c.id === b.trackId)?.model;
  if (!track || (a && (a.id === b.id || a.trackId !== b.trackId)))
    throw new Error('请选择同一赛道的两场不同记录');
  const source = await sourceOf(b),
    ref = a ? await sourceOf(a) : undefined;
  if (ref && a) {
    const s = runFullAnalysis({ ...source, track, externalRefFile: ref });
    const lap = s.laps.find((l) => l.sessionTag === 'external_ref');
    if (!lap || Math.abs(lap.lapTime - a.pb) > 0.001)
      throw new Error('两场最快圈的轨迹未通过复核，无法叠加。');
  }
  return { ...source, track, ref, id: b.id, day: b.day, existing: true };
}
type Active = {
  id: string;
  day: string;
  note: string;
  track?: TrackModel;
  options: ParseOptions;
  gate?: AnalysisConfig['customGatePoints'];
  saved: boolean;
};
export function useArchive(
  session: SessionAnalytics | null,
  options: ParseOptions,
  track: TrackModel | undefined,
  gate: AnalysisConfig['customGatePoints'],
  source: { fileName: string; fileText: string },
) {
  const [data, setData] = useState<Catalog>({ entries: [], courses: [] });
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState<Active>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const refresh = async () => setData(await catalog());
  useEffect(() => {
    refresh()
      .catch(() => setMessage(unavailable))
      .finally(() => setReady(true));
  }, []);

  async function prepare(file: File, fileText: string): Promise<Loaded> {
    const original = { fileName: file.name, fileText, parseOptions: options };
    if (typeof indexedDB === 'undefined') return original;
    try {
      const id = await logId(fileText);
      const fresh = await catalog();
      setData(fresh);
      const prior = fresh.entries.find((e) => e.id === id);
      if (prior) return await reopen(fresh, prior);
      let templates: TrackModel[] = [];
      try {
        templates = readTracks();
      } catch {
        /* an unreadable manual template must not block imports */
      }
      const loaded = { ...original, id, day: trainingDay(file, fileText) };
      try {
        const known = matchTrack(original, [...fresh.courses.map((c) => c.model), ...templates]);
        if (known) return { ...loaded, track: known };
        // Freeze the new distance axis before computing the first day's corner stats.
        const first = runFullAnalysis(original);
        const course = await courseFor(first.track);
        trackFit(
          course.model,
          first.laps.find((l) => l.lapNumber === first.bestLapNumber)!,
        );
        return { ...loaded, track: course.model };
      } catch {
        return loaded;
      }
    } catch {
      return original;
    }
  }
  function activate(file: Loaded) {
    generation.current++;
    setBusy(false);
    setMessage(file.id ? (file.existing ? '已读取历史记录' : '') : unavailable);
    setActive(
      file.id && file.day
        ? {
            id: file.id,
            day: file.day,
            note: file.note ?? '',
            track: file.track,
            options: file.parseOptions,
            gate: null,
            saved: !!file.existing,
          }
        : undefined,
    );
  }
  const changed =
    active && (active.track !== track || active.options !== options || active.gate !== gate);
  const current = active?.saved ? data.entries.find((e) => e.id === active.id) : undefined;
  async function archive() {
    if (!active || !session) return;
    const token = ++generation.current;
    setBusy(true);
    try {
      const course = await courseFor(session.track);
      const fixed = track
        ? session
        : runFullAnalysis({ ...source, parseOptions: options, track: course.model });
      const entry = summarize(
        {
          id: active.id,
          day: active.day,
          fileName: source.fileName,
          parseOptions: options,
          trackId: course.id,
          note: active.note,
          created: Date.now(),
        },
        fixed,
      );
      if (token !== generation.current) return;
      await save({ entry, course, fileText: source.fileText });
      await refresh();
      if (token !== generation.current) return;
      setActive({ ...active, track, gate, options, saved: true });
      setMessage('已保存到本地历史');
    } catch (e) {
      if (token === generation.current)
        setMessage('未能保存本场。' + (e instanceof Error ? e.message : unavailable));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  async function persistTrackForVenue(nextTrack: TrackModel): Promise<number> {
    if (typeof indexedDB === 'undefined') return 0;
    const token = ++generation.current;
    setBusy(true);
    try {
      const fresh = await catalog();
      const targetCourse = await courseFor(nextTrack);
      const matchingCourseIds = new Set(
        fresh.courses
          .filter(
            (c) =>
              Math.hypot(
                c.model.originLat - nextTrack.originLat,
                c.model.originLon - nextTrack.originLon,
              ) < 0.02,
          )
          .map((c) => c.id),
      );
      if (active?.id) {
        const curEntry = fresh.entries.find((e) => e.id === active.id);
        if (curEntry) matchingCourseIds.add(curEntry.trackId);
      }
      const affected = fresh.entries.filter((e) => matchingCourseIds.has(e.trackId));
      let updatedCount = 0;
      for (const row of affected) {
        try {
          const text = await logText(row.id);
          const reanalyzed = runFullAnalysis({
            fileName: row.fileName,
            fileText: text,
            parseOptions: row.parseOptions,
            track: nextTrack,
          });
          const nextEntry = summarize(
            {
              id: row.id,
              day: row.day,
              fileName: row.fileName,
              parseOptions: row.parseOptions,
              trackId: targetCourse.id,
              note: row.note,
              created: row.created,
            },
            reanalyzed,
          );
          await save({ entry: nextEntry, course: targetCourse, fileText: text });
          updatedCount++;
        } catch {
          // Skip an entry whose layout doesn't fit this track template
        }
      }
      if (token !== generation.current) return updatedCount;
      await refresh();
      if (token !== generation.current) return updatedCount;
      setActive((prev) =>
        prev ? { ...prev, track: nextTrack, gate: null, saved: true } : prev,
      );
      if (updatedCount > 0) {
        setMessage(`已永久同步赛道起终点与分段至本地历史（${updatedCount} 场）`);
      }
      return updatedCount;
    } catch {
      return 0;
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  // Auto-save newly imported sessions, AND auto-save when user redraws a custom Start/Finish gate
  useEffect(() => {
    if (!active || !session) return;
    const gateUpdated = gate !== null && active.gate !== gate;
    if (!active.saved || gateUpdated) {
      void archive();
    }
  }, [active, options, track, gate, session]);
  return {
    data,
    ready,
    unavailable: message === unavailable ? unavailable : undefined,
    refresh,
    prepare,
    activate,
    archive,
    persistTrackForVenue,
    busy,
    current,
    past: earlier(data.entries, !changed ? current : undefined),
    canUpdate: !!active && !!session && (changed || !current) && !busy,
    message: busy
      ? '正在归档…'
      : active?.saved && !current
        ? '本场已从历史中删除'
        : changed && current
          ? '当前设置已改变，历史保留原分析'
          : message,
  };
}
