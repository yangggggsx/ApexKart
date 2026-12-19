import { preview } from './preview';
import { useState, useRef } from 'react';
import {
  Archive,
  ArrowUpRight,
  Download,
  Flag,
  Play,
  Plus,
  Sparkles,
  Timer,
  Trash2,
  Upload,
} from 'lucide-react';
import { TrackSketch } from '../components/TrackEditor';
import { type Catalog, type Course, type Entry, chronological, rank, validDay } from './model';
import { download, edit, remove, restore } from './storage';
import { reopen, type Loaded } from './useArchive';
import { Trend, Delta, seconds } from './Trend';

type Props = {
  data: Catalog;
  current?: Entry;
  unavailable?: string;
  refresh: () => Promise<void>;
  load: (s: Loaded) => void;
  onUpload?: () => void;
  onTrySample?: () => void;
};
type Action = (fn: () => Promise<string>) => void;
const label = (e: Entry) => e.day + ' · ' + e.fileName + ' · ' + seconds(e.pb);

async function exportFile() {
  const text = await download();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = 'ApexKart-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
  return '备份已导出。';
}

export function History({
  data,
  current,
  refresh,
  load,
  unavailable,
  onUpload,
  onTrySample,
}: Props) {
  const [demo, setDemo] = useState<ReturnType<typeof preview>>();
  const [courseId, setCourse] = useState(current?.trackId);
  const [showAllCourses, setShowAllCourses] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const rows = data.entries.slice().sort(chronological);
  const course =
    data.courses.find((c) => c.id === courseId) ??
    data.courses.find((c) => c.id === rows.at(-1)?.trackId);

  const act: Action = async (fn) => {
    if (busy) return;
    setBusy(true);
    setMessage('正在处理…');
    try {
      const result = await fn();
      await refresh();
      setMessage(result);
    } catch (e) {
      setMessage('操作未完成：' + (e instanceof Error ? e.message : '请检查本地存储权限。'));
    } finally {
      setBusy(false);
    }
  };

  if (demo)
    return (
      <div className="race history space-y-4">
        <div className="race-panel race-head">
          <div className="duel-row">
            <h3>
              <Sparkles size={16} />
              三场模拟训练（只读预览）
            </h3>
            <span className="text-xs text-slate-400">仅供体验趋势与对比，不写入个人记录</span>
          </div>
          <div className="duel-row">
            {onTrySample && (
              <button className="race-primary" onClick={onTrySample}>
                <Play size={14} />
                打开示例工作台
              </button>
            )}
            <button onClick={() => setDemo(undefined)}>退出预览</button>
          </div>
        </div>
        <CourseView {...demo} allRows={demo.rows} courses={[demo.course]} act={act} />
      </div>
    );

  return (
    <div className="race history space-y-4">
      {/* Home Hub Header */}
      <section className="home-banner">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-amber-400">
            <Archive size={14} />
            <span>APEXKART 训练中心</span>
          </div>
          <h2 className="text-xl font-bold text-white sm:text-2xl">
            {rows.length ? `${data.courses.length} 条赛道 · ${rows.length} 场训练记录` : '开始记录你的卡丁车提速之旅'}
          </h2>
          <p className="text-xs text-slate-400">
            {unavailable
              ? unavailable
              : '一次上传 VBO / CSV / GPX 与车载录像，自动匹配赛道并归档到本地浏览器。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onUpload && (
            <button className="race-primary" onClick={onUpload}>
              <Plus size={15} />
              上传新场次
            </button>
          )}
          {onTrySample && (
            <button onClick={onTrySample}>
              <Play size={14} />
              体验示例场次
            </button>
          )}
          {course && <button onClick={() => setDemo(preview())}>三场趋势演示</button>}
          <button disabled={!rows.length || busy} onClick={() => act(exportFile)} title="导出 JSON 备份">
            <Download size={14} />
            备份
          </button>
          <button disabled={busy} onClick={() => picker.current?.click()} title="从 JSON 备份恢复">
            <Upload size={14} />
            恢复
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".json"
            aria-label="选择历史备份"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f)
                act(async () => {
                  const n = await restore(await f.text());
                  return '恢复完成，新增 ' + n + ' 场记录。';
                });
            }}
          />
        </div>
      </section>

      {message && (
        <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
          {message}
        </div>
      )}

      {!course ? (
        <section className="race-panel history-start text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
            <Flag size={24} />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-bold text-white">还没有本地训练记录</h2>
            <p className="mx-auto max-w-md text-xs text-slate-400">
              上传 Dragy / RaceBox 日志（可同时附上车载视频），系统将自动计算物理模拟极限、重点提速弯与长期进步曲线。
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            {onUpload && (
              <button className="race-primary" onClick={onUpload}>
                <Plus size={15} />
                上传第一场数据
              </button>
            )}
            {onTrySample && (
              <button onClick={onTrySample}>
                <Play size={14} />
                打开 10Hz 示例工作台
              </button>
            )}
            <button onClick={() => setDemo(preview())}>预览三场示例</button>
          </div>
        </section>
      ) : (
        <>
          <div className="duel-row justify-between">
            <div className="duel-row">
              <select
                aria-label="历史赛道"
                value={course.id}
                onChange={(e) => setCourse(e.target.value)}
              >
                {data.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.model.name} · {c.id.slice(-5)}
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-400">
                {course.model.centerline.at(-1)!.s.toFixed(1)} m · {course.model.turns.length} 弯
              </span>
            </div>
            {data.courses.length > 1 && (
              <div className="duel-row">
                <button
                  aria-pressed={!showAllCourses}
                  onClick={() => setShowAllCourses(false)}
                >
                  当前赛道场次
                </button>
                <button
                  aria-pressed={showAllCourses}
                  onClick={() => setShowAllCourses(true)}
                >
                  全部赛道 ({rows.length})
                </button>
              </div>
            )}
          </div>
          <fieldset disabled={busy} className="min-w-0">
            <CourseView
              key={course.id}
              course={course}
              rows={rows.filter((e) => e.trackId === course.id)}
              allRows={showAllCourses ? rows : rows.filter((e) => e.trackId === course.id)}
              courses={data.courses}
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
    </div>
  );
}

