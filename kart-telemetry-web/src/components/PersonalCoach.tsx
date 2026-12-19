import { Memory } from '../history/Memory';
import type { Entry } from '../history/model';
import { useMemo } from 'react';
import {
  Activity,
  BrainCircuit,
  Download,
  Flame,
  Gauge,
  Play,
  SlidersHorizontal,
  Target,
} from 'lucide-react';
import {
  goals,
  feedback,
  metric,
  metricName,
  note,
  planSession,
  trainingSteps,
  type Options,
  type Focus,
  type Goal,
} from '../telemetry/personalCoach';
import type { CornerSegment, SessionAnalytics } from '../telemetry/types';
import { CoachLineSimulator } from './CoachLineSimulator';

type Props = {
  past?: Entry[];
  session: SessionAnalytics;
  options: Options;
  update: (o: Options) => void;
  selected: string;
  choose: (id: string) => void;
  inspect: (card: Focus, video: boolean) => void;
};

const seconds = (v: number) => v.toFixed(3) + ' s';
const signed = (n: number, d = 3) =>
  Math.abs(n) < 0.5 * 10 ** -d ? (0).toFixed(d) : (n >= 0 ? '+' : '') + n.toFixed(d);
const ids = (list: number[]) => list.map((n) => 'L' + n).join('、');

