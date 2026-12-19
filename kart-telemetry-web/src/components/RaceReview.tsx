import { useState } from 'react';
import { ArrowUpRight, ChartNoAxesCombined, Flag, Gauge, MapPinned, Timer } from 'lucide-react';
import { combination, type RaceReview as Results } from '../telemetry/raceReview';
import type { SessionAnalytics } from '../telemetry/types';
import type { TrackModel } from '../telemetry/trackModel';
import { TrackEditor, TrackSketch } from './TrackEditor';

type Props = {
  session: SessionAnalytics;
  onRef: (n: number) => void;
  onTarget: (n: number) => void;
  onFocus: (id: string) => void;
  onCompare: (region: { start: number; end: number; name: string }) => void;
  apply: (t?: TrackModel) => void;
};
const signed = (n: number, precision = 3) => (n >= 0 ? '+' : '') + n.toFixed(precision);
const tone = (n: number) =>
  Math.abs(n) < 0.0005 ? 'text-slate-300' : n > 0 ? 'text-rose-400' : 'text-emerald-400';
const distance = (n: number | null) => (n === null ? '未恢复' : n.toFixed(1) + ' m');
type Row = Results['turns'][number];

function Series({
  rows,
  choose,
  selected,
}: {
  rows: Results['turns'] | Results['sectors'];
  choose?: (i: number) => void;
  selected?: number;
}) {
  const max = Math.max(
    ...rows.flatMap((r) => r.times.map((t) => t.seconds - r.best.seconds)),
    0.001,
  );
  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>区段</th>
            <th>对比 Δt</th>
            <th>最佳用时</th>
            <th>平均损失</th>
            <th>标准差 σ</th>
            {rows[0]?.times.map((t) => (
              <th key={t.lapNumber}>L{t.lapNumber}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id} className={selected === i ? 'bg-slate-800/80' : ''}>
              <td>
                {choose ? (
                  <button aria-pressed={selected === i} onClick={() => choose(i)}>
                    {r.id}
                  </button>
                ) : (
                  r.id
                )}
              </td>
              <td className={tone(r.delta)}>{signed(r.delta)}</td>
              <td>
                {r.best.seconds.toFixed(3)}{' '}
                <span className="text-sky-400">L{r.best.lapNumber}</span>
              </td>
              <td>{r.meanLoss.toFixed(3)}</td>
              <td>{r.sigma?.toFixed(3) ?? '—'}</td>
              {r.times.map((t) => {
                const loss = t.seconds - r.best.seconds;
                return (
                  <td
                    key={t.lapNumber}
                    title={'L' + t.lapNumber + ' · ' + t.seconds.toFixed(3) + ' s'}
                    style={{
                      backgroundColor:
                        loss < 1e-7
                          ? '#10b98121'
                          : 'rgba(251,146,60,' + (0.04 + 0.29 * Math.sqrt(loss / max)) + ')',
                    }}
                    className={loss < 1e-7 ? 'text-emerald-300' : ''}
                  >
                    {loss < 1e-7 ? '最佳' : signed(loss)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Trace({
  trace,
  entry,
  minimum,
}: {
  trace: Row['trace'];
  entry: [number, number];
  minimum?: [number, number];
}) {
  const rows: [string, [number, number]][] = [['入口', entry]];
  if (minimum) rows.push(['最低', minimum]);
  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>测点</th>
            <th>基准</th>
            <th>目标</th>
            <th>Δ km/h</th>
            <th>出口后 Δt</th>
            <th>入口起 Δt</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, [r, t]]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="text-sky-300">{r.toFixed(1)}</td>
              <td className="text-amber-300">{t.toFixed(1)}</td>
              <td className={tone(r - t)}>{signed(t - r, 1)}</td>
              <td>—</td>
              <td>{label === '入口' ? '0.000' : '—'}</td>
            </tr>
          ))}
          {trace.map((p, i) => (
            <tr key={i}>
              <td>
                {i ? '+' + i * 30 + ' m' : '出口'}
                {p?.includesNext && <span className="text-amber-300"> *</span>}
              </td>
              {p ? (
                <>
                  <td className="text-sky-300">{p.ref.toFixed(1)}</td>
                  <td className="text-amber-300">{p.target.toFixed(1)}</td>
                  <td className={tone(p.ref - p.target)}>{signed(p.target - p.ref, 1)}</td>
                  <td className={tone(p.afterExit)}>{signed(p.afterExit)}</td>
                  <td className={tone(p.net)}>{signed(p.net)}</td>
                </>
              ) : (
                <td colSpan={5}>超出本圈，未拼接下一圈</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2">
        速度单位 km/h，时间单位秒。
        {trace.some((p) => p?.includesNext) && ' * 已进入下一弯，包含后续操作的影响。'}
      </p>
    </div>
  );
}

function Evidence({ session: s }: { session: SessionAnalytics }) {
  const e = s.evidence;
  return (
    <details className="race-panel">
      <summary className="cursor-pointer font-medium">
        物理模型依据 · 数据支持度 {e.level}　
        <span className="text-slate-400">查看参数来源和限制</span>
      </summary>
      <div className="race-grid mt-4">
        <div className="space-y-3">
          <h3>
            <Gauge size={16} />
            本场估算参数
          </h3>
          <div>
            横向 {s.sessionGripLimitG.toFixed(2)} g · {s.gripSource} · {e.gripCount} 个有效样本
          </div>
          <div>
            制动 {s.sessionBrakeLimitG.toFixed(2)} g · {s.brakeSource} · {e.brakeCount} 个有效样本
          </div>
          <div>
            直道加速 · {e.observed} / {e.bins.length} 个速度区间有足够样本
          </div>
          {e.reasons.map((r) => (
            <p className="text-amber-300" key={r}>
              {r}
            </p>
          ))}
          <p>
            支持度综合采样质量、圈数、经验值使用情况和模拟结果进行分级。它衡量输入数据的覆盖程度，不能当作概率或可兑现的提速幅度。GPS
            无法独立验证轮胎或踏板极限。
          </p>
        </div>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>km/h</th>
                <th>样本数</th>
                <th>加速 g</th>
                <th>来源</th>
              </tr>
            </thead>
            <tbody>
              {e.bins.map((b) => (
                <tr key={b.speedKmh}>
                  <td>
                    {b.speedKmh - 5}–{b.speedKmh + 5}
                  </td>
                  <td>{b.count}</td>
                  <td>{b.maxLongG.toFixed(3)}</td>
                  <td>
                    {b.count >= 5 ? 'P95' : '经验曲线'}
                    {b.maxLongG === 0.05 ? ' · 下限' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

export function RaceReview({ session: s, onRef, onTarget, onFocus, onCompare, apply }: Props) {
  const { turns, sectors, splitsByLap } = s.review;
  const [first, setFirst] = useState(0);
  const [last, setLast] = useState(0);
  const [editing, setEditing] = useState(false);
  const [sectorView, setSectorView] = useState(false);
  const [notice, setNotice] = useState('');
  const current = turns[first];
  const chain = current && combination(s.review, s.alignedPoints, first, last);
  const joined = first !== last;
  const most = (key: 'meanLoss' | 'sigma') =>
    turns.reduce((i, c, k) => ((c[key] ?? 0) > (turns[i][key] ?? 0) ? k : i), 0);
  const choose = (i: number) => {
    setFirst(i);
    setLast(i);
  };
  const local = s.laps.filter((l) => l.isValidFlyingLap && l.sessionTag === 'current');
  const valid = s.laps.filter((l) => l.isValidFlyingLap);
  const comparable = s.targetLapNumber !== s.referenceLapNumber;
  const sectorBest = sectors.reduce((sum, r) => sum + r.best.seconds, 0);
  const active = s.trackResidualM !== null;
  const amount = current ? Math.max(0.001, ...current.phases.map(Math.abs)) : 1;
  return (
    <div className="race space-y-3">
      <div className="race-panel race-head">
        <div className="flex flex-wrap items-center gap-3">
          <h3>
            <ChartNoAxesCombined size={17} />
            专业分析
          </h3>
          <select
            aria-label="分析基准圈"
            value={s.referenceLapNumber}
            onChange={(e) => onRef(+e.target.value)}
          >
            {valid.map((l) => (
              <option value={l.lapNumber} key={l.lapNumber}>
                基准 {l.lapNumber ? 'L' + l.lapNumber : '外部'} · {l.lapTime.toFixed(3)}s
              </option>
            ))}
          </select>
          <select
            aria-label="分析目标圈"
            value={s.targetLapNumber}
            onChange={(e) => onTarget(+e.target.value)}
          >
            {local.map((l) => (
              <option value={l.lapNumber} key={l.lapNumber}>
                目标 L{l.lapNumber} · {l.lapTime.toFixed(3)}s
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-slate-300">
            {active
              ? s.track.name + ' · P95 ' + s.trackResidualM!.toFixed(1) + ' m'
              : '自动识别 · ' + turns.length + ' 弯'}
          </span>
          <button
            aria-pressed={editing}
            onClick={() => {
              setEditing(!editing);
              setNotice('');
            }}
          >
            <MapPinned size={14} />
            {editing ? '返回分析' : '赛道模板'}
          </button>
        </div>
      </div>
      {notice && <p role="status">{notice}</p>}
      {editing ? (
        <TrackEditor
          track={s.track}
          active={active}
          apply={(t) => {
            apply(t);
            choose(0);
            setEditing(false);
            setNotice(t ? '已应用模板 · ' + t.name : '已恢复自动识别');
          }}
        />
      ) : (
        <>
          {!comparable && <p>当前为同圈对比，时间差为零。仍可查看本场多圈表现。</p>}
          {current && chain ? (
            <div className="race-grid">
              <div className="race-panel">
                <div className="race-head">
                  <h3>
                    <Flag size={15} />
                    分析范围
                  </h3>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="起始弯"
                      value={first}
                      onChange={(e) => choose(+e.target.value)}
                    >
                      {turns.map((t, i) => (
                        <option value={i} key={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <span>至</span>
                    <select
                      aria-label="结束弯"
                      value={last}
                      onChange={(e) => setLast(+e.target.value)}
                    >
                      {turns.map(
                        (t, i) =>
                          i >= first && (
                            <option value={i} key={t.id}>
                              {i === first ? '单弯' : t.id}
                            </option>
                          ),
                      )}
                    </select>
                  </div>
                </div>
                <TrackSketch track={s.track} start={chain.start} end={chain.end} select={choose} />
                <div className="flex flex-wrap justify-center gap-1">
                  {turns.map((t, i) => (
                    <button
                      key={t.id}
                      onClick={() => choose(i)}
                      aria-pressed={i >= first && i <= last}
                    >
                      {t.id}
                    </button>
                  ))}
                </div>
                <p className="my-2 text-center">
                  选一个起始弯，再用「至」组合连续弯。蓝点为分段线。
                </p>
                {local.length >= 3 ? (
                  <div className="race-head">
                    <button onClick={() => choose(most('meanLoss'))}>
                      平均损失最大 · {turns[most('meanLoss')].id}
                    </button>
                    <button onClick={() => choose(most('sigma'))}>
                      波动最大 · {turns[most('sigma')].id}
                    </button>
                  </div>
                ) : (
                  <p>不足 3 个有效圈，暂不排序训练重点。</p>
                )}
                <div className="mt-4 border-t border-slate-800 pt-3">
                  <div className="race-head">
                    <span>本场逐圈 · 相对{joined ? '弯组' : '该弯'}最佳</span>
                    <span className="font-mono text-slate-300">
                      σ {chain.sigma === null ? '—' : chain.sigma.toFixed(3) + ' s'}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {chain.times.map((t) => (
                      <button
                        key={t.lapNumber}
                        onClick={() => onTarget(t.lapNumber)}
                        aria-pressed={s.targetLapNumber === t.lapNumber}
                        title={'设为目标圈 · ' + t.seconds.toFixed(3) + ' s'}
                      >
                        L{t.lapNumber}{' '}
                        {t.lapNumber === chain.best.lapNumber
                          ? '最佳'
                          : signed(t.seconds - chain.best.seconds)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="race-panel space-y-3">
                <div className="race-head">
                  <h3>
                    <Timer size={16} />
                    {joined ? current.id + ' – ' + turns[last].id + ' 连续弯' : current.name} ·{' '}
                    {chain.start.toFixed(1)}–{chain.end.toFixed(1)} m
                  </h3>
                  <div className="flex gap-2">
                    <button
                      onClick={() =>
                        onCompare({
                          start: chain.start,
                          end: chain.end,
                          name: joined ? current.id + ' – ' + turns[last].id : current.id,
                        })
                      }
                    >
                      对比视频
                    </button>
                    <button onClick={() => onFocus(current.id)}>
                      {joined ? '首弯波形' : '查看波形'} <ArrowUpRight size={14} />
                    </button>
                  </div>
                </div>
                <div className="race-metrics">
                  <div>
                    目标减基准<strong className={tone(chain.delta)}>{signed(chain.delta)} s</strong>
                  </div>
                  <div>
                    基准用时<strong className="text-sky-300">{chain.ref.toFixed(3)} s</strong>
                  </div>
                  <div>
                    目标用时<strong className="text-amber-300">{chain.target.toFixed(3)} s</strong>
                  </div>
                  <div>
                    本场最佳 · L{chain.best.lapNumber}
                    <strong className="text-emerald-300">{chain.best.seconds.toFixed(3)} s</strong>
                  </div>
                </div>
                {joined ? (
                  <div>
                    <div className="flex flex-wrap gap-2">
                      {turns.slice(first, last + 1).map((t) => (
                        <span key={t.id} className={tone(t.delta)}>
                          {t.id} {signed(t.delta)} s
                        </span>
                      ))}
                      <span className={tone(chain.connection)}>
                        连接段 {signed(chain.connection)} s
                      </span>
                    </div>
                    <p className="mt-2">
                      整组用时包含弯间直道。最佳用时来自同一圈。
                      {current.delta * chain.delta < 0
                        ? '首弯和整组的得失方向相反，建议对照末弯出口与后续表现。'
                        : ''}
                    </p>
                  </div>
                ) : (
                  <div>
                    {current.phases.map((d, i) => (
                      <div key={i} className="flex items-center gap-3 py-1">
                        <span>{['入弯', '弯中', '出弯'][i]}</span>
                        <div className="relative h-2 flex-1 rounded-sm bg-slate-800">
                          <div className="absolute left-1/2 top-[-3px] h-3.5 w-px bg-slate-500" />
                          <div
                            className={
                              'absolute h-full rounded-sm ' +
                              (d > 0 ? 'bg-rose-400' : 'bg-emerald-400')
                            }
                            style={{
                              width: (Math.abs(d) / amount) * 50 + '%',
                              left: (d > 0 ? 50 : 50 + (d / amount) * 50) + '%',
                            }}
                          />
                        </div>
                        <span className={'w-20 text-right font-mono ' + tone(d)}>
                          {signed(d)} s
                        </span>
                      </div>
                    ))}
                    <p className="mt-1">
                      负值更快，正值更慢。弯中按弯心附近 {current.before.toFixed(1)}–
                      {current.after.toFixed(1)} m 划分。
                    </p>
                  </div>
                )}
                <Trace
                  trace={chain.trace}
                  entry={[s.corners[first].refEntrySpeedKmh, s.corners[first].targetEntrySpeedKmh]}
                  minimum={
                    joined
                      ? undefined
                      : [s.corners[first].refMinSpeedKmh, s.corners[first].targetMinSpeedKmh]
                  }
                />
                {!joined && (
                  <p>
                    从最低速恢复到 {current.threshold.toFixed(1)} km/h（基准入口的 95%） · 基准{' '}
                    {distance(current.refRecovery)} / 目标 {distance(current.targetRecovery)}
                    。截至下一弯或终点。
                  </p>
                )}
              </div>
            </div>
          ) : (
            <p>未识别独立弯道，可在赛道模板中添加弯道，或查看分段成绩。</p>
          )}
          <section className="race-panel space-y-3">
            <div className="race-head">
              <h3>多圈一致性 · {splitsByLap.length} 个本场有效圈</h3>
              <div className="flex gap-2">
                {turns.length > 0 && (
                  <button aria-pressed={!sectorView} onClick={() => setSectorView(false)}>
                    按弯道
                  </button>
                )}
                <button
                  aria-pressed={sectorView || !turns.length}
                  onClick={() => setSectorView(true)}
                >
                  按分段
                </button>
              </div>
            </div>
            {sectorView || !turns.length ? (
              <>
                <p>
                  按计时分段拼接 {sectorBest.toFixed(3)} s ·
                  每段首尾相接，覆盖全圈。分段点可在赛道模板调整。
                </p>
                <Series rows={sectors} />
              </>
            ) : (
              <Series rows={turns} choose={choose} selected={first} />
            )}
            <p>
              单位为秒。对比 Δt
              为当前目标减基准。各圈着色值和平均损失均相对该行本场最佳，橙色越深表示损失越大。σ
              为区段用时样本标准差，单圈不计算。
            </p>
          </section>
          <Evidence session={s} />
        </>
      )}
    </div>
  );
}
