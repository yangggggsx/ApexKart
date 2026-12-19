import type { RaceReview } from './raceReview';
import type { SessionAnalytics } from './types';

export const goals = { pace: '提升节奏', steady: '稳定圈速', exit: '改善出弯' };
export type Goal = keyof typeof goals;
type Turn = RaceReview['turns'][number];
type Run = Turn['runs'][number];
export type Options = { goal: Goal; excluded: number[]; holdout: number; budget: number };
export const initialOptions: Options = { goal: 'pace', excluded: [], holdout: 0, budget: 9 };

export function quantile(values: number[], q: number) {
  if (!values.length) throw new Error('缺少可用圈');
  const sorted = values.slice().sort((a, b) => a - b);
  const k = (values.length - 1) * q;
  return sorted[Math.floor(k)] + (sorted[Math.ceil(k)] - sorted[Math.floor(k)]) * (k % 1);
}
function stats(values: number[]) {
  const low = quantile(values, 0.25),
    high = quantile(values, 0.75);
  return { median: quantile(values, 0.5), low, high, spread: high - low };
}
const median = (values: number[]) => quantile(values, 0.5);
export const metric = (run: Run, goal: Goal) => (goal === 'exit' ? run.finish : run.seconds);
const guard = (run: Run, goal: Goal) => (goal === 'steady' ? run.seconds : run.extended);

// Local two-neighbour regression. Estimate a held-out interval from its speed
// signature, using no split times from that lap, and compare against a blind median.
function fit(rows: Run[], goal: Goal, omit = -1) {
  const predictions = rows.map((test) => {
    const others = rows.filter((r) => r.lapNumber !== test.lapNumber);
    const neighbours = others
      .map((r) => ({
        row: r,
        dist: r.speeds.reduce((v, x, i) => (i === omit ? v : v + (x - test.speeds[i]) ** 2), 0),
      }))
      .sort((a, b) => a.dist - b.dist);
    // Include ties, so identical speeds never imply a preferred lap number.
    const near = neighbours.filter((n) => n.dist <= neighbours[1].dist + 1e-9);
    const predicted = near.reduce((total, n) => total + metric(n.row, goal), 0) / near.length;
    const actual = metric(test, goal);
    return {
      lap: test.lapNumber,
      neighbours: near.map((n) => n.row.lapNumber),
      predicted,
      actual,
      error: Math.abs(predicted - actual),
      blind: Math.abs(median(others.map((r) => metric(r, goal))) - actual),
    };
  });
  const mae = predictions.reduce((v, p) => v + p.error, 0) / rows.length;
  const blind = predictions.reduce((v, p) => v + p.blind, 0) / rows.length;
  return { mae, blind, predictions, accepted: blind >= 0.01 && mae <= blind * 0.85 };
}

export function speedModel(rows: Run[], goal: Goal) {
  if (rows.length < 5) return null;
  const model = fit(rows, goal);
  // Refit without each input. An error increase suggests a useful point
  // to inspect, not a speed target or a causal effect.
  const impact = model.accepted ? [0, 1, 2].map((i) => fit(rows, goal, i).mae - model.mae) : [];
  const highest = Math.max(...impact);
  const feature = highest >= 0.01 ? impact.indexOf(highest) : -1;
  return { ...model, impact, feature };
}
export function limitations(s: SessionAnalytics) {
  const q = s.quality;
  return [
    s.sampleRateHz < 8 ? '采样率低于 8 Hz' : '',
    q.derivedSpeedPoints ? '含位置推算速度' : '',
    q.gapCount ? '日志有采样缺口' : '',
    q.jitterPct > 5 ? '采样间隔波动偏大' : '',
    (q.speedMismatchPct ?? 0) > 5 ? '速度与位置偏差较大' : '',
  ].filter(Boolean);
}
function evaluate(rows: Run[], goal: Goal) {
  const interval = stats(rows.map((r) => metric(r, goal)));
  return {
    ...interval,
    guard: median(rows.map((r) => guard(r, goal))),
    value: goal === 'steady' ? interval.spread : goal === 'exit' ? interval.high : interval.median,
  };
}

export function trainingTolerance(s: SessionAnalytics, limited: boolean): number {
  return Math.max(0.025, 0.35 / Math.max(s.sampleRateHz, 1)) * (limited ? 1.5 : 1);
}

export function trainingSignal(train: Run[], goal: Goal, tolerance: number) {
  const values = evaluate(train, goal);
  const gap = values.median - values.low;
  const score =
    goal === 'steady' ? values.spread : goal === 'exit' ? values.high - values.median : gap;
  const threshold = goal === 'exit' ? values.median : values.low;
  const repeats = train.filter((r) => metric(r, goal) >= threshold + tolerance).length;
  const eligible = score >= tolerance && repeats >= 2;

  return { values, score, repeats, eligible: train.length >= 3 && eligible };
}