function save(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

function cornerDiagnosticSummary(corner: CornerSegment) {
  const vminGap = corner.idealMinSpeedKmh - corner.targetMinSpeedKmh;
  const exitGap = corner.idealExitSpeedKmh - corner.targetExitSpeedKmh;
  const absOff = Math.abs(corner.apexLineOffsetM);
  const offDir = corner.apexLineOffsetM >= 0 ? '偏左' : '偏右';
  const earlyPinch = corner.lineAsymmetryRatio >= 1.25;
  const coast = corner.targetCoastingSeconds;

  const issues: string[] = [];
  if (absOff >= 0.4) issues.push(`弯心路线相对标杆${offDir}约 ${absOff.toFixed(1)} m`);
  if (earlyPinch) issues.push('入弯切入偏早，弯后段被迫收紧路线');
  if (vminGap >= 2.0) issues.push(`弯心最低速低 ${vminGap.toFixed(1)} km/h`);
  if (exitGap >= 2.0) issues.push(`出弯速度低 ${exitGap.toFixed(1)} km/h`);
  if (coast >= 0.28) issues.push(`弯中空油滑行 ${coast.toFixed(2)}s`);
  if (!issues.length) issues.push('走线与过弯节奏已很接近标杆');

  let action = '顺着绿色走线保持更流畅的圆弧轨迹，出弯尽早摆正车身。';
  if (earlyPinch) {
    action = '尝试略微晚一点切入弯心（晚 Apex），把弯后段路线打开，让出弯更顺畅地给油。';
  } else if (absOff >= 0.45) {
    action = `入弯前先用足外侧宽度，弯心向${corner.apexLineOffsetM >= 0 ? '右侧' : '左侧'}多贴近约 ${absOff.toFixed(1)} m，把整段弯弧拉圆。`;
  } else if (exitGap >= 2.2) {
    action = '弯心不要强抢速度，优先把车头对准出弯直道，顺势放宽到外侧路肩全油加速。';
  } else if (vminGap >= 2.5) {
    action = '保持路线连贯、减少弯中二次打方向，尝试多带一点弯心速度通过。';
  }
  return { issues, action };
}

export function PersonalCoach({
  past = [],
  session,
  options: o,
  update,
  selected,
  choose,
  inspect,
}: Props) {
  const plan = useMemo(() => planSession(session, o), [session, o]);
  const { laps, baseline, validation, cards, focus, warnings, tolerance } = plan;

  const sortedByPotential = useMemo(
    () =>
      [...session.corners].sort(
        (a, b) =>
          Math.max(b.physicsPotentialSec, b.deltaSeconds) -
          Math.max(a.physicsPotentialSec, a.deltaSeconds),
      ),
    [session.corners],
  );

  const c = cards.find((v) => v.turn.id === selected) ?? focus ?? cards[0];
  const activeCorner =
    session.corners.find((x) => x.id === (selected || c?.turn.id)) ?? sortedByPotential[0];

  const change = (patch: Partial<Options>) => {
    choose('');
    update({ ...o, ...patch });
  };
  const goal = o.goal;
  const available = laps.length - o.excluded.filter((l) => laps.includes(l)).length;
  const toggle = (n: number) => {
    const excluded = o.excluded.includes(n)
      ? o.excluded.filter((v) => v !== n)
      : [...o.excluded, n];
    change({ excluded });
  };

  const diag = activeCorner ? cornerDiagnosticSummary(activeCorner) : null;

  return (
    <div className="race coach space-y-4">
      {/* Top Goal Switcher + Compact Controls */}
      <section className="studio-switcher">
        <div className="duel-row">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <BrainCircuit size={17} className="text-amber-400" />
            AI 赛车教练
          </h3>
          <div className="segmented-tabs">
            {(Object.keys(goals) as Goal[]).map((g) => (
              <button key={g} aria-pressed={goal === g} onClick={() => change({ goal: g })}>
                {goals[g]}
              </button>
            ))}
          </div>
        </div>
        <div className="duel-row">
          {c && (
            <button
              onClick={() =>
                save(note(session, plan, c, o), 'ApexKart-' + c.turn.id + '-' + goal)
              }
            >
              <Download size={14} />
              导出训练单
            </button>
          )}
        </div>
      </section>

      {c && <Memory past={past} card={c} cards={cards} goal={goal} choose={choose} />}

      {!activeCorner ? (
        <section className="race-panel text-center">
          <p>当前未识别弯道，请先在「弯道分析 → 赛道模板」中标注弯道。</p>
        </section>
      ) : (
        <>
          {/* Center Stage: Priority Corner Selector + Live AI Ghost Simulator */}
          <div className="grid gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
            {/* Left Sidebar: Ranked Corners by Gain Potential */}
            <aside className="race-panel space-y-3">
              <div className="race-head">
                <h3>
                  <Flame size={15} />
                  提速优先级
                </h3>
                <span className="text-xs text-slate-400">{session.corners.length} 弯</span>
              </div>
              <div className="space-y-1.5">
                {sortedByPotential.map((turn, idx) => {
                  const active = turn.id === activeCorner.id;
                  const gain =
                    turn.physicsPotentialSec > 0.02
                      ? turn.physicsPotentialSec
                      : Math.max(0, turn.deltaSeconds);
                  return (
                    <button
                      key={turn.id}
                      className="coach-rank"
                      aria-pressed={active}
                      onClick={() => choose(turn.id)}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <span className="font-mono text-xs opacity-70">0{idx + 1}</span>
                        <b>{turn.name}</b>
                      </div>
                      <span className="font-mono text-xs">
                        {gain > 0.01 ? `-${gain.toFixed(2)}s` : '接近极限'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {c && (
                <div className="space-y-1.5 border-t border-slate-800 pt-3">
                  <button className="w-full" onClick={() => inspect(c, false)}>
                    <Activity size={14} />
                    查看本弯遥测波形
                  </button>
                  <button className="w-full" onClick={() => inspect(c, true)}>
                    <Play size={14} />
                    查看实拍双圈视频
                  </button>
                </div>
              )}
            </aside>

            {/* Right Main Stage: Animated AI Ghost Racing-Line Simulator */}
            <CoachLineSimulator session={session} corner={activeCorner} />
          </div>

          {/* 3 Clear, Actionable Coaching Cards focused on Racing Line & Rhythm */}
          {diag && (
            <section className="coach-steps" aria-label="本弯核心走线建议">
              <div>
                <small className="flex items-center gap-1.5">
                  <Target size={13} />
                  01 · 重点弯道
                </small>
                <h3>{activeCorner.name}</h3>
                <p>
                  本弯可追空间{' '}
                  <strong className="font-mono text-emerald-300">
                    -{activeCorner.physicsPotentialSec.toFixed(2)}s
                  </strong>
                  {Math.abs(activeCorner.deltaSeconds) >= 0.01 && (
                    <>
                      ，相对基准圈{' '}
                      <strong
                        className={
                          'font-mono ' +
                          (activeCorner.deltaSeconds > 0 ? 'text-rose-300' : 'text-emerald-300')
                        }
                      >
                        {signed(activeCorner.deltaSeconds, 2)}s
                      </strong>
                    </>
                  )}
                  。
                </p>
              </div>
              <div>
                <small className="flex items-center gap-1.5">
                  <Gauge size={13} />
                  02 · 走线与节奏差异
                </small>
                <h3>{diag.issues[0]}</h3>
                <p>{diag.issues.join('；')}。</p>
              </div>
              <div>
                <small className="flex items-center gap-1.5">
                  <Flame size={13} />
                  03 · 下节怎么开
                </small>
                <h3>路线调整重点</h3>
                <p>{diag.action}</p>
              </div>
            </section>
          )}

          {/* Optional Training Plan & Holdout Validation */}
          {c && c.eligible && (
            <section className="race-panel space-y-3">
              <div className="race-head">
                <h3>下一节专项练习计划（{o.budget} 圈）</h3>
                <div className="duel-row">
                  <select
                    aria-label="练习圈数"
                    value={o.budget}
                    onChange={(e) => update({ ...o, budget: +e.target.value })}
                  >
                    {[6, 9, 12].map((n) => (
                      <option key={n} value={n}>
                        练习 {n} 圈
                      </option>
                    ))}
                  </select>
                  <button
                    className="race-primary"
                    onClick={() =>
                      save(note(session, plan, c, o), 'ApexKart-' + c.turn.id + '-' + goal)
                    }
                  >
                    <Download size={14} />
                    下载训练单
                  </button>
                </div>
              </div>
              <div className="coach-steps">
                {trainingSteps(c, o, tolerance).map((step, i) => (
                  <div key={step.title}>
                    <small>
                      0{i + 1} / 第 {step.laps} 圈
                    </small>
                    <h3>{step.title}</h3>
                    <p>{step.body}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {c?.check && (
            <section className="race-panel space-y-2">
              <div className="race-head">
                <h3>留出复测结果 · {ids(validation)}</h3>
                <b className={c.met ? 'text-emerald-300' : 'text-amber-300'}>
                  {c.met === null ? '仅观察' : c.met ? '本组达标' : '尚未达标'}
                </b>
              </div>
              <div className="font-mono text-sm">
                {metricName(goal)} {seconds(c.values.value)} → {seconds(c.check.value)} (
                {signed(c.check.value - c.values.value)} s)
              </div>
              <p>{feedback(c, goal, tolerance)}</p>
            </section>
          )}

          {/* Collapsible Advanced Filters & Statistical Evidence */}
          <details className="race-panel">
            <summary className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-300">
              <SlidersHorizontal size={14} className="text-sky-400" />
              样本筛选、留出复测与模型数据依据（基线 {baseline.length} 圈
              {c?.supported ? ' · 2-NN 速度模型已验证' : ''}）
            </summary>
            <div className="mt-4 space-y-3">
              <div className="duel-row">
                <span className="text-xs text-slate-400">点击排除受干扰圈：</span>
                {laps.map((n) => (
                  <button
                    key={n}
                    aria-label={'教练圈 L' + n}
                    aria-pressed={!o.excluded.includes(n)}
                    className={validation.includes(n) ? 'coach-test' : ''}
                    onClick={() => toggle(n)}
                  >
                    L{n}
                    {validation.includes(n) ? ' 复测' : ''}
                  </button>
                ))}
                {o.excluded.length > 0 && (
                  <button onClick={() => change({ excluded: [] })}>恢复全部</button>
                )}
                <select
                  aria-label="留出复测圈"
                  value={o.holdout}
                  onChange={(e) => change({ holdout: +e.target.value })}
                >
                  <option value="0">全部用于分析</option>
                  {[2, 3, 4].map((n) => (
                    <option key={n} value={n} disabled={available < n + 3}>
                      末 {n} 圈复测
                    </option>
                  ))}
                </select>
              </div>
              {!!warnings.length && (
                <p className="text-amber-300">数据提示：{warnings.join(' · ')}</p>
              )}
              {c && (
                <div className="text-xs text-slate-400 space-y-1">
                  <p>
                    基线对照：较快 L{c.fast.lapNumber}（{seconds(metric(c.fast, goal))}）vs 较慢 L
                    {c.slow.lapNumber}（{seconds(metric(c.slow, goal))}），筛选门槛{' '}
                    {seconds(tolerance)}。
                  </p>
                  {c.model && c.example && (
                    <p>
                      近邻速度模型误差 {seconds(c.model.mae)}（盲猜中位数{' '}
                      {seconds(c.model.blind)}），与 L{c.example.lap} 速度最接近的是{' '}
                      {ids(c.example.neighbours)}。
                    </p>
                  )}
                </div>
              )}
            </div>
          </details>
        </>
      )}
    </div>
  );
}
