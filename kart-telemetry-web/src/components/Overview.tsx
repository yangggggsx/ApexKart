import { memo } from 'react';
import { comparisonGaps } from '../telemetry/coachEngine';
import type { SessionAnalytics } from '../telemetry/types';

export const Overview = memo(function Overview({ s }: { s: SessionAnalytics }) {
  const ref = s.laps.find((l) => l.lapNumber === s.referenceLapNumber)!;
  const target = s.laps.find((l) => l.lapNumber === s.targetLapNumber)!;
  const gap = +(target.lapTime - ref.lapTime).toFixed(3);
  const gaps = comparisonGaps(s);
  return (
    <section className="overview" aria-label="圈速概览">
      <div className="timing sky">
        <h2>基准圈 ({ref.lapNumber ? 'L' + ref.lapNumber : '外部PB'})</h2>
        <strong>
          {ref.lapTime.toFixed(3)}
          <small> s</small>
        </strong>
        <span>极速 {ref.maxSpeedKmh.toFixed(1)} km/h</span>
      </div>
      <div className="timing amber">
        <h2>分析圈 (L{target.lapNumber})</h2>
        <strong>
          {target.lapTime.toFixed(3)}
          <small> s</small>
        </strong>
        <span>均速 {target.avgSpeedKmh.toFixed(1)} km/h</span>
      </div>
      <div className="timing difference">
        <h2>圈速差</h2>
        <strong className={gap > 0 ? 'rose' : gap < 0 ? 'mint' : 'neutral'}>
          {gap > 0 ? '+' : ''}
          {gap.toFixed(3)}
          <small> s</small>
        </strong>
      </div>
      <div className="estimates">
        <span>拼接最优</span>
        <b>{s.theoreticalBestLapTime.toFixed(3)} s</b>
        <small>本场 PB 与拼接差 {gaps.pbGap.toFixed(2)}s</small>
        <span>模拟圈速</span>
        <b>{s.physicsLimitLapTime.toFixed(3)} s</b>
        <small>分析圈与模拟差 {gaps.modelGap.toFixed(2)}s</small>
      </div>
    </section>
  );
});
