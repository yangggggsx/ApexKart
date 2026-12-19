import { memo } from 'react';
import { Flame, ArrowRight, Sparkles } from 'lucide-react';
import { comparisonGaps } from '../telemetry/coachEngine';
import { SIM_LAP_NUMBER, type SessionAnalytics } from '../telemetry/types';

type Props = {
  s: SessionAnalytics;
  compact?: boolean;
  onFocusCorner?: (cornerId: string) => void;
  onOpenCoach?: (cornerId?: string) => void;
};

const lapLabel = (n: number) => (n === SIM_LAP_NUMBER ? '模拟圈' : n ? 'L' + n : '外部PB');

export const Overview = memo(function Overview({
  s,
  compact = false,
  onFocusCorner,
  onOpenCoach,
}: Props) {
  const pool = [...s.laps, s.simulatedLap];
  const ref = pool.find((l) => l.lapNumber === s.referenceLapNumber) ?? s.laps[0];
  const target = pool.find((l) => l.lapNumber === s.targetLapNumber) ?? s.laps[0];
  const pb = s.laps.find((l) => l.lapNumber === s.bestLapNumber) ?? ref;
  const gap = +(target.lapTime - ref.lapTime).toFixed(3);
  const gaps = comparisonGaps(s);
  const targetToModel = Math.max(0, gaps.modelGap);

  const topCorners = [...s.corners]
    .filter((c) => c.physicsPotentialSec > 0.03 || c.deltaSeconds > 0.03)
    .sort(
      (a, b) =>
        Math.max(b.physicsPotentialSec, b.deltaSeconds) -
        Math.max(a.physicsPotentialSec, a.deltaSeconds),
    )
    .slice(0, 3);

  const span = Math.max(0.2, target.lapTime - s.physicsLimitLapTime, pb.lapTime - s.physicsLimitLapTime);
  const pct = (time: number) =>
    Math.max(4, Math.min(100, ((time - s.physicsLimitLapTime) / span) * 100));

  return (
    <section
      className={compact ? 'overview-v2 is-sidebar' : 'overview-v2'}
      aria-label="圈速与提速目标概览"
    >
      <div className="overview-hero">
        <div className="hero-badge">
          <Sparkles size={13} />
          <span>模拟圈速</span>
        </div>
        <div className="hero-main">
          <div className="hero-time">
            <strong>
              {s.physicsLimitLapTime.toFixed(3)}
              <small> s</small>
            </strong>
          </div>
          <div className="hero-potential">
            <span className="hero-potential-label">提升空间</span>
            <b className={targetToModel > 0.05 ? 'text-amber-300' : 'text-emerald-300'}>
              {targetToModel > 0.005 ? `-${targetToModel.toFixed(2)} s` : '已近极限'}
            </b>
          </div>
        </div>
        <div className="hero-ladder" aria-label="圈速进阶阶梯">
          <div className="ladder-track">
            <div className="ladder-fill" style={{ width: `${pct(target.lapTime)}%` }} />
            <span
              className="ladder-pin pin-theo"
              style={{ left: `${pct(s.theoreticalBestLapTime)}%` }}
              title={`拼接最优 ${s.theoreticalBestLapTime.toFixed(3)}s`}
            />
            <span
              className="ladder-pin pin-pb"
              style={{ left: `${pct(pb.lapTime)}%` }}
              title={`本场 PB ${pb.lapTime.toFixed(3)}s`}
            />
          </div>
          <div className="ladder-labels">
            <span className="text-emerald-400">极限 {s.physicsLimitLapTime.toFixed(3)}s</span>
            <span className="text-sky-300">拼接最优 {s.theoreticalBestLapTime.toFixed(3)}s</span>
          </div>
        </div>
      </div>

      <div className="overview-side">
        <div className="overview-laps">
          <div className="lap-pill sky">
            <h2>基准圈 ({lapLabel(ref.lapNumber)})</h2>
            <strong>
              {ref.lapTime.toFixed(3)}
              <small> s</small>
            </strong>
          </div>
          <div className="lap-pill amber">
            <h2>分析圈 ({lapLabel(target.lapNumber)})</h2>
            <strong>
              {target.lapTime.toFixed(3)}
              <small> s</small>
            </strong>
          </div>
          <div className="lap-pill diff">
            <h2>Delta</h2>
            <strong className={gap > 0 ? 'rose' : gap < 0 ? 'mint' : 'neutral'}>
              {gap > 0 ? '+' : ''}
              {gap.toFixed(3)}
              <small> s</small>
            </strong>
          </div>
        </div>

        {topCorners.length > 0 && (
          <div className="overview-targets">
            <span className="targets-label">
              <Flame size={14} className="text-amber-400" />
              重点提速弯
            </span>
            <div className="targets-list">
              {topCorners.map((c) => {
                const gain = c.physicsPotentialSec > 0.03 ? c.physicsPotentialSec : c.deltaSeconds;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className="target-chip"
                    onClick={() => (onOpenCoach ? onOpenCoach(c.id) : onFocusCorner?.(c.id))}
                    title={`点击查看 ${c.name} 提速方案`}
                  >
                    <b>{c.id}</b>
                    <span>-{gain.toFixed(2)}s</span>
                    <ArrowRight size={12} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
});
