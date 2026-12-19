import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Download,
  Flag,
  MapPinned,
  Pencil,
  Plus,
  Settings,
  Timer,
  Trash2,
  Trophy,
  User,
  X,
} from 'lucide-react';
import { type Catalog, type Course, type Entry, chronological, rank, validDay } from './model';
import { edit, remove, renameCourse } from './storage';
import { reopen, type Loaded } from './useArchive';
import { Trend, Delta, seconds } from './Trend';
import { TrackEditor } from '../components/TrackEditor';
import type { TrackModel } from '../telemetry/trackModel';
import type { ParseOptions, VboCoordFormat } from '../telemetry/types';

type Props = {
  data: Catalog;
  current?: Entry;
  unavailable?: string;
  refresh: () => Promise<void>;
  load: (s: Loaded) => void;
  onUpload?: () => void;
  parseOptions?: ParseOptions;
  onChangeParseOptions?: (next: ParseOptions) => void;
  detectedCoordFormat?: string;
  onDownloadSampleVbo?: () => void;
  track?: TrackModel;
  applyTrack?: (t?: TrackModel) => void;
};
type Action = (fn: () => Promise<string>) => void;

const displayTrackName = (course: Course, index: number) => {
  const n = course.model.name?.trim();
  if (!n || /^赛道\s+\d+\s*m\s*·\s*[a-f0-9]+$/i.test(n) || n === '未命名赛道') {
    return `赛道 ${index + 1}`;
  }
  return n;
};

