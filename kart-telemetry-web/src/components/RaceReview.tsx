import { useState } from 'react';
import {
  ArrowUpRight,
  BrainCircuit,
  ChartNoAxesCombined,
  Flag,
  Gauge,
  Grid3X3,
  MapPinned,
  Play,
  Timer,
} from 'lucide-react';
import { combination, type RaceReview as Results } from '../telemetry/raceReview';
import { SIM_LAP_NUMBER, type SessionAnalytics } from '../telemetry/types';
import type { TrackModel } from '../telemetry/trackModel';
import { TrackEditor, TrackSketch } from './TrackEditor';

type Props = {
  session: SessionAnalytics;
  onRef: (n: number) => void;
  onTarget: (n: number) => void;
  onFocus: (id: string) => void;
  onCompare: (region: { start: number; end: number; name: string }) => void;
  onCoach?: (cornerId: string) => void;
  apply: (t?: TrackModel) => void;
};

type SubView = 'corners' | 'matrix' | 'track';

const signed = (n: number, precision = 3) => (n >= 0 ? '+' : '') + n.toFixed(precision);
const tone = (n: number) =>
  Math.abs(n) < 0.0005 ? 'text-slate-300' : n > 0 ? 'text-rose-400' : 'text-emerald-400';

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
            <th>波动 σ</th>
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
                          ? 'rgba(52, 211, 153, 0.14)'
                          : 'rgba(245, 158, 11,' + (0.04 + 0.3 * Math.sqrt(loss / max)) + ')',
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

