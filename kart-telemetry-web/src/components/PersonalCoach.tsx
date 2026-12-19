import { Memory } from '../history/Memory';
import type { Entry } from '../history/model';
import { useMemo } from 'react';
import { BrainCircuit, Download, Flag, Play, Activity, Route } from 'lucide-react';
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
  type Plan,
  type Goal,
} from '../telemetry/personalCoach';
import type { SessionAnalytics } from '../telemetry/types';
import { TrackSketch } from './TrackEditor';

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
const periods = ['入弯', '弯中', '出弯'];
function save(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

function Evidence({ card: c, plan: p, goal }: { card: Focus; plan: Plan; goal: Goal }) {
  const { model, example } = c;
  return (
    <details className="race-panel">
      <summary className="cursor-pointer font-medium">
        模型与数据依据 · {c.supported ? '近邻模型支持该对比' : '采用实测统计'} · {p.baseline.length}{' '}
        圈
      </summary>
      <div className="mt-3 space-y-2">
        <p>
          用本场圈的入口、最低和出口速度寻找最相近的两圈，取平均用时。每次留出一圈做验证，比较近邻回归与其余圈中位数的平均绝对误差。速度和用时的关联不能证明驾驶动作的因果关系。
        </p>
        {model && example ? (
          <>
            <p>
              近邻误差 {seconds(model.mae)}，中位数误差 {seconds(model.blind)}。只有中位数误差至少
              0.010 s、近邻误差减少至少 15%，且能区分所选两圈时才采纳。
            </p>
            <p>
              以 L{example.lap} 为例，速度最相似的是 {ids(example.neighbours)}。
              {goal === 'exit' ? '出弯区间' : '整弯'}估计 {seconds(example.predicted)}，实测{' '}
              {seconds(example.actual)}。
            </p>
          </>
        ) : (
          <p>
            {p.warnings.length
              ? '数据质量受限，停用速度模型。'
              : '至少需要 5 个基线圈才评估速度模型。'}
          </p>
        )}
        <p>
          筛选门槛 {seconds(p.tolerance)}。
          {goal === 'exit'
            ? '按第 75 百分位和中位数之差排序，重复次数统计慢于中位数至少一个门槛的圈。'
            : goal === 'pace'
              ? '按中位数和第 25 百分位之差排序，重复次数统计慢于第 25 百分位至少一个门槛的圈。'
              : '按第 75 与第 25 百分位之差排序，重复次数统计慢于第 25 百分位至少一个门槛的圈。'}
          至少重复两次且排序差值达到门槛才安排训练。门槛和练习目标属于经验规则。
        </p>
        <p>
          全场统一使用现有距离轴和弯道边界。筛选只改变教练的样本。外部参考、无效圈和留出圈均不参与排名。建议停车后复盘。
        </p>
      </div>
    </details>
  );
}

function Proof({ card: c, goal, plan: p }: { card: Focus; goal: Goal; plan: Plan }) {
  const { fast, slow, turn: t } = c;
  const exit = goal === 'exit';
  const delta = metric(slow, goal) - metric(fast, goal);
  const range = exit ? [t.after, t.followEnd] : [t.start, t.end];
  const rows = c.train.concat(c.test);
  const best = Math.min(...rows.map((r) => metric(r, goal)));
  const max = Math.max(...rows.map((r) => metric(r, goal) - best), 0.001);
  const width = Math.max(...c.phaseDiff.map(Math.abs), 0.001);
  return (
    <>
      <p>
        计时 {range[0].toFixed(1)}–{range[1].toFixed(1)} m。
        {exit ? '从弯中段结束算到出口后最多 30 m，在下一弯入口或终点截断。' : ''}
        {c.eligible
          ? '本场有 ' + c.repeats + ' 个基线圈超过差距门槛。'
          : '差距较小或重复次数不足，先观察。'}
      </p>
      <div className="coach-bars" aria-label="逐圈区间用时">
        {rows.map((r, i) => (
          <div
            key={r.lapNumber}
            className={
              i >= p.baseline.length
                ? 'text-violet-300'
                : r === fast
                  ? 'text-sky-300'
                  : r === slow
                    ? 'text-amber-300'
                    : 'text-slate-400'
            }
          >
            <small>{metric(r, goal).toFixed(3)}</small>
            <div
              style={{
                height: 5 + (32 * (metric(r, goal) - best)) / max,
                background: 'currentColor',
              }}
            />
            <span>
              L{r.lapNumber}
              {i >= p.baseline.length ? ' 复测' : ''}
            </span>
          </div>
        ))}
      </div>
      <p>
        柱越高，用时越长。蓝色和橙色取自基线中靠近快、慢四分位的实际圈。L{slow.lapNumber} 比 L
        {fast.lapNumber} 在该区间的用时差为 {signed(delta)} s。
      </p>
      <div className="coach-splits">
        {c.phaseDiff.map((v, i) => (
          <div key={i}>
            {periods[i]}{' '}
            <span className={v > 0 ? 'text-rose-300' : 'text-emerald-300'}>{signed(v)} s</span>
            <div className="mt-1 h-1 rounded bg-slate-800">
              <div
                className={'h-1 rounded ' + (v > 0 ? 'bg-rose-400' : 'bg-emerald-400')}
                style={{ width: (100 * Math.abs(v)) / width + '%' }}
              />
            </div>
          </div>
        ))}
      </div>
      <p>
        三段均为整弯内的时间差。
        {exit
          ? '出口后额外差值 ' +
            signed(slow.extended - slow.seconds - (fast.extended - fast.seconds)) +
            ' s。'
          : ''}
        速度差（L{slow.lapNumber} 减 L{fast.lapNumber}） · 入口 {signed(c.speedDiff[0], 1)} / 最低{' '}
        {signed(c.speedDiff[1], 1)} / 出口 {signed(c.speedDiff[2], 1)} km/h。
      </p>
      {c.outlier && (
        <p>
          <span className="text-amber-300">检测到异常慢圈。先核对交通或失误，再决定是否排除。</span>
        </p>
      )}
    </>
  );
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
  const c = cards.find((v) => v.turn.id === selected) ?? focus ?? cards[0];
  const change = (patch: Partial<Options>) => {
    choose('');
    update({ ...o, ...patch });
  };
  const goal = o.goal;
  const available = laps.length - o.excluded.filter((l) => laps.includes(l)).length;
  const anomalies = cards
    .filter((v) => v.outlier)
    .map(
      (v) =>
        v.turn.id +
        ' / L' +
        v.train.reduce((a, b) => (metric(a, goal) >= metric(b, goal) ? a : b)).lapNumber,
    );
  const toggle = (n: number) => {
    const excluded = o.excluded.includes(n)
      ? o.excluded.filter((v) => v !== n)
      : [...o.excluded, n];
    change({ excluded });
  };
  return (
    <div className="race coach space-y-3">
      <section className="race-panel space-y-3">
        <div className="race-head">
          <div className="duel-row">
            <h3>
              <BrainCircuit size={18} />
              AI 赛车教练
            </h3>
            {(Object.keys(goals) as Goal[]).map((g) => (
              <button key={g} aria-pressed={goal === g} onClick={() => change({ goal: g })}>
                {goals[g]}
              </button>
            ))}
          </div>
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
        </div>
        <div className="duel-row">
          <span className="text-xs text-slate-400">参与分析 · 点击排除干扰圈</span>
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
          <span className="ml-auto text-xs text-slate-400">速度模型 · 仅使用本场有效圈</span>
        </div>
        {!!warnings.length && (
          <p role="status">
            <span className="text-amber-300">
              {warnings.join(' · ')}。仅做保守统计，暂不采用速度模型。
            </span>
          </p>
        )}
      </section>
      {c && <Memory past={past} card={c} cards={cards} goal={goal} choose={choose} />}
      {!c ? (
        <section className="race-panel space-y-2">
          <h3>{!session.review.turns.length ? '请先定义弯道' : '需要至少 3 个基线圈'}</h3>
          <p>
            {!session.review.turns.length
              ? '在「专业分析 → 赛道模板」内补充弯道入口、弯心和出口。'
              : '当前基线有 ' +
                baseline.length +
                ' 圈。先积累可比较的完整圈，或检查是否排除过多圈。少于 5 圈只比较实测用时。'}
          </p>
          {!!o.holdout && <button onClick={() => change({ holdout: 0 })}>取消留出</button>}
        </section>
      ) : (
        <>
          <div className="race-grid">
            <section className="race-panel space-y-2">
              <div className="race-head">
                <h3>
                  <Route size={16} />
                  优先复盘
                </h3>
                <span className="text-xs text-slate-400">{baseline.length} 个基线圈</span>
              </div>
              <TrackSketch
                track={session.track}
                start={c.turn.start}
                end={goal === 'exit' ? c.turn.followEnd : c.turn.end}
                select={(i) => choose(session.review.turns[i].id)}
              />
              <div className="duel-row">
                {cards
                  .slice()
                  .sort((a, b) => a.turn.start - b.turn.start)
                  .map((v) => (
                    <button
                      key={v.turn.id}
                      aria-pressed={c === v}
                      onClick={() => choose(v.turn.id)}
                    >
                      {v.turn.id}
                    </button>
                  ))}
              </div>
              <div className="space-y-1">
                {cards
                  .filter((v) => v.eligible)
                  .slice(0, 3)
                  .map((v, i) => (
                    <button
                      className="coach-rank"
                      key={v.turn.id}
                      onClick={() => choose(v.turn.id)}
                    >
                      <b>
                        {i + 1}　{v.turn.name}
                      </b>
                      <span>
                        {v.repeats} 圈 · {seconds(v.score)}
                      </span>
                    </button>
                  ))}
              </div>
              <p>
                {focus
                  ? (goal === 'pace'
                      ? '按典型用时与较快用时的差距排序。'
                      : goal === 'exit'
                        ? '按较慢出弯与典型出弯的用时差排序。'
                        : '按中间一半圈的用时跨度排序。') + '各弯差距不能相加。'
                  : '没有达到重复差距门槛的弯道，建议先维持现有节奏并补充数据。'}
              </p>
              {!!anomalies.length && <p>需核对异常慢圈 · {anomalies.join('、')}</p>}
            </section>
            <section className="race-panel space-y-3">
              <div className="race-head">
                <h3>
                  <Flag size={16} />
                  {c.turn.name} · {c.concern}
                </h3>
                <span className="text-xs text-sky-300">
                  {c.supported ? '近邻模型支持' : '实测对比'}
                </span>
              </div>
              <div className="race-metrics">
                <div>
                  基线<strong className="text-white">{seconds(c.values.value)}</strong>
                </div>
                <div>
                  练习目标
                  <strong className="text-emerald-300">
                    {c.eligible ? seconds(c.target) : '观察'}
                  </strong>
                </div>
                <div>
                  较快 · L{c.fast.lapNumber}
                  <strong className="text-sky-300">{seconds(metric(c.fast, goal))}</strong>
                </div>
                <div>
                  较慢 · L{c.slow.lapNumber}
                  <strong className="text-amber-300">{seconds(metric(c.slow, goal))}</strong>
                </div>
              </div>
              <p>
                考核指标 · {metricName(goal)}
                {!c.eligible
                  ? '。'
                  : goal === 'steady'
                    ? '，目标是将中间一半圈的用时跨度缩小 20%。'
                    : goal === 'exit'
                      ? '，目标是把较慢一侧拉回本场中位水平。'
                      : '，目标取自本场第 25 百分位。'}
              </p>
              {c.signal && (
                <div className="rounded-lg border border-sky-900 bg-sky-950/40 px-3 py-2 text-xs text-sky-200">
                  {c.signal} 仅供定位复盘重点。
                </div>
              )}
              <Proof card={c} goal={goal} plan={plan} />
              <div className="duel-row">
                <button onClick={() => inspect(c, false)}>
                  <Activity size={15} />
                  查看两圈波形
                </button>
                <button onClick={() => inspect(c, true)}>
                  <Play size={15} />
                  双圈视频复盘
                </button>
              </div>
            </section>
          </div>
          {c.check && (
            <section className="race-panel space-y-2">
              <div className="race-head">
                <h3>留出复测 · {ids(validation)}</h3>
                <b className={c.met ? 'text-emerald-300' : 'text-amber-300'}>
                  {c.met === null ? '仅观察' : c.met ? '本组达标' : '尚未达标'}
                </b>
              </div>
              <div>
                {metricName(goal)}　{seconds(c.values.value)} → {seconds(c.check.value)}　(
                {signed(c.check.value - c.values.value)} s)
              </div>
              <p>
                {goal === 'steady' ? '整弯' : '入口至 ' + c.turn.followEnd.toFixed(1) + ' m 的'}
                用时中位数 {seconds(c.check.guard)}
                ，上限 {seconds(c.values.guard + tolerance)}。{feedback(c, goal, tolerance)}
                留出圈未参与模型拟合与排名，组间差异无法单独证明训练效果。
              </p>
            </section>
          )}
          {c.eligible ? (
            <section className="race-panel space-y-3">
              <div className="race-head">
                <h3>下一组 · {c.turn.id} 专项训练</h3>
                <button
                  className="race-primary"
                  onClick={() =>
                    save(note(session, plan, c, o), 'ApexKart-' + c.turn.id + '-' + goal)
                  }
                >
                  <Download size={15} />
                  下载训练单
                </button>
              </div>
              <div className="coach-steps">
                {trainingSteps(c, o, tolerance).map((step, i) => (
                  <div key={step.title}>
                    <small>
                      0{i + 1}　/　第 {step.laps} 圈
                    </small>
                    <h3>{step.title}</h3>
                    <p>{step.body}</p>
                  </div>
                ))}
              </div>
              <p>一次只练一项，停车后再看数据。交通、车辆或路面条件变化时分开比较。</p>
            </section>
          ) : (
            <div className="race-panel">
              <h3>先核对录像</h3>
              <p>本弯暂不设提速目标。{c.advice}</p>
            </div>
          )}
          <Evidence card={c} plan={plan} goal={goal} />
        </>
      )}
    </div>
  );
}