export function History({
  data,
  current,
  refresh,
  load,
  unavailable,
  onUpload,
  parseOptions,
  onChangeParseOptions,
  detectedCoordFormat,
  onDownloadSampleVbo,
  track,
  applyTrack,
}: Props) {
  const [courseId, setCourse] = useState(current?.trackId);
  const [showAllCourses, setShowAllCourses] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [trackDraft, setTrackDraft] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = data.entries.slice().sort(chronological);
  const course =
    data.courses.find((c) => c.id === courseId) ??
    data.courses.find((c) => c.id === rows.at(-1)?.trackId);
  const totalLaps = rows.reduce((sum, e) => sum + e.laps.length, 0);

  const nameOf = (id: string) => {
    const idx = data.courses.findIndex((c) => c.id === id);
    return idx >= 0 ? displayTrackName(data.courses[idx], idx) : '赛道';
  };

  const act: Action = async (fn) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await fn();
      await refresh();
      if (result) setMessage(result);
    } catch (e) {
      setMessage('操作未完成：' + (e instanceof Error ? e.message : '请检查本地存储权限。'));
    } finally {
      setBusy(false);
    }
  };

  const startRename = () => {
    if (!course) return;
    setTrackDraft(nameOf(course.id));
    setRenaming(true);
  };

  const commitRename = () => {
    if (!course || !trackDraft.trim()) return;
    const next = trackDraft.trim();
    setRenaming(false);
    void act(async () => {
      await renameCourse(course.id, next);
      return `已将赛道命名为「${next}」`;
    });
  };

  return (
    <div className="race history space-y-4">
      {/* Driver Profile Header */}
      <section className="home-banner">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-400">
            <User size={22} />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-white sm:text-xl">车手档案</h2>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
              <span>
                <strong className="font-mono text-white">{data.courses.length}</strong> 条赛道
              </span>
              <span className="text-slate-600">·</span>
              <span>
                <strong className="font-mono text-white">{rows.length}</strong> 场训练
              </span>
              <span className="text-slate-600">·</span>
              <span>
                <strong className="font-mono text-white">{totalLaps}</strong> 个有效圈
              </span>
            </div>
          </div>
        </div>
        {onUpload && (
          <button className="race-primary" onClick={onUpload}>
            <Plus size={15} />
            上传新场次
          </button>
        )}
      </section>

      {unavailable && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          {unavailable}
        </div>
      )}

      {message && (
        <div
          role="status"
          className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200"
        >
          {message}
        </div>
      )}

      {!course ? (
        <section className="race-panel history-start space-y-3 text-center">
          <Flag className="mx-auto text-amber-400" size={26} />
          <h2 className="text-base font-semibold text-white">暂无训练记录</h2>
          {onUpload && (
            <button className="race-primary" onClick={onUpload}>
              <Plus size={15} />
              上传第一份 VBO 日志
            </button>
          )}
        </section>
      ) : (
        <>
          {/* Multi-track Selector + Direct Custom Track Renaming */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="duel-row">
              <div className="segmented-tabs" role="tablist" aria-label="赛道切换">
                {data.courses.map((c, idx) => (
                  <button
                    key={c.id}
                    role="tab"
                    aria-selected={c.id === course.id}
                    aria-pressed={c.id === course.id}
                    onClick={() => {
                      setCourse(c.id);
                      setRenaming(false);
                    }}
                  >
                    {displayTrackName(c, idx)}
                  </button>
                ))}
              </div>
              {renaming ? (
                <div className="duel-row">
                  <input
                    type="text"
                    aria-label="赛道名称"
                    maxLength={60}
                    autoFocus
                    value={trackDraft}
                    onChange={(e) => setTrackDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setRenaming(false);
                    }}
                    placeholder="输入赛道自定义名称"
                    className="w-44"
                  />
                  <button className="race-primary" onClick={commitRename} aria-label="确认重命名">
                    <Check size={14} />
                  </button>
                  <button onClick={() => setRenaming(false)} aria-label="取消重命名">
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button onClick={startRename} title="自定义当前赛道名称">
                  <Pencil size={13} />
                  重命名赛道
                </button>
              )}
            </div>

            {data.courses.length > 1 && (
              <div className="duel-row">
                <button aria-pressed={!showAllCourses} onClick={() => setShowAllCourses(false)}>
                  当前赛道
                </button>
                <button aria-pressed={showAllCourses} onClick={() => setShowAllCourses(true)}>
                  全部赛道 ({rows.length})
                </button>
              </div>
            )}
          </div>

          <fieldset disabled={busy} className="min-w-0">
            <CourseView
              key={course.id}
              course={course}
              trackTitle={nameOf(course.id)}
              rows={rows.filter((e) => e.trackId === course.id)}
              allRows={showAllCourses ? rows : rows.filter((e) => e.trackId === course.id)}
              nameOf={nameOf}
              initial={current?.id}
              act={act}
              onSwitchCourse={setCourse}
              open={(b, a) =>
                act(async () => {
                  load(await reopen(data, b, a));
                  return '';
                })
              }
            />
          </fieldset>
        </>
      )}

      {/* Start/Finish & Sector Calibration (moved from AI Coach into Profile Center) */}
      {track && applyTrack && (
        <details className="race-panel">
          <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-slate-200">
            <span className="inline-flex items-center gap-2">
              <MapPinned size={15} className="text-amber-400" />
              起终点 / 分段校准
            </span>
            <span className="text-xs font-normal text-slate-400">当前赛道起终点线与分段点标定</span>
          </summary>
          <div className="mt-4">
            <TrackEditor track={track} apply={applyTrack} active={true} />
          </div>
        </details>
      )}

      {/* Profile Settings Bar */}
      {parseOptions && onChangeParseOptions && (
        <details className="race-panel">
          <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-slate-200">
            <span className="inline-flex items-center gap-2">
              <Settings size={15} className="text-amber-400" />
              设置
            </span>
            <span className="text-xs font-normal text-slate-400">VBO 坐标编码与导入选项</span>
          </summary>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <label className="min-w-[200px] flex-1">
              VBO 坐标编码
              <select
                value={parseOptions.coordFormat}
                onChange={(e) =>
                  onChangeParseOptions({
                    ...parseOptions,
                    coordFormat: e.target.value as VboCoordFormat,
                  })
                }
              >
                <option value="auto">自动识别{detectedCoordFormat ? ` (${detectedCoordFormat})` : ''}</option>
                <option value="racelogic_minutes">Racelogic 总分制 (÷60)</option>
                <option value="ddmm">度分格式 (DDMM.MMMM)</option>
                <option value="decimal_deg">纯十进制度</option>
              </select>
            </label>
            <label className="flex cursor-pointer flex-row items-center gap-2 py-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={parseOptions.invertLongitude}
                onChange={(e) =>
                  onChangeParseOptions({
                    ...parseOptions,
                    invertLongitude: e.target.checked,
                  })
                }
                className="accent-amber-500"
              />
              <span>东经取反（VBO 标准）</span>
            </label>
            {onDownloadSampleVbo && (
              <button type="button" onClick={onDownloadSampleVbo}>
                <Download size={14} />
                导出示例 .vbo
              </button>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function CourseView({
  course,
  trackTitle,
  rows,
  allRows,
  nameOf,
  initial,
  act,
  open,
  onSwitchCourse,
}: {
  course: Course;
  trackTitle: string;
  rows: Entry[];
  allRows: Entry[];
  nameOf: (id: string) => string;
  initial?: string;
  act: Action;
  open?: (b: Entry, a?: Entry) => void;
  onSwitchCourse?: (courseId: string) => void;
}) {
  const [bid, setB] = useState(initial);
  const [aid, setA] = useState<string>();
  const [editingEntry, setEditingEntry] = useState<Entry | null>(null);

  const b = rows.find((e) => e.id === bid) ?? rows.at(-1)!;
  const rest = rows.filter((e) => e !== b);
  const a = rest.find((e) => e.id === aid) ?? rows[rows.indexOf(b) - 1] ?? rest[0];

  const select = (e: Entry) => {
    if (e.trackId !== course.id) {
      onSwitchCourse?.(e.trackId);
      return;
    }
    if (a === e) setA(b.id);
    setB(e.id);
  };

  const laps = rank(rows);
  const winner = laps[0];
  const sortedList = allRows.slice().reverse();

  const opts = (list: Entry[]) =>
    list.map((e) => (
      <option key={e.id} value={e.id}>
        {e.day} · {seconds(e.pb)}
      </option>
    ));

  return (
    <div className="space-y-4">
      {/* Top Row: Leaderboard (Promoted) + Lap Trend (Scoped to selected track) */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="race-panel space-y-3">
          <div className="race-head">
            <h3>
              <Trophy size={16} />
              {trackTitle} · 圈速排行榜
            </h3>
            <span className="font-mono text-xs text-amber-300">
              PB {seconds(winner.time)}
            </span>
          </div>
          <div className="history-scroll max-h-[260px]">
            <table>
              <thead>
                <tr>
                  <th>排名</th>
                  <th>日期</th>
                  <th>圈号</th>
                  <th>圈速</th>
                  <th>距 PB</th>
                </tr>
              </thead>
              <tbody>
                {laps.slice(0, 10).map(({ entry: e, n, time }, i) => (
                  <tr
                    key={e.id + n}
                    className={
                      'session-list-row' + (e === b ? ' is-selected' : '')
                    }
                    title={open ? '双击进入该场次分析' : undefined}
                    onClick={() => select(e)}
                    onDoubleClick={() => open?.(e)}
                  >
                    <td className="font-mono">{i + 1}</td>
                    <td>{e.day}</td>
                    <td className="font-mono">L{n}</td>
                    <td className={i === 0 ? 'font-semibold text-amber-300' : ''}>
                      {seconds(time)}
                    </td>
                    <td>
                      <Delta n={time - winner.time} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="race-panel">
          <Trend rows={rows} selected={b} select={select} />
        </section>
      </div>

      {/* Clean Session List (No filename column; double-click to enter workbench) */}
      <section className="race-panel space-y-3" aria-label="训练场次列表">
        <div className="race-head">
          <h3>
            <Flag size={16} />
            训练场次
          </h3>
          {open && (
            <button className="race-primary" onClick={() => open(b)}>
              进入选中场次
              <ArrowUpRight size={14} />
            </button>
          )}
        </div>
        <div className="history-scroll">
          <table className="session-list-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>赛道</th>
                <th>有效圈</th>
                <th>本场 PB</th>
                <th>中位数</th>
                <th>备注</th>
                {open && <th>操作</th>}
              </tr>
            </thead>
            <tbody>
              {sortedList.map((e) => {
                const isSelected = e.id === b.id;
                const isPb = e.id === winner.entry.id && e.pb === winner.time;
                return (
                  <tr
                    key={e.id}
                    className={'session-list-row' + (isSelected ? ' is-selected' : '')}
                    title={open ? '双击直接进入分析' : undefined}
                    onClick={() => select(e)}
                    onDoubleClick={() => open?.(e)}
                  >
                    <td className="font-mono">{e.day}</td>
                    <td className="text-slate-200">
                      {nameOf(e.trackId)}
                      {isPb && <span className="pb ml-2">PB</span>}
                    </td>
                    <td>{e.laps.length} 圈</td>
                    <td className="font-semibold text-amber-300">{seconds(e.pb)}</td>
                    <td className="text-sky-300">{seconds(e.median)}</td>
                    <td className="max-w-[200px] truncate text-slate-400" title={e.note}>
                      {e.note || '—'}
                    </td>
                    {open && (
                      <td onClick={(ev) => ev.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            className="session-open-btn"
                            onClick={() => open(e)}
                          >
                            分析
                            <ArrowUpRight size={13} />
                          </button>
                          <button
                            type="button"
                            className="session-open-btn"
                            aria-label="编辑场次"
                            title="编辑日期、备注或删除"
                            onClick={() => setEditingEntry(e)}
                          >
                            <Pencil size={12} />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Secondary Collapsible Cross-Session Comparison */}
      {a && (
        <details className="race-panel">
          <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-slate-200">
            <span className="inline-flex items-center gap-2">
              <Timer size={15} className="text-amber-400" />
              跨场对比（{b.day} vs {a.day}）
            </span>
            <span className="font-mono text-xs font-normal text-slate-400">
              PB <Delta n={b.pb - a.pb} />
            </span>
          </summary>
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="history-fields flex-1">
                <label>
                  基准场 A
                  <select aria-label="基准场 A" value={a.id} onChange={(e) => setA(e.target.value)}>
                    {opts(rest)}
                  </select>
                </label>
                <label>
                  分析场 B
                  <select
                    aria-label="分析场 B"
                    value={b.id}
                    onChange={(e) => select(rows.find((r) => r.id === e.target.value)!)}
                  >
                    {opts(rows)}
                  </select>
                </label>
              </div>
              {open && (
                <button className="race-primary" onClick={() => open(b, a)}>
                  叠加两场最快圈
                </button>
              )}
            </div>
            {b.turns.length > 0 && (
              <div className="history-scroll">
                <table aria-label="各弯进步">
                  <thead>
                    <tr>
                      <th>弯道</th>
                      <th>A 中位数</th>
                      <th>B 中位数</th>
                      <th>中位数变化</th>
                      <th>A 最快</th>
                      <th>B 最快</th>
                      <th>最快变化</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.turns.map((v, i) => {
                      const prev = a.turns[i];
                      return (
                        <tr key={v.id}>
                          <td>{v.id}</td>
                          <td>{seconds(prev.median)}</td>
                          <td>{seconds(v.median)}</td>
                          <td>
                            <Delta n={v.median - prev.median} />
                          </td>
                          <td>{seconds(prev.best)}</td>
                          <td>{seconds(v.best)}</td>
                          <td>
                            <Delta n={v.best - prev.best} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </details>
      )}

      {/* Compact Modal for Editing Session Metadata / Deletion */}
      {editingEntry && (
        <SessionEditDialog
          entry={editingEntry}
          trackName={nameOf(editingEntry.trackId)}
          onClose={() => setEditingEntry(null)}
          act={act}
        />
      )}
    </div>
  );
}

function SessionEditDialog({
  entry,
  trackName,
  onClose,
  act,
}: {
  entry: Entry;
  trackName: string;
  onClose: () => void;
  act: Action;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [day, setDay] = useState(entry.day);
  const [note, setNote] = useState(entry.note);
  const [name, setName] = useState(trackName);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || el.open) return;
    if (typeof el.showModal === 'function') el.showModal();
    else el.setAttribute('open', '');
  }, []);

  return (
    <dialog
      ref={ref}
      className="upload-modal"
      aria-label="编辑场次资料"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="upload-modal-body">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-white">编辑场次</h2>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <label className="grid gap-1.5 text-xs text-slate-300">
          赛道名称
          <input
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs text-slate-100"
          />
        </label>
        <label className="grid gap-1.5 text-xs text-slate-300">
          训练日期
          <input
            type="date"
            aria-label="训练日期"
            value={day}
            onChange={(e) => setDay(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs text-slate-100"
          />
        </label>
        <label className="grid gap-1.5 text-xs text-slate-300">
          备注
          <input
            placeholder="车号、轮胎、天气…"
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs text-slate-100"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          {confirm ? (
            <div className="duel-row">
              <button
                type="button"
                className="ghost text-rose-300"
                onClick={() => {
                  onClose();
                  act(async () => {
                    await remove(entry.id);
                    return '已删除该场记录';
                  });
                }}
              >
                确认删除
              </button>
              <button type="button" className="ghost" onClick={() => setConfirm(false)}>
                取消
              </button>
            </div>
          ) : (
            <button type="button" className="ghost text-rose-300" onClick={() => setConfirm(true)}>
              <Trash2 size={14} />
              删除场次
            </button>
          )}
          <button
            type="button"
            className="solid"
            disabled={!validDay(day) || !name.trim()}
            onClick={() => {
              onClose();
              act(async () => {
                await edit(entry.id, day, note, name.trim());
                return '资料已更新';
              });
            }}
          >
            保存
          </button>
        </div>
      </div>
    </dialog>
  );
}
