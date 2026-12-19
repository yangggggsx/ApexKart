import React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Compass,
  Flame,
  Gauge,
  Timer,
  TrendingDown,
} from 'lucide-react';
import { CoachingInsight, CornerSegment } from '../telemetry/types';

interface CoachingPanelProps {
  corners: CornerSegment[];
  insights: CoachingInsight[];
  focusedCornerId: string | null;
  onSelectCorner: (cornerId: string | null) => void;
}

const severityStyle: Record<CoachingInsight['severity'], string> = {
  high: 'border-red-500/40 bg-red-950/25',
  medium: 'border-amber-500/40 bg-amber-950/20',
  low: 'border-sky-500/35 bg-sky-950/20',
  positive: 'border-emerald-500/40 bg-emerald-950/20',
};

const severityBadge: Record<CoachingInsight['severity'], { label: string; cls: string }> = {
  high: { label: '重点丢秒', cls: 'bg-red-500/20 text-red-300' },
  medium: { label: '待优化', cls: 'bg-amber-500/20 text-amber-300' },
  low: { label: '细节提升', cls: 'bg-sky-500/20 text-sky-300' },
  positive: { label: '复核结果', cls: 'bg-emerald-500/20 text-emerald-300' },
};

const categoryIcon: Record<CoachingInsight['category'], React.ReactNode> = {
  braking: <AlertTriangle className="h-4 w-4 text-red-400" />,
  coasting: <Timer className="h-4 w-4 text-purple-400" />,
  line: <Compass className="h-4 w-4 text-amber-400" />,
  apex_speed: <Gauge className="h-4 w-4 text-sky-400" />,
  exit: <ArrowUpRight className="h-4 w-4 text-emerald-400" />,
  scrub: <TrendingDown className="h-4 w-4 text-orange-400" />,
  consistency: <CheckCircle2 className="h-4 w-4 text-cyan-400" />,
  physics_limit: <Flame className="h-4 w-4 text-emerald-400" />,
};

const paceRatingBadge: Record<CornerSegment['paceRating'], { label: string; cls: string }> = {
  at_limit: { label: '接近模型', cls: 'bg-emerald-500/20 text-emerald-300' },
  good: { label: '差距较小', cls: 'bg-sky-500/20 text-sky-300' },
  moderate_loss: { label: '有差距', cls: 'bg-amber-500/20 text-amber-300' },
  slow_corner: { label: '重点复核', cls: 'bg-red-500/20 text-red-300' },
};

export const CoachingPanel: React.FC<CoachingPanelProps> = ({
  corners,
  insights,
  focusedCornerId,
  onSelectCorner,
}) => {
  const sortedCorners = [...corners].sort(
    (a, b) => b.physicsPotentialSec - a.physicsPotentialSec
  );

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left: Automated Diagnostic Cards */}
      <div className="space-y-2.5 lg:col-span-6">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">
            四冲程卡丁车提速诊断建议（点击卡片聚焦对应弯道）
          </h3>
          {focusedCornerId && (
            <button
              onClick={() => onSelectCorner(null)}
              className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-700"
            >
              恢复全赛道视图
            </button>
          )}
        </div>

        {insights.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 text-sm text-slate-400">
            暂无达到提示阈值的差异。可切换对比圈或查看速度曲线。
          </div>
        ) : (
          <div className="space-y-2.5">
            {insights.map((ins) => {
              const badge = severityBadge[ins.severity];
              const isFocused = focusedCornerId === ins.cornerId;
              return (
                <div
                  key={ins.id}
                  onClick={() =>
                    ins.cornerId !== 'ALL' &&
                    onSelectCorner(isFocused ? null : ins.cornerId)
                  }
                  className={`cursor-pointer rounded-lg border p-3 transition ${severityStyle[ins.severity]} ${
                    isFocused ? 'ring-2 ring-amber-400' : 'hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {categoryIcon[ins.category]}
                      <span className="text-sm font-semibold text-slate-100">
                        {ins.title}
                      </span>
                    </div>
                    <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{ins.detail}</p>
                  <div className="mt-2 rounded bg-slate-950/60 px-2.5 py-1.5 text-xs text-amber-200/90">
                    <span className="font-semibold text-amber-400">驾驶建议：</span>
                    {ins.actionTip}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Corner-by-Corner Physics Potential & Pace Ranking Table */}
      <div className="lg:col-span-6">
        <h3 className="mb-2.5 text-sm font-semibold text-slate-100">
          各弯段模拟差（估算，仅展示正差）
        </h3>
        <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-900/60">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                <tr>
                  <th className="px-2.5 py-2">弯道</th>
                  <th className="px-2.5 py-2">状态评级</th>
                  <th className="px-2.5 py-2">模拟差</th>
                  <th className="px-2.5 py-2">横向 G / 模型</th>
                  <th className="px-2.5 py-2">Vmin (分析/模拟)</th>
                  <th className="px-2.5 py-2">对比 Δt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {sortedCorners.map((c) => {
                  const isFocused = focusedCornerId === c.id;
                  const rBadge = paceRatingBadge[c.paceRating];
                  return (
                    <tr
                      key={c.id}
                      onClick={() => onSelectCorner(isFocused ? null : c.id)}
                      className={`cursor-pointer transition ${
                        isFocused ? 'bg-amber-500/15' : 'hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="px-2.5 py-2 font-medium text-slate-200">{c.name}</td>
                      <td className="px-2.5 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${rBadge.cls}`}>
                          {rBadge.label}
                        </span>
                      </td>
                      <td
                        className={`px-2.5 py-2 font-mono font-semibold ${
                          c.physicsPotentialSec >= 0.16
                            ? 'text-red-400'
                            : c.physicsPotentialSec >= 0.07
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                        }`}
                      >
                        +{c.physicsPotentialSec.toFixed(2)}s
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="flex items-center gap-1.5">
                          <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-800">
                            <div
                              className={`h-full ${
                                c.gripUtilizationPct >= 90
                                  ? 'bg-emerald-400'
                                  : c.gripUtilizationPct >= 78
                                  ? 'bg-amber-400'
                                  : 'bg-red-400'
                              }`}
                              style={{ width: `${Math.min(100, c.gripUtilizationPct)}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] text-slate-300">
                            {c.gripUtilizationPct}%
                          </span>
                        </div>
                      </td>
                      <td className="px-2.5 py-2 font-mono text-slate-300">
                        {c.targetMinSpeedKmh.toFixed(1)}
                        <span className="ml-1 text-[10px] text-emerald-400">
                          /{c.idealMinSpeedKmh.toFixed(1)}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 font-mono text-slate-300">
                        {c.deltaSeconds > 0 ? '+' : ''}{c.deltaSeconds.toFixed(2)}s
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
