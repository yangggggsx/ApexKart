import { preview } from './preview';
import { useState, useRef } from 'react';
import { Archive, Download, Upload, Flag, Timer, Trash2 } from 'lucide-react';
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
  return '备份已生成，包含原始 GPS 轨迹，请妥善保管。';
}
export function History({ data, current, refresh, load, unavailable }: Props) {
  const [demo, setDemo] = useState<ReturnType<typeof preview>>();
  const [courseId, setCourse] = useState(current?.trackId);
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
      setMessage('操作未完成。' + (e instanceof Error ? e.message : '请检查本地存储权限。'));
    } finally {
      setBusy(false);
    }
  };
  if (demo)
    return (
      <div className="race history space-y-3">
        <div className="race-panel race-head">
          <h3>只读示例 · 三场模拟训练</h3>
          <p>按不同比例调整示例圈速，仅供体验，不计入个人记录。</p>
          <button onClick={() => setDemo(undefined)}>退出示例</button>
        </div>
        <CourseView {...demo} act={act} />
      </div>
    );
  return (
    <div className="race history space-y-3">
      <section className="race-panel space-y-2">
        <div className="race-head">
          <div className="duel-row">
            <h3>
              <Archive size={18} />
              训练历史
            </h3>
            <span className="text-slate-400">
              {data.courses.length} 条赛道 · {rows.length} 场训练
            </span>
          </div>
          <div className="duel-row">
            {course && <button onClick={() => setDemo(preview())}>预览三场示例</button>}
            <button disabled={!rows.length || busy} onClick={() => act(exportFile)}>
              <Download size={14} />
              导出备份
            </button>
            <button disabled={busy} onClick={() => picker.current?.click()}>
              <Upload size={14} />
              恢复备份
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
                    return '恢复完成，新增 ' + n + ' 场，已有记录保持不变。';
                  });
              }}
            />
          </div>
        </div>
        {unavailable ? (
          <div role="alert">{unavailable}</div>
        ) : (
          <p>
            本浏览器自动保存有效日志和 GPS
            轨迹，不保存视频。清除网站数据或换设备前请先备份。恢复时只增加新场次。
          </p>
        )}
        {message && (
          <div role="status" className="text-amber-300">
            {message}
          </div>
        )}
      </section>
      {!course ? (
        <section className="race-panel history-start text-center space-y-3">
          <Flag className="mx-auto text-amber-400" size={30} />
          <h2 className="text-lg font-semibold">从第一场训练开始</h2>
          <p>
            点击顶部「导入日志」或拖入 VBO、CSV、GPX 文件。
            <br />
            出现有效完整圈后自动建档。再导入同一赛道的日志，就能比较圈速和每个弯的变化。
          </p>
          <button className="race-primary" onClick={() => setDemo(preview())}>
            预览三场示例
          </button>
          <p>示例和外部基准不会自动加入历史。</p>
        </section>
      ) : (
        <>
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
            <span className="text-slate-400">
              {course.model.centerline.at(-1)!.s.toFixed(1)} m · {course.model.turns.length} 弯 ·
              固定计时线
            </span>
          </div>
          <fieldset disabled={busy} className="min-w-0">
            <CourseView
              key={course.id}
              course={course}
              rows={rows.filter((e) => e.trackId === course.id)}
              initial={current?.id}
              act={act}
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
  initial,
  act,
  open,
}: {
  course: Course;
  rows: Entry[];
  initial?: string;
  act: Action;
  open?: (b: Entry, a?: Entry) => void;
}) {
  const [bid, setB] = useState(initial),
    [aid, setA] = useState<string>(),
    [turn, setTurn] = useState('');
  const b = rows.find((e) => e.id === bid) ?? rows.at(-1)!;
  const rest = rows.filter((e) => e !== b);
  const a = rest.find((e) => e.id === aid) ?? rows[rows.indexOf(b) - 1] ?? rest[0];
  const select = (e: Entry) => {
    if (a === e) setA(b.id);
    setB(e.id);
  };
  const laps = rank(rows),
    winner = laps[0],
    t = course.model.turns.find((t) => t.id === turn);
  const opts = (list: Entry[]) =>
    list.map((e) => (
      <option key={e.id} value={e.id}>
        {label(e)}
      </option>
    ));
  return (
    <div className="space-y-3">
      <div className="race-metrics">
        <div>
          历史 PB · L{winner.n}
          <strong className="text-amber-300">{seconds(winner.time)}</strong>
          {winner.entry.day}
        </div>
        <div>
          {rows.length} 场 · 有效圈<strong className="text-slate-100">{laps.length}</strong>
          {new Set(rows.map((e) => e.day)).size} 个训练日
        </div>
        <div>
          B 最佳 · L{b.laps[0].n}
          <strong className="text-slate-100">{seconds(b.pb)}</strong>距 PB{' '}
          <Delta n={b.pb - winner.time} />
        </div>
        <div>
          B 圈速中位数<strong className="text-sky-300">{seconds(b.median)}</strong>四分位距{' '}
          {b.spread === null ? '—' : seconds(b.spread)}
        </div>
      </div>
      <div className="race-grid">
        <section className="race-panel">
          <div className="race-head">
            <h3>
              <Flag size={16} />
              赛道与弯道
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
          <p>
            {t
              ? t.id + ' · ' + t.entryS + '–' + t.exitS + ' m'
              : '点击赛道上的弯号查看该弯的长期变化。'}
          </p>
        </section>
        <section className="race-panel">
          <Trend rows={rows} turn={turn} selected={b} select={select} />
        </section>
      </div>
      <section className="race-panel space-y-3">
        <div className="race-head">
          <h3>
            <Timer size={16} />
            跨场对比
          </h3>
          {open && (
            <div className="duel-row">
              <button onClick={() => open(b)}>打开本场 B</button>
              {a && (
                <button className="race-primary" onClick={() => open(b, a)}>
                  叠加两场最快圈
                </button>
              )}
            </div>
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
          <>
            <div className="duel-row">
              B − A · 最快圈 <Delta n={b.pb - a.pb} /> · 中位数 <Delta n={b.median - a.median} /> ·
              四分位距{' '}
              {a.spread === null || b.spread === null ? '—' : <Delta n={b.spread - a.spread} />}
            </div>
            <p>
              负值代表用时更短或波动更小。请先核对车辆、轮胎和天气。各弯最佳可能来自不同圈，不宜相加。
            </p>
            {a.note && <p>A 备注 · {a.note}</p>}
          </>
        )}
        {[a, b].filter(Boolean).map((e) =>
          e.warnings.length ? (
            <p key={e.id}>
              {e === b ? 'B' : 'A'} 数据提示 · {e.warnings.join('、')}
            </p>
          ) : null,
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
      <div className={open ? 'race-grid' : ''}>
        {open && <Details key={b.id} b={b} course={course} act={act} />}
        <section className="race-panel space-y-2">
          <h3>圈速排行榜 · 前 10 圈</h3>
          <div className="history-scroll">
            <table>
              <thead>
                <tr>
                  <th>排名</th>
                  <th>日期 · 选为 B</th>
                  <th>圈号</th>
                  <th>圈速</th>
                  <th>距 PB</th>
                </tr>
              </thead>
              <tbody>
                {laps.slice(0, 10).map(({ entry: e, n, time }, i) => (
                  <tr key={e.id + n}>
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
  const [day, setDay] = useState(b.day),
    [note, setNote] = useState(b.note),
    [name, setName] = useState(course.model.name);
  const [confirm, setConfirm] = useState(false);
  return (
    <section className="race-panel space-y-3">
      <h3>场次资料 · B</h3>
      <p>
        {b.fileName} · {b.laps.length} 个有效圈
      </p>
      <label>
        赛道名称（该布局所有场次）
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
      <p>日期按日志、文件名或修改时间推断，请核对后保存。</p>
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
                  return '已删除本地记录及其原始日志';
                })
              }
            >
              确认删除本场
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
      {confirm && <p>删除后只能从备份或原文件恢复。该赛道的最后一场删除时也会移除历史模板。</p>}
    </section>
  );
}
