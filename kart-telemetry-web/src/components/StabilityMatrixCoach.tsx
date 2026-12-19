import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Compass,
  Play,
  Sparkles,
} from 'lucide-react';
import type { SessionAnalytics } from '../telemetry/types';
import {
  buildSessionStabilityReport,
  type CornerStabilityDiagnosis,
  type InstabilityCategory,
} from '../telemetry/stabilityDiagnostics';
import { usePlotSize } from './usePlotSize';

type Props = {
  session: SessionAnalytics;
  selectedCornerId: string;
  onSelectCorner: (cornerId: string) => void;
  onOpenLineLab: (cornerId: string) => void;
  onCompareInDesk: (refLap: number, targetLap: number, cornerId: string) => void;
  onCompareInVideo: (refLap: number, targetLap: number, startS: number, endS: number, name: string) => void;
};

function causeBadgeClass(cat: InstabilityCategory): string {
  switch (cat) {
    case 'braking':
      return 'stab-tag stab-tag-brake';
    case 'apex':
      return 'stab-tag stab-tag-apex';
    case 'line':
      return 'stab-tag stab-tag-line';
    case 'exit':
      return 'stab-tag stab-tag-exit';
    default:
      return 'stab-tag stab-tag-ok';
  }
}

function stabilityDotColor(sigmaSec: number): string {
  if (sigmaSec > 0.12) return '#fb7185';
  if (sigmaSec > 0.06) return '#fbbf24';
  return '#34d399';
}