function SpeedStrip({
  trace,
  entry,
  minimum,
  idealMin,
}: {
  trace: Row['trace'];
  entry: [number, number];
  minimum?: [number, number];
  idealMin?: number;
}) {
  const points: { label: string; ref: number; target: number; afterExit?: number }[] = [
    { label: '入口', ref: entry[0], target: entry[1] },
  ];
  if (minimum) points.push({ label: '弯心最低', ref: minimum[0], target: minimum[1] });
  trace.forEach((p, i) => {
    if (!p) return;
    points.push({
      label: i === 0 ? '出口' : `+${i * 30}m`,
      ref: p.ref,
      target: p.target,
      afterExit: i > 0 ? p.afterExit : undefined,
    });
  });

  const maxSpeed = Math.max(40, ...points.flatMap((p) => [p.ref, p.target]), idealMin ?? 0);

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span className="font-medium text-slate-200">速度阶梯对比（km/h）</span>
        <div className="flex items-center gap-3">
          <span className="text-sky-300">● 基准圈</span>
          <span className="text-amber-300">● 分析圈</span>
          {idealMin !== undefined && (
            <span className="text-emerald-300">模拟最低 {idealMin.toFixed(1)}</span>
          )}
        </div>
      </div>
      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        {points.map((pt) => {
          const diff = pt.target - pt.ref;
          return (
            <div key={pt.label} className="grid grid-cols-[64px_1fr_82px] items-center gap-2.5 text-xs">
              <span className="text-slate-300">{pt.label}</span>
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/80">
                  <div
                    className="h-full rounded-full bg-sky-400/90"
                    style={{ width: `${(pt.ref / maxSpeed) * 100}%` }}
                  />
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/80">
                  <div
                    className="h-full rounded-full bg-amber-400"
                    style={{ width: `${(pt.target / maxSpeed) * 100}%` }}
                  />
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-slate-100">{pt.target.toFixed(1)}</div>
                <div className={'text-[11px] ' + tone(-diff)}>
                  {signed(diff, 1)}
                  {pt.afterExit !== undefined && (
                    <span className="ml-1 text-slate-400">({signed(pt.afterExit, 2)}s)</span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Evidence({ session: s }: { session: SessionAnalytics }) {
  const e = s.evidence;
  return (
    <details className="race-panel">
      <summary className="cursor-pointer font-medium">
        物理模型依据 · 数据支持度 {e.level}
        <span className="ml-2 text-xs font-normal text-slate-400">展开查看估算参数</span>
      </summary>
      <div className="race-grid mt-4">
        <div className="space-y-2 text-xs">
          <h3>
            <Gauge size={16} />
            本场估算参数
          </h3>
          <div>
            横向 {s.sessionGripLimitG.toFixed(2)} g · {s.gripSource}（{e.gripCount} 样本）
          </div>
          <div>
            制动 {s.sessionBrakeLimitG.toFixed(2)} g · {s.brakeSource}（{e.brakeCount} 样本）
          </div>
          <div>
            直道加速 · {e.observed} / {e.bins.length} 个速度区间有实测样本
          </div>
          {e.reasons.map((r) => (
            <p className="text-amber-300" key={r}>
              · {r}
            </p>
          ))}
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
                  <td>{b.count >= 5 ? 'P95' : '经验曲线'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

export function RaceReview({
  session: s,
  onRef,
  onTarget,
  onFocus,
  onCompare,
  onCoach,
  apply,
}: Props) {
  const { turns, sectors, splitsByLap } = s.review;
  const [subView, setSubView] = useState<SubView>('corners');
  const [first, setFirst] = useState(0);
  const [last, setLast] = useState(0);
  const [sectorView, setSectorView] = useState(false);
  const [notice, setNotice] = useState('');

  const current = turns[first];
  const cornerMeta = s.corners[first];
  const chain = current && combination(s.review, s.alignedPoints, first, last);
  const joined = first !== last;

  const choose = (i: number) => {
    setFirst(i);
    setLast(i);
  };

  const local = s.laps.filter((l) => l.isValidFlyingLap && l.sessionTag === 'current');
  const valid = s.laps.filter((l) => l.isValidFlyingLap);
  const sectorBest = sectors.reduce((sum, r) => sum + r.best.seconds, 0);
  const active = s.trackResidualM !== null;
  const amount = current ? Math.max(0.001, ...current.phases.map(Math.abs)) : 1;

  const rankedTurns = turns
    .map((t, idx) => ({
      idx,
      t,
      potential: s.corners[idx]?.physicsPotentialSec ?? 0,
    }))
    .sort((a, b) => Math.max(b.t.delta, b.potential) - Math.max(a.t.delta, a.potential));

  return (
    <div className="race space-y-3">
      {/* Compact Header with Clear Sub-view Switcher */}
      <div className="studio-switcher">
        <div className="segmented-tabs" role="tablist" aria-label="分析视角">
          <button
            role="tab"
            aria-selected={subView === 'corners'}
            aria-pressed={subView === 'corners'}
            onClick={() => setSubView('corners')}
          >
            <ChartNoAxesCombined size={14} />
            弯道诊断
          </button>
          <button
            role="tab"
            aria-selected={subView === 'matrix'}
            aria-pressed={subView === 'matrix'}
            onClick={() => setSubView('matrix')}
          >
            <Grid3X3 size={14} />
            多圈一致性
          </button>
          <button
            role="tab"
            aria-selected={subView === 'track'}
            aria-pressed={subView === 'track'}
            onClick={() => setSubView('track')}
          >
            <MapPinned size={14} />
            赛道模板
          </button>
        </div>

        <div className="duel-row">
          <select
            aria-label="分析基准圈"
            value={s.referenceLapNumber}
            onChange={(e) => onRef(+e.target.value)}
          >
            <option value={SIM_LAP_NUMBER}>
              基准 模拟圈 · {s.simulatedLap.lapTime.toFixed(3)}s
            </option>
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
            <option value={SIM_LAP_NUMBER}>
              目标 模拟圈 · {s.simulatedLap.lapTime.toFixed(3)}s
            </option>
            {local.map((l) => (
              <option value={l.lapNumber} key={l.lapNumber}>
                目标 L{l.lapNumber} · {l.lapTime.toFixed(3)}s
              </option>
            ))}
          </select>
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
          {notice}
        </div>
      )}

      {subView === 'track' && (
        <div className="space-y-3">
          <TrackEditor
            track={s.track}
            active={active}
            apply={(t) => {
              apply(t);
              choose(0);
              setSubView('corners');
              setNotice(t ? '已应用赛道模板 · ' + t.name : '已恢复自动识别');
            }}
          />
          <Evidence session={s} />
        </div>
      )}

      {subView === 'matrix' && (
        <section className="race-panel space-y-3">
          <div className="race-head">
            <h3>多圈一致性热力表 · {splitsByLap.length} 个有效圈</h3>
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
                按分段（拼接 {sectorBest.toFixed(3)}s）
              </button>
            </div>
          </div>
          {sectorView || !turns.length ? (
            <Series rows={sectors} />
          ) : (
            <Series
              rows={turns}
              selected={first}
              choose={(i) => {
                choose(i);
                setSubView('corners');
              }}
            />
          )}
        </section>
      )}

      {subView === 'corners' && (
        <>
          {current && chain ? (
            <div className="race-grid">
              {/* Left: Track Map + Visual Corner Loss Ranking */}
              <div className="race-panel space-y-3">
                <div className="race-head">
                  <h3>
                    <Flag size={15} />
                    赛道弯道选择
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="起始弯"
                      value={first}
                      onChange={(e) => choose(+e.target.value)}
                    >
                      {turns.map((t, i) => (
                        <option value={i} key={t.id}>
                          {t.id}
                        </option>
                      ))}
                    </select>
                    <span className="text-xs text-slate-400">至</span>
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

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-400">按丢秒 / 潜力排序（点击切换）</div>
                  <div className="grid gap-1.5">
                    {rankedTurns.slice(0, 5).map(({ idx, t, potential }) => (
                      <button
                        key={t.id}
                        className="coach-rank"
                        aria-pressed={idx >= first && idx <= last}
                        onClick={() => choose(idx)}
                      >
                        <b>{t.name}</b>
                        <div className="flex items-center gap-3 font-mono text-xs">
                          <span className={tone(t.delta)}>Δ {signed(t.delta, 2)}s</span>
                          {potential > 0.02 && (
                            <span className="text-emerald-300">可追 {potential.toFixed(2)}s</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Right: Clean Visual Diagnostic Card */}
              <div className="race-panel space-y-4">
                <div className="race-head">
                  <h3>
                    <Timer size={16} />
                    {joined ? current.id + ' – ' + turns[last].id + ' 连续弯' : current.name}
                    <span className="ml-1 text-xs font-normal text-slate-400">
                      {chain.start.toFixed(0)}–{chain.end.toFixed(0)} m
                    </span>
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {onCoach && (
                      <button className="race-primary" onClick={() => onCoach(current.id)}>
                        <BrainCircuit size={14} />
                        AI 走线模拟
                      </button>
                    )}
                    <button
                      onClick={() =>
                        onCompare({
                          start: chain.start,
                          end: chain.end,
                          name: joined ? current.id + ' – ' + turns[last].id : current.id,
                        })
                      }
                    >
                      <Play size={13} />
                      视频对比
                    </button>
                    <button onClick={() => onFocus(current.id)}>
                      波形
                      <ArrowUpRight size={13} />
                    </button>
                  </div>
                </div>

                <div className="race-metrics">
                  <div>
                    对比时间差
                    <strong className={tone(chain.delta)}>{signed(chain.delta)} s</strong>
                  </div>
                  <div>
                    模拟可追潜力
                    <strong className="text-emerald-300">
                      {joined ? '—' : `-${(cornerMeta?.physicsPotentialSec ?? 0).toFixed(2)} s`}
                    </strong>
                  </div>
                  <div>
                    横向抓地利用
                    <strong className="text-sky-300">
                      {joined ? '—' : `${cornerMeta?.gripUtilizationPct ?? 0}%`}
                    </strong>
                  </div>
                  <div>
                    本场最佳 · L{chain.best.lapNumber}
                    <strong className="text-amber-300">{chain.best.seconds.toFixed(3)} s</strong>
                  </div>
                </div>

                {joined ? (
                  <div className="flex flex-wrap gap-2 rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-xs">
                    {turns.slice(first, last + 1).map((t) => (
                      <span key={t.id} className={tone(t.delta)}>
                        {t.id} {signed(t.delta)}s
                      </span>
                    ))}
                    <span className={tone(chain.connection)}>
                      连接段 {signed(chain.connection)}s
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-200">
                      入弯 / 弯心 / 出弯 时间得失（负值更快）
                    </div>
                    {current.phases.map((d, i) => (
                      <div key={i} className="flex items-center gap-3 py-0.5 text-xs">
                        <span className="w-9 text-slate-300">{['入弯', '弯中', '出弯'][i]}</span>
                        <div className="relative h-2 flex-1 rounded-full bg-slate-800">
                          <div className="absolute left-1/2 top-[-2px] h-3 w-px bg-slate-500" />
                          <div
                            className={
                              'absolute h-full rounded-full ' +
                              (d > 0 ? 'bg-rose-400' : 'bg-emerald-400')
                            }
                            style={{
                              width: (Math.abs(d) / amount) * 50 + '%',
                              left: (d > 0 ? 50 : 50 + (d / amount) * 50) + '%',
                            }}
                          />
                        </div>
                        <span className={'w-16 text-right font-mono ' + tone(d)}>
                          {signed(d)} s
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <SpeedStrip
                  trace={chain.trace}
                  entry={[s.corners[first].refEntrySpeedKmh, s.corners[first].targetEntrySpeedKmh]}
                  minimum={
                    joined
                      ? undefined
                      : [s.corners[first].refMinSpeedKmh, s.corners[first].targetMinSpeedKmh]
                  }
                  idealMin={joined ? undefined : cornerMeta?.idealMinSpeedKmh}
                />

                {/* Per-lap quick selector for this turn */}
                <div className="border-t border-slate-800 pt-3">
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
                    <span>点击单圈切换目标圈</span>
                    <span className="font-mono">
                      σ {chain.sigma === null ? '—' : chain.sigma.toFixed(3) + ' s'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {chain.times.map((t) => (
                      <button
                        key={t.lapNumber}
                        onClick={() => onTarget(t.lapNumber)}
                        aria-pressed={s.targetLapNumber === t.lapNumber}
                      >
                        L{t.lapNumber}{' '}
                        {t.lapNumber === chain.best.lapNumber
                          ? '最佳'
                          : signed(t.seconds - chain.best.seconds, 2)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <section className="race-panel text-center">
              <p>未识别独立弯道，可切换到「赛道模板」手动标记弯道。</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
