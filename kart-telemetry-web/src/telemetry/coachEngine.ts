import { CoachingInsight, CornerSegment, LapData, SIM_LAP_NUMBER } from './types';

type Comparison = {
  laps: LapData[];
  referenceLapNumber: number;
  targetLapNumber: number;
  theoreticalBestLapTime: number;
  physicsLimitLapTime: number;
};

export function comparisonGaps(session: Comparison) {
  const locals = session.laps.filter((l) => l.sessionTag === 'current' && l.isValidFlyingLap);
  const pb = Math.min(...locals.map((l) => l.lapTime));
  if (session.targetLapNumber === SIM_LAP_NUMBER) {
    return {
      pbGap: Math.max(0, pb - session.theoreticalBestLapTime),
      modelGap: 0,
    };
  }
  const target = locals.find((l) => l.lapNumber === session.targetLapNumber);
  if (!target) throw new Error('缺少有效的本场目标圈。');
  return {
    pbGap: Math.max(0, pb - session.theoreticalBestLapTime),
    modelGap: target.lapTime - session.physicsLimitLapTime,
  };
}

export function generateCoachingInsights(
  params: Comparison & { corners: CornerSegment[] },
): CoachingInsight[] {
  const { pbGap, modelGap } = comparisonGaps(params);
  const insights: CoachingInsight[] = [];
  if (modelGap > 0.15) {
    insights.push({
      id: 'session-physics-limit',
      cornerId: 'ALL',
      cornerName: '本场模型',
      severity: 'low',
      category: 'physics_limit',
      timeImpactSec: modelGap,
      title: '目标圈比模拟圈慢 ' + modelGap.toFixed(2) + 's',
      detail: '模拟使用本场最快有效圈的轨迹与估算车辆参数。各弯模拟差不能直接相加。',
      actionTip: '优先复核在其他有效圈中重复出现的时间差。模拟差不代表可兑现的提升。',
    });
  }
  if (pbGap > 0.12) {
    insights.push({
      id: 'session-theo-best',
      cornerId: 'ALL',
      cornerName: '本场分段',
      severity: 'low',
      category: 'consistency',
      timeImpactSec: pbGap,
      title: '本场分段拼接比本场 PB 快 ' + pbGap.toFixed(2) + 's',
      detail: '仅使用本场有效圈。相邻分段可能来自不同圈，交界处的速度和走线可能不连续。',
      actionTip: '查看相邻区段能否在同一圈连续完成。',
    });
  }
  if (params.referenceLapNumber === params.targetLapNumber) return insights;
  const signed = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(1);
  for (const c of [...params.corners].sort((a, b) => b.deltaSeconds - a.deltaSeconds)) {
    if (c.deltaSeconds < 0.08) continue;
    const entry = c.targetEntrySpeedKmh - c.refEntrySpeedKmh;
    const exit = c.targetExitSpeedKmh - c.refExitSpeedKmh;
    const min = c.targetMinSpeedKmh - c.refMinSpeedKmh;
    const tip =
      entry < -1
        ? '到达区段入口时已有速度差。先回看上一个出口和沿途加速，再比较弯中表现。'
        : exit < -1
          ? '检查出口后速度差是否继续扩大，结合视频核对走线和交通情况。'
          : '对照速度和累计时间差找出损失起点，再结合视频核实原因。';
    insights.push({
      id: c.id + '-delta',
      cornerId: c.id,
      cornerName: c.name,
      severity: c.deltaSeconds >= 0.2 ? 'high' : 'medium',
      category: entry < -1 ? 'line' : 'exit',
      timeImpactSec: c.deltaSeconds,
      title: c.name + ' 区段比基准慢 ' + c.deltaSeconds.toFixed(2) + 's',
      detail:
        '相对基准速度差（km/h） · 入口 ' +
        signed(entry) +
        ' · 弯中最低 ' +
        signed(min) +
        ' · 出口 ' +
        signed(exit),
      actionTip: tip,
    });
  }
  return insights;
}
