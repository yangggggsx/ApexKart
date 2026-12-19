import type { Entry } from './model';

export const seconds = (n: number) => n.toFixed(3) + ' s';
export function Delta({ n }: { n: number }) {
  const value = Math.abs(n) < 0.0005 ? 0 : n;
  return (
    <span className={value < 0 ? 'text-teal-300' : value > 0 ? 'text-rose-300' : 'text-slate-400'}>
      {value > 0 ? '+' : ''}
      {seconds(value)}
    </span>
  );
}
export function Trend({
  rows,
  turn,
  selected,
  select,
}: {
  rows: Entry[];
  turn?: string;
  selected: Entry;
  select: (e: Entry) => void;
}) {
  const points = rows.map((e) => {
    const t = e.turns.find((t) => t.id === turn);
    return { e, best: t?.best ?? e.pb, median: t?.median ?? e.median };
  });
  const min = Math.min(...points.map((p) => p.best)),
    max = Math.max(...points.map((p) => p.median));
  const pad = Math.max(0.02, (max - min) * 0.12),
    lo = min - pad,
    hi = max + pad;
  const x = (i: number) => (points.length === 1 ? 50 : 3 + (94 * i) / (points.length - 1));
  const y = (v: number) => (100 * (hi - v)) / (hi - lo);
  return (
    <div className="space-y-2">
      <div className="race-head">
        <h3>{turn ? turn + ' · 过弯用时' : '圈速趋势'}</h3>
        <div className="duel-row">
          <span className="text-amber-300">● {turn ? '最快过弯' : '单场最佳'}</span>
          <span className="text-sky-300">● 中位数</span>
        </div>
      </div>
      <div className="trend">
        {[0, 25, 50, 75, 100].map((p) => (
          <div key={p} style={{ top: p + '%' }} className="trend-grid">
            <span>{(hi - (p * (hi - lo)) / 100).toFixed(3)}</span>
          </div>
        ))}
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line
            x1={x(rows.indexOf(selected))}
            x2={x(rows.indexOf(selected))}
            y1="0"
            y2="100"
            strokeDasharray="5 4"
            vectorEffect="non-scaling-stroke"
            stroke="#94a3b8"
          />
          {(['median', 'best'] as const).map((k) => (
            <polyline
              key={k}
              points={points.map((p, i) => x(i) + ',' + y(p[k])).join(' ')}
              stroke={k === 'best' ? '#efb164' : '#7cb9ec'}
              fill="none"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {points.map(({ e, best, median }, i) => (
          <button
            key={e.id}
            style={{ left: x(i) + '%', width: Math.min(8, 94 / points.length) + '%' }}
            type="button"
            aria-label={
              '选择 ' +
              e.day +
              ' ' +
              e.fileName +
              ' 最快 ' +
              seconds(best) +
              ' 中位数 ' +
              seconds(median)
            }
            title={e.day + ' · ' + e.fileName + ' · ' + seconds(best) + ' / ' + seconds(median)}
            onClick={() => select(e)}
          >
            <i style={{ top: y(median) + '%', background: '#7cb9ec' }} />
            <i style={{ top: y(best) + '%', background: '#efb164' }} />
          </button>
        ))}
      </div>
      <div className="flex justify-between text-xs text-slate-400">
        <span>秒</span>
        <div className="flex flex-1 justify-between ml-10">
          <span>{rows[0].day}</span>
          {rows.length > 1 && <span>{rows.at(-1)!.day}</span>}
        </div>
      </div>
      <p>
        {rows.length === 1
          ? '再导入一场同赛道日志即可查看变化。'
          : '按训练场次等距排列，点选图中一场可切换 B。'}{' '}
        {selected.day} · 最快 {seconds(points[rows.indexOf(selected)].best)} · 中位数{' '}
        {seconds(points[rows.indexOf(selected)].median)}
      </p>
    </div>
  );
}
