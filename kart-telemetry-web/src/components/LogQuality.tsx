import { AlertTriangle, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ProcessedSample, SessionAnalytics } from '../telemetry/types';

export function LogQualityPanel({ session }: { session: SessionAnalytics }) {
  const q = session.quality;
  // Only show a compact warning badge when actual data quality issues exist
  if (!q.warnings.length) return null;

  const local = session.laps.filter((l) => l.sessionTag === 'current');
  const valid = local.filter((l) => l.isValidFlyingLap);
  const pb = valid.find((l) => l.lapNumber === session.bestLapNumber)!;
  const metrics = [
    ['时间间隔异常', q.jitterPct.toFixed(1) + '%'],
    ['重复点', q.duplicateTimes],
    ['缺口', q.gapCount],
    ['最大间隔', q.maxIntervalSec.toFixed(3) + ' s'],
    ['推算速度点', q.derivedSpeedPoints],
    [
      '速度与位移不符',
      q.speedMismatchPct === null ? '无可比数据' : q.speedMismatchPct.toFixed(2) + '%',
    ],
    [
      '有效圈长最大偏差',
      Math.max(...valid.map((l) => Math.abs(l.distanceM - pb.distanceM))).toFixed(1) + ' m',
    ],
  ];
  return (
    <details
      className="log-health"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.currentTarget.open = false;
      }}
    >
      <summary className="quality-warn-pill">
        <AlertTriangle size={14} className="text-amber-400" />
        <span>{q.warnings.length} 项数据提醒</span>
        <ChevronDown size={13} />
      </summary>
      <div className="quality-content" tabIndex={-1}>
        <div className="space-y-1.5">
          {q.warnings.map((w) => (
            <p key={w} className="text-xs text-amber-300">
              · {w}
            </p>
          ))}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 sm:grid-cols-4">
          {metrics.map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs text-slate-400">{name}</dt>
              <dd className="font-mono text-sm">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
  );
}

type Point = { x: number; y: number };

// No lap statistics are manufactured to render a route that still needs a gate.
export function GateRecovery({
  samples,
  onGate,
}: {
  samples: ProcessedSample[];
  onGate: (gate: { p1: Point; p2: Point }) => void;
}) {
  const [first, setFirst] = useState<Point | null>(null);
  const bounds = samples.reduce(
    (b, p) => ({
      x: Math.min(b.x, p.x),
      y: Math.min(b.y, p.y),
      right: Math.max(b.right, p.x),
      top: Math.max(b.top, p.y),
    }),
    { x: Infinity, y: Infinity, right: -Infinity, top: -Infinity },
  );
  const width = bounds.right - bounds.x + 30;
  const height = bounds.top - bounds.y + 30;
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
      <p className="text-sm text-sky-300">
        {first ? '在赛道另一侧选择第二个端点' : '点击轨迹两侧的两个端点，画出起终点线'}
      </p>
      <svg
        className="h-80 w-full cursor-crosshair"
        aria-label="重新设置起终点线"
        viewBox={[bounds.x - 15, -bounds.top - 15, width, height].join(' ')}
        onClick={(event) => {
          const svg = event.currentTarget;
          const matrix = svg.getScreenCTM();
          if (!matrix) return;
          const pt = svg.createSVGPoint();
          pt.x = event.clientX;
          pt.y = event.clientY;
          const pos = pt.matrixTransform(matrix.inverse());
          const next = { x: pos.x, y: -pos.y };
          if (first) {
            onGate({ p1: first, p2: next });
            setFirst(null);
          } else setFirst(next);
        }}
      >
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          points={samples.map((p) => p.x + ',' + -p.y).join(' ')}
        />
        {first && (
          <circle
            cx={first.x}
            cy={-first.y}
            r={Math.max(height, width) / 80}
            fill="currentColor"
            className="text-amber-400"
          />
        )}
      </svg>
    </div>
  );
}
