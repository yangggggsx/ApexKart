import { metricName, goals, type Goal, type Focus } from '../telemetry/personalCoach';
import type { Entry } from './model';
import { Delta } from './Trend';
export function Memory({
  past,
  card,
  cards,
  goal,
  choose,
}: {
  past: Entry[];
  card: Focus;
  cards: Focus[];
  goal: Goal;
  choose: (id: string) => void;
}) {
  if (!past.length) return null;
  const id = card.turn.id;
  const count = (turn: string) =>
    past.filter((e) => e.turns.find((t) => t.id === turn)?.signals[goal].eligible).length;
  const recurring = cards
    .filter((c) => c.eligible && count(c.turn.id) > 0)
    .sort((a, b) => count(b.turn.id) - count(a.turn.id));
  const previous = past.at(-1)!;
  const before = previous.turns.find((t) => t.id === id);
  const delta = card.values.value - (before?.signals[goal].value ?? 0);
  const n = count(id);
  return (
    <section className="race-panel space-y-2">
      <div className="race-head">
        <h3>教练记忆 · {goals[goal]}</h3>
        <span className="text-xs text-slate-400">
          同一布局 · 此前 {past.length} 场 · 每场至少 3 个有效圈
        </span>
      </div>
      {recurring.length > 0 && (
        <div className="duel-row">
          本场再次出现
          {recurring.slice(0, 3).map((c) => (
            <button
              key={c.turn.id}
              onClick={() => choose(c.turn.id)}
              aria-pressed={id === c.turn.id}
            >
              {c.turn.id} · 以往 {count(c.turn.id)} 场
            </button>
          ))}
        </div>
      )}
      <div>
        {id} 过去有 {n} 场达到本目标的训练门槛。
        {before && (
          <>
            本场基线{metricName(goal)}较 {previous.day} <Delta n={delta} />。
          </>
        )}
      </div>
      <p>
        {n && card.eligible
          ? '同一弯再次出现差距，建议优先复测。用下方专项训练验证能否连续缩小差距。'
          : n
            ? '本场未达到重复差距门槛，先维持节奏，下次同条件再验证。'
            : card.eligible
              ? '先按本场计划练习，下次核对该弯能否重复改善。'
              : '继续收集可比较的圈。'}
        历史使用各场全部有效圈，仅作复盘参考。请先核对车况、天气与交通。
      </p>
    </section>
  );
}