function assess(
  turn: Turn,
  train: Run[],
  test: Run[],
  goal: Goal,
  tolerance: number,
  limited: boolean,
) {
  const { values, score, repeats, eligible } = trainingSignal(train, goal, tolerance);
  const sorted = train
    .slice()
    .sort((a, b) => metric(a, goal) - metric(b, goal) || a.lapNumber - b.lapNumber);
  const outlier =
    metric(sorted.at(-1)!, goal) - values.high > Math.max(1.5 * values.spread, tolerance * 2);
  // Select actual laps near the quartiles. Avoid coaching directly from a single extreme.
  const last = train.length - 1;
  const fast = sorted[Math.floor(last / 4)],
    slow = sorted[Math.ceil(last * 0.75)];
  const phaseDiff = slow.parts.map((x, i) => x - fast.parts[i]);
  const speedDiff = slow.speeds.map((x, i) => x - fast.speeds[i]);
  const phase = phaseDiff.indexOf(Math.max(...phaseDiff));
  const model = limited ? null : speedModel(train, goal);
  const example = model?.predictions.find((p) => p.lap === slow.lapNumber);
  const predictedFast = model?.predictions.find((p) => p.lap === fast.lapNumber);
  const supported = !!(
    model?.accepted &&
    example &&
    predictedFast &&
    example.predicted - predictedFast.predicted >= tolerance
  );
  const concern =
    goal === 'steady'
      ? '稳定性'
      : goal === 'exit'
        ? '出口衔接'
        : phase === 0 && speedDiff[0] < -1
          ? '入口前已有速度差'
          : ['入弯段', '弯心附近', '出弯段'][phase];
  const feature = supported && model ? model.feature : -1;
  const signal =
    feature < 0
      ? ''
      : '优先核对' +
        ['入口速度', '弯内最低速度', '出口速度'][feature] +
        '。移除这项数据后，模型平均误差增加 ' +
        model!.impact[feature].toFixed(3) +
        ' 秒。';
  const source = concern;
  const cue =
    source === '稳定性'
      ? '在视频中找一个每圈都能看见的固定参照物，逐圈核对经过它时的车身位置。保留同一参照物，观察时间散布能否缩小。'
      : source === '入口前已有速度差'
        ? '从入口前回看上一段走线和前车位置，标记速度差首次出现的地点。先核对到达入口前的差异，避免把整段损失归因于弯内操作。'
        : source === '入弯段'
          ? '用同一处路面标记对齐两圈，比较开始减速时的位置和直到弯心的速度变化。下一组只练习重复既有的入弯参照。'
          : source === '弯心附近'
            ? '在视频中标出弯心参照物，对比两圈最低速出现的位置。下一组保持入弯方式一致，观察弯中是否反复修正走线。'
            : '对照弯心到出口的车身位置，留意是否出现额外的方向修正。下一组用同一个出口参照，检查整段用时是否也改善。';
  const tradeoff = goal !== 'steady' && fast.extended > slow.extended + tolerance;
  const advice = tradeoff
    ? '短区间较快的 L' +
      fast.lapNumber +
      ' 从入口算起反而更慢。保留入口参照，复盘整段，避免只追求出口速度。'
    : cue;
  const target =
    goal === 'steady' ? values.spread * 0.8 : goal === 'exit' ? values.median : values.low;
  const check = test.length >= 2 ? evaluate(test, goal) : null;
  const met =
    check && eligible
      ? check.value <= target + 1e-9 && check.guard <= values.guard + tolerance
      : null;
  return {
    turn,
    values,
    score,
    repeats,
    outlier,
    eligible,
    fast,
    slow,
    phaseDiff,
    speedDiff,
    phase,
    model,
    example,
    supported,
    signal,
    concern,
    advice,
    tradeoff,
    target,
    check,
    met,
    train,
    test,
  };
}
export type Focus = ReturnType<typeof assess>;

export function planSession(s: SessionAnalytics, options: Options) {
  const { goal, excluded, holdout } = options;
  const laps = s.laps
    .filter((l) => l.isValidFlyingLap && l.sessionTag === 'current')
    .sort((a, b) => a.startTime - b.startTime)
    .map((l) => l.lapNumber);
  const selected = laps.filter((l) => !excluded.includes(l));
  const split = Math.max(0, selected.length - holdout);
  const baseline = selected.slice(0, split),
    validation = selected.slice(split);
  const warnings = limitations(s);
  const tolerance = trainingTolerance(s, warnings.length > 0);
  const cards: Focus[] = [];
  if (baseline.length >= 3) {
    for (const t of s.review.turns) {
      const train = t.runs.filter((r) => baseline.includes(r.lapNumber));
      const test = t.runs.filter((r) => validation.includes(r.lapNumber));
      cards.push(assess(t, train, test, goal, tolerance, warnings.length > 0));
    }
  }
  cards.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score);
  const focus = cards.find((c) => c.eligible);
  return { laps, baseline, validation, warnings, tolerance, cards, focus };
}
export type Plan = ReturnType<typeof planSession>;