function CourseView({
  course,
  rows,
  allRows,
  courses,
  initial,
  act,
  open,
  onSwitchCourse,
}: {
  course: Course;
  rows: Entry[];
  allRows: Entry[];
  courses: Course[];
  initial?: string;
  act: Action;
  open?: (b: Entry, a?: Entry) => void;
  onSwitchCourse?: (courseId: string) => void;
}) {
  const [bid, setB] = useState(initial);
  const [aid, setA] = useState<string>();
  const [turn, setTurn] = useState('');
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
  const t = course.model.turns.find((x) => x.id === turn);
  const courseName = (id: string) => courses.find((c) => c.id === id)?.model.name ?? '赛道';
  const sortedList = allRows.slice().reverse();

  const opts = (list: Entry[]) =>
    list.map((e) => (
      <option key={e.id} value={e.id}>
        {label(e)}
      </option>
    ));

  return (
    <div className="space-y-4">
      {/* Key Course Metrics */}
      <div className="race-metrics">
        <div>
          历史 PB · L{winner.n}
          <strong className="text-amber-300">{seconds(winner.time)}</strong>
          <span>{winner.entry.day}</span>
        </div>
        <div>
          累计有效圈
          <strong className="text-white">{laps.length}</strong>
          <span>
            {rows.length} 场 · {new Set(rows.map((e) => e.day)).size} 天
          </span>
        </div>
        <div>
          选中场次 PB · L{b.laps[0].n}
          <strong className="text-white">{seconds(b.pb)}</strong>
          <span>
            距历史 PB <Delta n={b.pb - winner.time} />
          </span>
        </div>
        <div>
          选中场次中位数
          <strong className="text-sky-300">{seconds(b.median)}</strong>
          <span>波动 {b.spread === null ? '—' : seconds(b.spread)}</span>
        </div>
      </div>

      {/* Session List Table (Double-click to enter analysis) */}
      <section className="race-panel space-y-3" aria-label="训练场次列表">
        <div className="race-head">
          <div className="duel-row">
            <h3>
              <Flag size={16} />
              训练场次列表
            </h3>
            <span className="text-xs text-slate-400">
              {open ? '双击任意行直接进入分析界面' : '只读示例场次'}
            </span>
          </div>
          {open && (
            <div className="duel-row">
              <button className="race-primary" onClick={() => open(b)}>
                进入分析 · {b.day}
                <ArrowUpRight size={14} />
              </button>
              {a && <button onClick={() => open(b, a)}>叠加 A/B 最快圈</button>}
            </div>
          )}
        </div>
        <div className="history-scroll">
          <table className="session-list-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>场次名称</th>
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
                const isRef = e.id === a?.id;
                const isPb = e.id === winner.entry.id && e.pb === winner.time;
                return (
                  <tr
                    key={e.id}
                    className={
                      'session-list-row' +
                      (isSelected ? ' is-selected' : isRef ? ' is-ref' : '')
                    }
                    title={open ? '双击直接进入该场次分析' : undefined}
                    onClick={() => select(e)}
                    onDoubleClick={() => open?.(e)}
                  >
                    <td className="font-mono">{e.day}</td>
                    <td className="max-w-[200px] truncate text-slate-100" title={e.fileName}>
                      {e.fileName}
                      {isPb && <span className="pb ml-2">PB</span>}
                    </td>
                    <td className="text-slate-400">{courseName(e.trackId)}</td>
                    <td>{e.laps.length} 圈</td>
                    <td className="font-semibold text-amber-300">{seconds(e.pb)}</td>
                    <td className="text-sky-300">{seconds(e.median)}</td>
                    <td className="max-w-[180px] truncate text-slate-400" title={e.note}>
                      {e.note || '—'}
                    </td>
                    {open && (
                      <td onClick={(ev) => ev.stopPropagation()}>
                        <button
                          type="button"
                          className="session-open-btn"
                          onClick={() => open(e)}
                        >
                          分析
                          <ArrowUpRight size={13} />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Track Sketch + Trend Chart */}
      <div className="race-grid">
        <section className="race-panel space-y-2">
          <div className="race-head">
            <h3>
              <Flag size={16} />
              赛道与单弯趋势
            </h3>
            <select aria-label="趋势区间" value={turn} onChange={(e) => setTurn(e.target.value)}>
              <option value="">全圈</option>
              {course.model.turns.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.id} · {x.name}
                </option>
              ))}
            </select>
          </div>
          <TrackSketch
            track={course.model}
            start={t?.entryS ?? 0}
            end={t?.exitS ?? Infinity}
            select={(i) => setTurn(course.model.turns[i].id)}
          />
        </section>
        <section className="race-panel">
          <Trend rows={rows} turn={turn} selected={b} select={select} />
        </section>
      </div>

      {/* Cross-Session Comparison */}
      <section className="race-panel space-y-3">
        <div className="race-head">
          <h3>
            <Timer size={16} />
            跨场对比 (B 相对 A)
          </h3>
          {open && a && (
            <button className="race-primary" onClick={() => open(b, a)}>
              叠加两场最快圈
            </button>
          )}
        </div>
        <div className="history-fields">
          {a && (
            <label>
              A · 基准场
              <select aria-label="基准场 A" value={a.id} onChange={(e) => setA(e.target.value)}>
                {opts(rest)}
              </select>
            </label>
          )}
          <label>
            B · 分析场
            <select
              aria-label="分析场 B"
              value={b.id}
              onChange={(e) => select(rows.find((r) => r.id === e.target.value)!)}
            >
              {opts(rows)}
            </select>
          </label>
        </div>
        {a && (
          <div className="duel-row text-xs">
            <span>
              最快圈 <Delta n={b.pb - a.pb} />
            </span>
            <span>
              · 中位数 <Delta n={b.median - a.median} />
            </span>
            <span>
              · 波动{' '}
              {a.spread === null || b.spread === null ? '—' : <Delta n={b.spread - a.spread} />}
            </span>
          </div>
        )}
        {b.turns.length > 0 && (
          <div className="history-scroll">
            <table aria-label="各弯进步">
              <thead>
                <tr>
                  <th>弯道</th>
                  {a && <th>A 中位数</th>}
                  <th>B 中位数</th>
                  {a && (
                    <>
                      <th>中位数变化</th>
                      <th>A 最快</th>
                    </>
                  )}
                  <th>B 最快</th>
                  {a && <th>最快变化</th>}
                  <th>历史最快</th>
                </tr>
              </thead>
              <tbody>
                {b.turns.map((v, i) => {
                  const prev = a?.turns[i];
                  return (
                    <tr key={v.id}>
                      <td>
                        <button
                          aria-pressed={turn === v.id}
                          onClick={() => setTurn(turn === v.id ? '' : v.id)}
                        >
                          {v.id}
                        </button>
                      </td>
                      {prev && <td>{seconds(prev.median)}</td>}
                      <td>{seconds(v.median)}</td>
                      {prev && (
                        <>
                          <td>
                            <Delta n={v.median - prev.median} />
                          </td>
                          <td>{seconds(prev.best)}</td>
                        </>
                      )}
                      <td>{seconds(v.best)}</td>
                      {prev && (
                        <td>
                          <Delta n={v.best - prev.best} />
                        </td>
                      )}
                      <td className="text-amber-300">
                        {seconds(Math.min(...rows.map((e) => e.turns[i].best)))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Details & Top 10 */}
      <div className={open ? 'race-grid' : ''}>
        {open && <Details key={b.id} b={b} course={course} act={act} />}
        <section className="race-panel space-y-2">
          <h3>圈速排行榜 · 前 10 圈</h3>
          <div className="history-scroll">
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
                    className="cursor-pointer hover:bg-slate-800/40"
                    onClick={() => select(e)}
                    onDoubleClick={() => open?.(e)}
                  >
                    <td>{i + 1}</td>
                    <td>
                      <button aria-pressed={e === b} title={e.fileName} onClick={() => select(e)}>
                        {e.day}
                      </button>
                    </td>
                    <td>L{n}</td>
                    <td>{seconds(time)}</td>
                    <td>
                      <Delta n={time - winner.time} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

function Details({ b, course, act }: { b: Entry; course: Course; act: Action }) {
  const [day, setDay] = useState(b.day);
  const [note, setNote] = useState(b.note);
  const [name, setName] = useState(course.model.name);
  const [confirm, setConfirm] = useState(false);

  return (
    <section className="race-panel space-y-3">
      <h3>场次资料 · {b.day}</h3>
      <label>
        赛道名称
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        训练日期
        <input
          type="date"
          aria-label="训练日期"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      <label>
        训练备注
        <input
          placeholder="车号、轮胎、天气、训练目标…"
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="duel-row">
        <button
          disabled={!validDay(day) || !name.trim()}
          onClick={() =>
            act(async () => {
              await edit(b.id, day, note, name.trim());
              return '资料已更新';
            })
          }
        >
          保存资料
        </button>
        {confirm ? (
          <>
            <button
              onClick={() =>
                act(async () => {
                  await remove(b.id);
                  return '已删除该场记录';
                })
              }
            >
              确认删除
            </button>
            <button onClick={() => setConfirm(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => setConfirm(true)}>
            <Trash2 size={14} />
            删除本场
          </button>
        )}
      </div>
    </section>
  );
}