function MultiLapSpeedOverlay({
  diag,
  highlightLap,
  onSelectLap,
}: {
  diag: CornerStabilityDiagnosis;
  highlightLap: number | null;
  onSelectLap: (lap: number | null) => void;
}) {
  const plotWrapRef = useRef<HTMLDivElement | null>(null);
  const { w: measuredW, h: measuredH } = usePlotSize(plotWrapRef);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const { gridS, aiSpeedCurve, laps, corner, bestLapNumber, worstLapNumber } = diag;
  const n = gridS.length;

  const { minV, maxV } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const l of laps) {
      for (const v of l.speedCurve) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    for (const v of aiSpeedCurve) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { minV: 20, maxV: 85 };
    return { minV: Math.max(0, Math.floor((lo - 3) / 5) * 5), maxV: Math.ceil((hi + 3) / 5) * 5 };
  }, [laps, aiSpeedCurve]);

  const W = Math.max(360, Math.round(measuredW || 720));
  const H = Math.max(120, Math.round(measuredH || 190));
  const padL = 38;
  const padR = 14;
  const padT = 12;
  const padB = 22;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = Math.max(40, H - padT - padB);
  const sSpan = Math.max(1, gridS[n - 1] - gridS[0]);
  const vSpan = Math.max(5, maxV - minV);

  const mapX = (s: number) => padL + ((s - gridS[0]) / sSpan) * plotW;
  const mapY = (v: number) => padT + (1 - (v - minV) / vSpan) * plotH;

  const buildPath = (speeds: number[]) =>
    speeds
      .map((v, i) => `${i === 0 ? 'M' : 'L'}${mapX(gridS[i]).toFixed(1)},${mapY(v).toFixed(1)}`)
      .join(' ');

  const bestLap = laps.find((l) => l.lapNumber === bestLapNumber) ?? laps[0];
  const worstLap = laps.find((l) => l.lapNumber === worstLapNumber) ?? laps[laps.length - 1];
  const activeLap = highlightLap ? laps.find((l) => l.lapNumber === highlightLap) ?? null : null;

  const yTicks = [minV, minV + vSpan * 0.5, maxV];
  const hoverS = hoverIdx !== null ? gridS[hoverIdx] : null;
  const hoverFastV = hoverIdx !== null ? bestLap?.speedCurve[hoverIdx] : null;
  const hoverSlowV = hoverIdx !== null ? worstLap?.speedCurve[hoverIdx] : null;
  const hoverAiV = hoverIdx !== null ? aiSpeedCurve[hoverIdx] : null;
  const hoverPickV = hoverIdx !== null && activeLap ? activeLap.speedCurve[hoverIdx] : null;

  return (
    <div className="stab-chart-panel">
      <div className="stab-chart-head">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-neutral-100 truncate">
            {corner.name} · 多圈速度曲线叠图
          </span>
          <span className="text-[11px] text-neutral-500 shrink-0">{laps.length} 圈</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] shrink-0">
          <span className="text-emerald-400">━ 最快 L{bestLapNumber}</span>
          <span className="text-rose-400">━ 最慢 L{worstLapNumber}</span>
          {activeLap &&
            activeLap.lapNumber !== bestLapNumber &&
            activeLap.lapNumber !== worstLapNumber && (
              <button
                type="button"
                onClick={() => onSelectLap(null)}
                className="text-amber-300 underline"
                title="取消高亮单圈"
              >
                ━ L{activeLap.lapNumber} ×
              </button>
            )}
          <span className="text-sky-400">┄ AI 极限</span>
        </div>
      </div>

      <div ref={plotWrapRef} className="stab-chart-canvas">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-full block select-none"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * W;
            const frac = Math.max(0, Math.min(1, (x - padL) / plotW));
            setHoverIdx(Math.round(frac * (n - 1)));
          }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal grid */}
          {yTicks.map((v) => {
            const y = mapY(v);
            return (
              <g key={v}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#1c1c20" strokeWidth="1" />
                <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="10" fill="#71717a">
                  {v.toFixed(0)}
                </text>
              </g>
            );
          })}

          {/* Entry / Apex / Exit vertical guides */}
          {[
            { s: corner.entryS, label: '入弯', color: '#52525b' },
            { s: corner.apexS, label: '弯心', color: '#f59e0b' },
            { s: corner.exitS, label: '出弯', color: '#52525b' },
          ].map((mk) => {
            const x = mapX(mk.s);
            return (
              <g key={mk.label}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={H - padB}
                  stroke={mk.color}
                  strokeDasharray="3 3"
                  strokeOpacity="0.65"
                  strokeWidth="1"
                />
                <text x={x} y={H - 6} textAnchor="middle" fontSize="10" fill="#a1a1aa">
                  {mk.label}
                </text>
              </g>
            );
          })}

          {/* Intermediate laps (background bundle showing spread) */}
          {laps
            .filter(
              (l) =>
                l.lapNumber !== bestLapNumber &&
                l.lapNumber !== worstLapNumber &&
                l.lapNumber !== highlightLap,
            )
            .map((l) => (
              <path
                key={l.lapNumber}
                d={buildPath(l.speedCurve)}
                fill="none"
                stroke="#71717a"
                strokeOpacity="0.32"
                strokeWidth="1.2"
              />
            ))}

          {/* Unified ODE AI limit curve */}
          <path
            d={buildPath(aiSpeedCurve)}
            fill="none"
            stroke="#38bdf8"
            strokeDasharray="4 3"
            strokeWidth="1.5"
            strokeOpacity="0.85"
          />

          {/* Slowest lap in this corner */}
          {worstLap && worstLap.lapNumber !== bestLapNumber && (
            <path
              d={buildPath(worstLap.speedCurve)}
              fill="none"
              stroke="#fb7185"
              strokeWidth="2"
            />
          )}

          {/* Fastest lap in this corner */}
          {bestLap && (
            <path
              d={buildPath(bestLap.speedCurve)}
              fill="none"
              stroke="#34d399"
              strokeWidth="2.3"
            />
          )}

          {/* User-clicked highlighted lap */}
          {activeLap &&
            activeLap.lapNumber !== bestLapNumber &&
            activeLap.lapNumber !== worstLapNumber && (
              <path
                d={buildPath(activeLap.speedCurve)}
                fill="none"
                stroke="#fbbf24"
                strokeWidth="2.2"
              />
            )}

          {/* Hover crosshair */}
          {hoverIdx !== null && hoverS !== null && (
            <g>
              <line
                x1={mapX(hoverS)}
                y1={padT}
                x2={mapX(hoverS)}
                y2={H - padB}
                stroke="#e4e4e7"
                strokeOpacity="0.45"
                strokeWidth="1"
              />
              {hoverFastV !== null && (
                <circle cx={mapX(hoverS)} cy={mapY(hoverFastV)} r="3.5" fill="#34d399" />
              )}
              {hoverSlowV !== null && worstLap.lapNumber !== bestLapNumber && (
                <circle cx={mapX(hoverS)} cy={mapY(hoverSlowV)} r="3.5" fill="#fb7185" />
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Fixed-height hover readout bar (never shifts layout) */}
      <div className="stab-chart-readout">
        {hoverIdx !== null && hoverS !== null && hoverFastV !== null && hoverSlowV !== null ? (
          <>
            <span>位置 {hoverS.toFixed(0)}m</span>
            <span className="text-emerald-400">
              最快 L{bestLapNumber}: {hoverFastV.toFixed(1)} km/h
            </span>
            {worstLap.lapNumber !== bestLapNumber && (
              <span className="text-rose-400">
                最慢 L{worstLapNumber}: {hoverSlowV.toFixed(1)} km/h（差{' '}
                {(hoverSlowV - hoverFastV).toFixed(1)}）
              </span>
            )}
            {hoverPickV !== null && activeLap && (
              <span className="text-amber-300">
                L{activeLap.lapNumber}: {hoverPickV.toFixed(1)} km/h
              </span>
            )}
            {hoverAiV !== null && (
              <span className="text-sky-400">AI 极限: {hoverAiV.toFixed(1)} km/h</span>
            )}
          </>
        ) : (
          <span className="text-neutral-500">
            划过曲线查看各圈速度差 · 点击上方弯道胶囊或矩阵单元格切换分析目标
          </span>
        )}
      </div>
    </div>
  );
}

export function StabilityMatrixCoach({
  session,
  selectedCornerId,
  onSelectCorner,
  onOpenLineLab,
  onCompareInDesk,
  onCompareInVideo,
}: Props) {
  const report = useMemo(() => buildSessionStabilityReport(session), [session]);
  const [highlightLap, setHighlightLap] = useState<number | null>(null);

  const activeDiag =
    report.corners.find((c) => c.corner.id === selectedCornerId) ??
    report.rankedByVolatility[0] ??
    report.corners[0] ??
    null;

  if (!activeDiag) {
    return (
      <section className="race-panel text-center">
        <p>当前有效飞驰圈不足，暂无法生成多圈稳定性矩阵与 AI 根因诊断。</p>
      </section>
    );
  }

  const maxCellLoss = Math.max(
    0.05,
    ...report.corners.flatMap((c) => c.laps.map((l) => l.lossToBestSec)),
  );

  return (
    <div className="stab-cockpit">
      {/* Left Main Area: Direct Corner Picker + AI Summary + Compact Matrix + Flex-Filling Speed Overlay */}
      <div className="stab-main">
        <div className="stab-banner">
          <div className="stab-corner-pills" role="tablist" aria-label="选择要分析的弯道">
            {report.corners.map((row) => {
              const isSel = row.corner.id === activeDiag.corner.id;
              return (
                <button
                  key={row.corner.id}
                  type="button"
                  role="tab"
                  aria-selected={isSel}
                  aria-pressed={isSel}
                  className={'stab-corner-pill' + (isSel ? ' is-active' : '')}
                  onClick={() => {
                    onSelectCorner(row.corner.id);
                    setHighlightLap(null);
                  }}
                  title={`${row.corner.name} · 波动 ±${row.sigmaSec.toFixed(3)}s · ${row.primaryCause.tag}`}
                >
                  <i style={{ background: stabilityDotColor(row.sigmaSec) }} />
                  <span>{row.corner.id}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3 min-w-0">
            <div className="hidden xl:flex items-center gap-1.5 min-w-0">
              <BrainCircuit size={14} className="text-amber-400 shrink-0" />
              <p className="text-[11.5px] text-neutral-300 truncate" title={report.headline}>
                {report.headline}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0 text-xs">
              <span className="text-neutral-400">
                稳定度 <b className="coach-num text-neutral-100">{report.overallStabilityScore}</b>
              </span>
              <span className="text-neutral-400">
                可追 <b className="coach-num text-emerald-400">-{report.totalMeanLossSec.toFixed(2)}s</b>
              </span>
            </div>
          </div>
        </div>

        {/* Compact Multi-Lap Heatmap Matrix */}
        <div className="stab-matrix-panel">
          <div className="stab-matrix-scroll">
            <table className="stab-table">
              <thead>
                <tr>
                  <th>弯道</th>
                  <th>最佳</th>
                  <th>均损</th>
                  <th>波动 σ</th>
                  <th>AI 主因</th>
                  {report.validLapNumbers.map((ln) => (
                    <th key={ln} className="text-center">
                      L{ln}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.corners.map((row) => {
                  const isSel = row.corner.id === activeDiag.corner.id;
                  const byLap = new Map(row.laps.map((l) => [l.lapNumber, l]));
                  return (
                    <tr
                      key={row.corner.id}
                      className={isSel ? 'is-selected' : ''}
                      onClick={() => {
                        onSelectCorner(row.corner.id);
                        setHighlightLap(null);
                      }}
                    >
                      <td className="font-semibold text-neutral-100 whitespace-nowrap">
                        {row.corner.id}
                      </td>
                      <td className="coach-num whitespace-nowrap text-neutral-200">
                        {row.bestDurationSec.toFixed(2)}
                        <span className="text-sky-400 ml-1">L{row.bestLapNumber}</span>
                      </td>
                      <td className="coach-num text-amber-300 whitespace-nowrap">
                        +{row.meanLossSec.toFixed(2)}
                      </td>
                      <td
                        className={
                          'coach-num whitespace-nowrap ' +
                          (row.sigmaSec > 0.12
                            ? 'text-rose-400'
                            : row.sigmaSec > 0.06
                              ? 'text-amber-300'
                              : 'text-emerald-400')
                        }
                      >
                        ±{row.sigmaSec.toFixed(2)}
                      </td>
                      <td className="whitespace-nowrap">
                        <span className={causeBadgeClass(row.primaryCause.category)}>
                          {row.primaryCause.tag}
                        </span>
                      </td>
                      {report.validLapNumbers.map((ln) => {
                        const cell = byLap.get(ln);
                        if (!cell) return <td key={ln} className="text-center text-neutral-600">—</td>;
                        const isBest = cell.lossToBestSec < 0.0005;
                        const isHigh = isSel && highlightLap === ln;
                        const ratio = Math.sqrt(Math.min(1, cell.lossToBestSec / maxCellLoss));
                        const bg = isBest
                          ? 'rgba(52, 211, 153, 0.16)'
                          : cell.lossToBestSec > 0.25
                            ? `rgba(251, 113, 133, ${0.12 + 0.34 * ratio})`
                            : `rgba(245, 158, 11, ${0.05 + 0.26 * ratio})`;
                        return (
                          <td
                            key={ln}
                            style={{ backgroundColor: bg }}
                            className={
                              'coach-num stab-cell ' +
                              (isBest ? 'text-emerald-300 ' : 'text-neutral-200 ') +
                              (isHigh ? 'is-cell-active' : '')
                            }
                            title={`${row.corner.name} · L${ln} 用时 ${cell.durationSec.toFixed(3)}s · 弯心 ${cell.apexMinSpeedKmh.toFixed(1)} km/h`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectCorner(row.corner.id);
                              setHighlightLap(ln);
                            }}
                          >
                            {isBest ? '最佳' : `+${cell.lossToBestSec.toFixed(2)}`}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Cross-Lap Multi-Curve Speed Overlay (auto-fills remaining single-screen height) */}
        <MultiLapSpeedOverlay
          diag={activeDiag}
          highlightLap={highlightLap}
          onSelectLap={setHighlightLap}
        />
      </div>

      {/* Right Rail: Compact Single-Screen AI Root-Cause Diagnostic Breakdown */}
      <aside className="stab-rail">
        <div className="stab-rail-head">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-neutral-100 truncate">
                {activeDiag.corner.name}
              </h3>
              <span className={causeBadgeClass(activeDiag.primaryCause.category)}>
                {activeDiag.grade}
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              最快 L{activeDiag.bestLapNumber} ({activeDiag.bestDurationSec.toFixed(2)}s) vs 最慢 L
              {activeDiag.worstLapNumber} ({activeDiag.worstDurationSec.toFixed(2)}s)
            </p>
          </div>
          <div className="text-right shrink-0">
            <div className="coach-num text-base font-bold text-neutral-100 leading-none">
              {activeDiag.stabilityScore}
            </div>
            <div className="text-[10px] text-neutral-500 mt-0.5">稳定分</div>
          </div>
        </div>

        {/* Fast vs Slow Group Physical Metrics */}
        <div className="stab-kpi-grid">
          <div className="stab-kpi">
            <small>波动 σ / 极差</small>
            <strong className="coach-num text-amber-300">
              ±{activeDiag.sigmaSec.toFixed(3)}s / {activeDiag.rangeSec.toFixed(2)}s
            </strong>
          </div>
          <div className="stab-kpi">
            <small>弯心速（快 / 慢）</small>
            <strong className="coach-num text-neutral-100">
              {activeDiag.fastVsSlow.fastAvgApexKmh.toFixed(1)} /{' '}
              {activeDiag.fastVsSlow.slowAvgApexKmh.toFixed(1)}
            </strong>
          </div>
          <div className="stab-kpi">
            <small>出弯速（快 / 慢）</small>
            <strong className="coach-num text-neutral-100">
              {activeDiag.fastVsSlow.fastAvgExitKmh.toFixed(1)} /{' '}
              {activeDiag.fastVsSlow.slowAvgExitKmh.toFixed(1)}
            </strong>
          </div>
          <div className="stab-kpi">
            <small>刹车 / 走线离散</small>
            <strong className="coach-num text-sky-300">
              {activeDiag.fastVsSlow.brakePointStdM !== null
                ? `±${activeDiag.fastVsSlow.brakePointStdM.toFixed(1)}m`
                : '全油'}{' '}
              · ±{activeDiag.fastVsSlow.apexOffsetStdM.toFixed(2)}m
            </strong>
          </div>
        </div>

        {/* Ranked AI Root-Cause Cards (compact single-screen layout) */}
        <div className="stab-causes-scroll">
          <div className="coach-block-title mb-1.5">
            <Sparkles size={12} className="text-amber-400" />
            AI 横向多曲线根因拆解
          </div>
          <div className="space-y-1.5">
            {activeDiag.causes.slice(0, 3).map((cause, idx) => (
              <div key={`${cause.category}-${idx}`} className="coach-action-item stab-cause-card">
                <div className="coach-action-head">
                  <span className="flex items-center gap-1.5">
                    {cause.category === 'consistent' ? (
                      <CheckCircle2 size={11} className="text-emerald-400" />
                    ) : (
                      <AlertTriangle size={11} className="text-amber-400" />
                    )}
                    0{idx + 1} · {cause.tag}
                  </span>
                  {cause.correlation > 0.05 && (
                    <span className="coach-num text-[10px] text-sky-400">
                      r={cause.correlation.toFixed(2)}
                    </span>
                  )}
                </div>
                <h4>{cause.title}</h4>
                <p>{cause.evidence}</p>
                <p className="text-emerald-300/90 mt-0.5">{cause.actionTip}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="stab-rail-actions">
          <button
            type="button"
            className="stab-btn-primary"
            onClick={() => onOpenLineLab(activeDiag.corner.id)}
          >
            <Compass size={13} />
            去走线实验室看 {activeDiag.corner.id}
          </button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onCompareInDesk(
                  activeDiag.bestLapNumber,
                  activeDiag.worstLapNumber,
                  activeDiag.corner.id,
                )
              }
            >
              <Activity size={13} />
              工作台比快/慢圈
            </button>
            <button
              type="button"
              onClick={() =>
                onCompareInVideo(
                  activeDiag.bestLapNumber,
                  activeDiag.worstLapNumber,
                  activeDiag.windowStartS,
                  activeDiag.windowEndS,
                  `${activeDiag.corner.id} 最快 vs 最慢`,
                )
              }
            >
              <Play size={13} />
              视频比快/慢圈
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