const range = (nums: number[]) => nums.map((n) => 'L' + n).join('、');
export const metricName = (goal: Goal) =>
  goal === 'steady'
    ? '整弯用时四分位距'
    : goal === 'exit'
      ? '出弯区间用时第 75 百分位'
      : '整弯用时中位数';
export function trainingSteps(card: Focus, o: Options, tolerance: number) {
  const n = o.budget / 3;
  const guardLabel =
    o.goal === 'steady' ? '整弯' : '入口至 ' + card.turn.followEnd.toFixed(1) + ' m 的';
  const verify =
    o.goal === 'pace' && card.turn.end === card.turn.followEnd
      ? ' 秒。'
      : ' 秒，同时' +
        guardLabel +
        '用时中位数不高于 ' +
        (card.values.guard + tolerance).toFixed(3) +
        ' 秒。';
  const sample =
    card.supported && card.example
      ? '停车后回看 L' +
        card.slow.lapNumber +
        ' 和速度特征相近的 ' +
        range(card.example.neighbours) +
        '，核对差距是否出现在同一处。'
      : '先确认慢圈是否受到前车、让车或路线变化影响。';
  return [
    {
      title: '建立基线',
      laps: '1–' + n,
      body:
        '用熟悉的节奏连续完成 ' +
        n +
        ' 个无干扰圈，记录 ' +
        card.turn.id +
        ' 的区间用时。' +
        sample,
    },
    { title: '单项练习', laps: n + 1 + '–' + 2 * n, body: card.advice },
    {
      title: '独立复测',
      laps: 2 * n + 1 + '–' + o.budget,
      body:
        '用最后 ' +
        n +
        ' 个有效圈复测。' +
        metricName(o.goal) +
        '争取不高于 ' +
        card.target.toFixed(3) +
        verify,
    },
  ];
}
export function note(s: SessionAnalytics, plan: Plan, card: Focus, o: Options) {
  return [
    'ApexKart · 个人训练单',
    s.sourceName + ' · ' + goals[o.goal] + ' · ' + o.budget + ' 个有效圈',
    (card.turn.name.startsWith(card.turn.id + ' ')
      ? card.turn.name
      : card.turn.id + ' · ' + card.turn.name) +
      ' · ' +
      card.concern,
    ...(card.signal ? [card.signal] : []),
    '基线圈 ' +
      range(plan.baseline) +
      '，' +
      metricName(o.goal) +
      ' ' +
      card.values.value.toFixed(3) +
      ' 秒',
    '计时区间 ' +
      (o.goal === 'exit' ? card.turn.after : card.turn.start).toFixed(1) +
      '–' +
      (o.goal === 'exit' ? card.turn.followEnd : card.turn.end).toFixed(1) +
      ' m',
    '复盘素材 L' + card.fast.lapNumber + ' 与 L' + card.slow.lapNumber,
    ...(plan.warnings.length ? ['数据提示 · ' + plan.warnings.join('，')] : []),
    ...trainingSteps(card, o, plan.tolerance).map(
      (v) => '第 ' + v.laps + ' 圈 · ' + v.title + '\n' + v.body,
    ),
    ...(card.check
      ? [
          '留出圈 ' +
            range(plan.validation) +
            '，' +
            metricName(o.goal) +
            ' ' +
            card.check.value.toFixed(3) +
            ' 秒，' +
            (card.met ? '达标' : '未达标') +
            '。' +
            feedback(card, o.goal, plan.tolerance),
        ]
      : []),
    '只在停车后查看。以上目标来自个人历史表现，车况和交通差异可能影响结果。',
  ].join('\n\n');
}

export function feedback(card: Focus, goal: Goal, tolerance: number) {
  if (!card.check || !card.eligible) return '';
  if (card.check.guard > card.values.guard + tolerance)
    return goal === 'steady'
      ? '整弯用时变慢，下一组同时观察节奏和波动。'
      : '连同出口后路段计算时表现变慢，请先核对入口和出口衔接。';
  if (card.met) return '维持同一参照，再用一组干净圈确认能否重复。';
  if (Math.abs(card.check.value - card.values.value) < tolerance)
    return '变化小于筛选门槛，建议补充更多复测圈。';
  if (card.check.value < card.values.value)
    return '已经接近目标。下一组保留同一练习，暂不增加新变量。';
  return '暂未改善。回看复测圈是否有前车干扰，并核对本次练习是否一致。';
}
