import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Flame, Layers, Pause, Play, RotateCcw, Sparkles, Target } from 'lucide-react';
import {
  buildCornerLineAnalysis,
  diagnoseLineComparison,
  type CornerLineAnalysis,
  type CornerPhaseDiagnostics,
  type LineSample,
  type ProjectedLapLine,
} from '../telemetry/cornerLineModel';
import type { CornerSegment, SessionAnalytics } from '../telemetry/types';
import { usePlotSize } from './usePlotSize';

type CompareMode = 'multi' | 'ai';

type Props = {
  session: SessionAnalytics;
  corner: CornerSegment;
  onExportNote?: () => void;
};

type DisplayPoint = {
  x: number;
  y: number;
  s: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  insideM: number;
  t: number;
};

function interpolateByTime(series: DisplayPoint[], t: number): DisplayPoint {
  if (t <= 0) return series[0];
  const last = series[series.length - 1];
  if (t >= last.t) return last;
  let lo = 0;
  let hi = series.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = series[lo];
  const b = series[hi];
  const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    s: a.s + (b.s - a.s) * u,
    speedKmh: a.speedKmh + (b.speedKmh - a.speedKmh) * u,
    throttle: a.throttle + (b.throttle - a.throttle) * u,
    brake: a.brake + (b.brake - a.brake) * u,
    insideM: a.insideM + (b.insideM - a.insideM) * u,
    t,
  };
}

function paceColor(pace01: number, alpha = 0.42): string {
  const hue = Math.round(156 - Math.max(0, Math.min(1, pace01)) * 150);
  return `hsla(${hue}, 82%, 58%, ${alpha})`;
}

function buildVisualGeometry(
  analysis: CornerLineAnalysis,
  refLine: ProjectedLapLine,
  targetLine: ProjectedLapLine,
  lateralMag: number,
) {
  const { spine } = analysis;
  const projectPt = (i: number, offM: number) => {
    const sp = spine[i];
    const visualOff = sp.corridorCenterOff + (offM - sp.corridorCenterOff) * lateralMag;
    return {
      x: sp.x + sp.nx * visualOff,
      y: sp.y + sp.ny * visualOff,
    };
  };

  const leftEdge = spine.map((sp, i) => projectPt(i, sp.leftEdgeOff));
  const rightEdge = spine.map((sp, i) => projectPt(i, sp.rightEdgeOff));
  const innerEdge = spine.map((sp, i) => projectPt(i, sp.innerEdgeOff));
  const centerLine = spine.map((sp) => ({
    x: sp.x + sp.nx * sp.corridorCenterOff,
    y: sp.y + sp.ny * sp.corridorCenterOff,
  }));

  const mapLine = (pts: LineSample[]): DisplayPoint[] =>
    pts.map((p, i) => {
      const xy = projectPt(i, p.offsetM);
      return {
        x: xy.x,
        y: xy.y,
        s: p.s,
        speedKmh: p.speedKmh,
        throttle: p.throttle,
        brake: p.brake,
        insideM: p.insideM,
        t: p.t,
      };
    });

  const refPts = mapLine(refLine.points);
  const targetPts = mapLine(targetLine.points);
  const allLapPts = analysis.realLaps.map((lap) => ({
    lapNumber: lap.lapNumber,
    pace01: lap.pace01,
    points: mapLine(lap.points),
  }));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const arr of [leftEdge, rightEdge, refPts, targetPts]) {
    for (const p of arr) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }

  return {
    leftEdge,
    rightEdge,
    innerEdge,
    centerLine,
    refPts,
    targetPts,
    allLapPts,
    duration: Math.max(refLine.durationSec, targetLine.durationSec, 0.5),
    bounds: { minX, maxX, minY, maxY },
  };
}

function drawKart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  fill: string,
  label: string,
  scaleUi: number,
  labelSide: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.shadowColor = fill;
  ctx.shadowBlur = 11 * scaleUi;

  const L = 19 * scaleUi;
  const W = 11.5 * scaleUi;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(-L * 0.5, -W * 0.5, L, W, 3 * scaleUi);
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.fillStyle = '#09090b';
  ctx.beginPath();
  ctx.roundRect(-L * 0.16, -W * 0.3, L * 0.42, W * 0.6, 2 * scaleUi);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(L * 0.38, 0, 1.7 * scaleUi, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.font = `600 ${Math.round(11 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  const ly = y + labelSide * 18 * scaleUi;
  ctx.fillStyle = 'rgba(11, 11, 12, 0.85)';
  const tw = ctx.measureText(label).width + 10 * scaleUi;
  ctx.fillRect(x - tw * 0.5, ly - 10 * scaleUi, tw, 15 * scaleUi);
  ctx.fillStyle = fill;
  ctx.fillText(label, x, ly + 1.5 * scaleUi);
  ctx.restore();
}

function renderCornerFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  analysis: CornerLineAnalysis,
  vis: ReturnType<typeof buildVisualGeometry>,
  diag: CornerPhaseDiagnostics,
  refLabel: string,
  targetLabel: string,
  showAllLaps: boolean,
  lateralMag: number,
  timeSec: number,
) {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  ctx.fillStyle = '#0b0b0c';
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  const step = 44 * scaleUi;
  for (let gx = 0; gx < w; gx += step) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
    ctx.stroke();
  }
  for (let gy = 0; gy < h; gy += step) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  const padX = 48 * scaleUi;
  const topSpace = 36 * scaleUi;
  const bottomSpace = 56 * scaleUi;
  const drawW = Math.max(100, w - padX * 2);
  const drawH = Math.max(100, h - topSpace - bottomSpace);
  const spanX = Math.max(10, vis.bounds.maxX - vis.bounds.minX);
  const spanY = Math.max(10, vis.bounds.maxY - vis.bounds.minY);
  const scale = Math.min(drawW / spanX, drawH / spanY);
  const cx = (vis.bounds.minX + vis.bounds.maxX) * 0.5;
  const cy = (vis.bounds.minY + vis.bounds.maxY) * 0.5;
  const centerScreenY = topSpace + drawH * 0.5;

  const toScreen = (wx: number, wy: number) => ({
    sx: w * 0.5 + (wx - cx) * scale,
    sy: centerScreenY - (wy - cy) * scale,
  });

  // 1. Reconstructed asphalt polygon around real multi-lap envelope
  ctx.beginPath();
  vis.leftEdge.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  for (let i = vis.rightEdge.length - 1; i >= 0; i--) {
    const pt = toScreen(vis.rightEdge[i].x, vis.rightEdge[i].y);
    ctx.lineTo(pt.sx, pt.sy);
  }
  ctx.closePath();
  ctx.fillStyle = '#15181e';
  ctx.fill();

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1.5 * scaleUi;
  for (const edge of [vis.leftEdge, vis.rightEdge]) {
    ctx.beginPath();
    edge.forEach((p, i) => {
      const pt = toScreen(p.x, p.y);
      if (i === 0) ctx.moveTo(pt.sx, pt.sy);
      else ctx.lineTo(pt.sx, pt.sy);
    });
    ctx.stroke();
  }

  // Painted red-and-white inside apex kerb
  const kerbStart = Math.max(1, analysis.entryIdx);
  const kerbEnd = Math.min(vis.innerEdge.length - 1, analysis.exitIdx);
  for (let i = kerbStart; i < kerbEnd; i++) {
    const a = toScreen(vis.innerEdge[i].x, vis.innerEdge[i].y);
    const b = toScreen(vis.innerEdge[i + 1].x, vis.innerEdge[i + 1].y);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(239, 68, 68, 0.85)' : 'rgba(248, 250, 252, 0.82)';
    ctx.lineWidth = 4 * scaleUi;
    ctx.stroke();
  }

  // 2. All real session laps heat overlay (emerald fastest -> rose slowest)
  if (showAllLaps && vis.allLapPts.length > 1) {
    for (let k = vis.allLapPts.length - 1; k >= 0; k--) {
      const lap = vis.allLapPts[k];
      ctx.beginPath();
      lap.points.forEach((p, i) => {
        const pt = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = paceColor(lap.pace01, 0.36);
      ctx.lineWidth = 1.4 * scaleUi;
      ctx.stroke();
    }
  }

  // 3. Geometric deviation ribbon between the two selected real laps
  ctx.beginPath();
  vis.refPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  for (let i = vis.targetPts.length - 1; i >= 0; i--) {
    const pt = toScreen(vis.targetPts[i].x, vis.targetPts[i].y);
    ctx.lineTo(pt.sx, pt.sy);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
  ctx.fill();

  // 4. Benchmark Real Lap (emerald)
  ctx.beginPath();
  vis.refPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 2.8 * scaleUi;
  ctx.stroke();

  // 5. Target Real Lap (amber)
  ctx.beginPath();
  vis.targetPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.6 * scaleUi;
  ctx.stroke();

  // Entry direction chevron
  if (vis.refPts.length > 3) {
    const p0 = toScreen(vis.centerLine[0].x, vis.centerLine[0].y);
    const p1 = toScreen(vis.centerLine[2].x, vis.centerLine[2].y);
    const ang = Math.atan2(p1.sy - p0.sy, p1.sx - p0.sx);
    ctx.save();
    ctx.translate(p0.sx, p0.sy);
    ctx.rotate(ang);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.moveTo(6.5 * scaleUi, 0);
    ctx.lineTo(-4 * scaleUi, -4 * scaleUi);
    ctx.lineTo(-4 * scaleUi, 4 * scaleUi);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 6. Entry / Apex / Exit phase callout pins
  const callouts = [
    { idx: analysis.entryIdx, name: '入弯', delta: diag.entry.deltaInsideM },
    { idx: analysis.apexIdx, name: '弯心', delta: diag.apex.deltaInsideM },
    { idx: analysis.exitIdx, name: '出弯', delta: diag.exit.deltaInsideM },
  ];
  for (const c of callouts) {
    const rp = toScreen(vis.refPts[c.idx].x, vis.refPts[c.idx].y);
    const tp = toScreen(vis.targetPts[c.idx].x, vis.targetPts[c.idx].y);
    const absM = Math.abs(c.delta);
    ctx.beginPath();
    ctx.moveTo(rp.sx, rp.sy);
    ctx.lineTo(tp.sx, tp.sy);
    ctx.strokeStyle = absM >= 0.25 ? '#38bdf8' : 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 2 * scaleUi;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(rp.sx, rp.sy, 3.6 * scaleUi, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();

    const sp = analysis.spine[c.idx];
    const outX = -sp.nx * analysis.insideSign;
    const outY = sp.ny * analysis.insideSign;
    const midX = (rp.sx + tp.sx) * 0.5 + outX * 26 * scaleUi;
    const midY = (rp.sy + tp.sy) * 0.5 + outY * 26 * scaleUi;
    const tag =
      absM >= 0.22
        ? `${c.name} ${c.delta > 0 ? '偏内' : '偏外'} ${absM.toFixed(1)}m`
        : `${c.name} 重合`;
    ctx.font = `600 ${Math.round(11 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
    const tw = ctx.measureText(tag).width + 12 * scaleUi;
    const bx = Math.max(8, Math.min(w - tw - 8, midX - tw * 0.5));
    const by = Math.max(topSpace, Math.min(h - bottomSpace - 18, midY - 10 * scaleUi));
    ctx.fillStyle = 'rgba(11, 11, 12, 0.88)';
    ctx.strokeStyle = absM >= 0.35 ? 'rgba(56, 189, 248, 0.55)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, tw, 18 * scaleUi, 3 * scaleUi);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = absM >= 0.35 ? '#7dd3fc' : '#a1a1aa';
    ctx.textAlign = 'left';
    ctx.fillText(tag, bx + 6 * scaleUi, by + 12.5 * scaleUi);
  }

  // 7. Dual animated karts
  const rNow = interpolateByTime(vis.refPts, timeSec);
  const tNow = interpolateByTime(vis.targetPts, timeSec);
  const rNext = interpolateByTime(vis.refPts, Math.min(vis.duration, timeSec + 0.08));
  const tNext = interpolateByTime(vis.targetPts, Math.min(vis.duration, timeSec + 0.08));

  const rPos = toScreen(rNow.x, rNow.y);
  const rNPos = toScreen(rNext.x, rNext.y);
  const tPos = toScreen(tNow.x, tNow.y);
  const tNPos = toScreen(tNext.x, tNext.y);

  drawKart(
    ctx,
    rPos.sx,
    rPos.sy,
    Math.atan2(rNPos.sy - rPos.sy, rNPos.sx - rPos.sx),
    '#34d399',
    refLabel,
    scaleUi,
    -1,
  );
  drawKart(
    ctx,
    tPos.sx,
    tPos.sy,
    Math.atan2(tNPos.sy - tPos.sy, tNPos.sx - tPos.sx),
    '#f59e0b',
    targetLabel,
    scaleUi,
    1,
  );

  // 8. Top Overlay Meta
  ctx.font = `600 ${Math.round(11.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#a1a1aa';
  ctx.fillText(`实跑分散 ${analysis.realSpreadM.toFixed(1)} m · 共 ${analysis.realLaps.length} 圈真实轨迹`, 14 * scaleUi, 22 * scaleUi);

  ctx.textAlign = 'right';
  ctx.fillStyle = lateralMag > 1 ? '#fbbf24' : '#71717a';
  ctx.fillText(
    lateralMag > 1 ? `横向偏差 ${lateralMag}× 放大` : '1× 真实比例',
    w - 14 * scaleUi,
    22 * scaleUi,
  );

  // 9. Bottom Compact Telemetry Strip + 5m Scale Bar
  const hudY = h - 48 * scaleUi;
  ctx.fillStyle = '#0e0e10';
  ctx.fillRect(0, hudY, w, 48 * scaleUi);
  ctx.fillStyle = '#1d1d21';
  ctx.fillRect(0, hudY, w, 1);

  ctx.textAlign = 'left';
  ctx.font = `700 ${Math.round(17 * scaleUi)}px -apple-system, "SF Pro Display", sans-serif`;
  ctx.fillStyle = '#34d399';
  ctx.fillText(`${rNow.speedKmh.toFixed(1)}`, 14 * scaleUi, hudY + 22 * scaleUi);
  ctx.font = `600 ${Math.round(10.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.fillStyle = '#71717a';
  ctx.fillText(`${refLabel} km/h`, 14 * scaleUi, hudY + 38 * scaleUi);

  ctx.font = `700 ${Math.round(17 * scaleUi)}px -apple-system, "SF Pro Display", sans-serif`;
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(`${tNow.speedKmh.toFixed(1)}`, 132 * scaleUi, hudY + 22 * scaleUi);
  ctx.font = `600 ${Math.round(10.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.fillStyle = '#71717a';
  ctx.fillText(`${targetLabel} km/h`, 132 * scaleUi, hudY + 38 * scaleUi);

  const liveGapM = tNow.insideM - rNow.insideM;
  const distGap = rNow.s - tNow.s;
  ctx.textAlign = 'center';
  ctx.font = `600 ${Math.round(12.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.fillStyle = '#e4e4e7';
  ctx.fillText(
    Math.abs(liveGapM) >= 0.2
      ? `横向差 ${liveGapM > 0 ? '偏内' : '偏外'} ${Math.abs(liveGapM).toFixed(1)} m`
      : '当前位置走线贴合',
    w * 0.54,
    hudY + 20 * scaleUi,
  );
  ctx.font = `600 ${Math.round(11 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
  ctx.fillStyle = distGap > 0.4 ? '#fb7185' : distGap < -0.4 ? '#34d399' : '#a1a1aa';
  ctx.fillText(
    distGap > 0.4
      ? `落后 ${distGap.toFixed(1)} m`
      : distGap < -0.4
        ? `领先 ${Math.abs(distGap).toFixed(1)} m`
        : '并驾齐驱',
    w * 0.54,
    hudY + 37 * scaleUi,
  );

  // 5m scale bar
  const barMeters = 5;
  const barPx = Math.max(22 * scaleUi, Math.min(100 * scaleUi, barMeters * scale));
  const bx2 = w - 14 * scaleUi;
  const bx1 = bx2 - barPx;
  const by = hudY + 31 * scaleUi;
  ctx.strokeStyle = '#71717a';
  ctx.lineWidth = 1.8 * scaleUi;
  ctx.beginPath();
  ctx.moveTo(bx1, by - 4 * scaleUi);
  ctx.lineTo(bx1, by);
  ctx.lineTo(bx2, by);
  ctx.lineTo(bx2, by - 4 * scaleUi);
  ctx.stroke();
  ctx.textAlign = 'right';
  ctx.font = `600 ${Math.round(10.5 * scaleUi)}px -apple-system, "SF Pro Text", sans-serif`;
  ctx.fillStyle = '#71717a';
  ctx.fillText(`比例尺 ${barMeters} m`, bx2, hudY + 18 * scaleUi);
}

function buildActionPlan(
  corner: CornerSegment,
  diag: CornerPhaseDiagnostics,
  refLap: ProjectedLapLine,
  targetLap: ProjectedLapLine,
  isAiMode: boolean,
): { tag: string; title: string; detail: string }[] {
  const actions: { tag: string; title: string; detail: string }[] = [];
  const refName = isAiMode ? 'AI 赛车线' : `L${refLap.lapNumber}`;

  // 1. Line adjustment action
  if (diag.entry.deltaInsideM >= 0.35) {
    actions.push({
      tag: '入弯走线',
      title: `入弯先向外多借 ${diag.entry.deltaInsideM.toFixed(1)} m`,
      detail: `对比 ${refName}，本圈入弯偏早向内收，先把车身摆到外侧再切入可把弯弧拉圆。`,
    });
  } else if (diag.apex.deltaInsideM <= -0.35) {
    actions.push({
      tag: '弯心贴线',
      title: `弯心向内侧路肩多靠 ${Math.abs(diag.apex.deltaInsideM).toFixed(1)} m`,
      detail: `当前弯心偏外导致过弯半径缩窄（${diag.apex.targetRadiusM.toFixed(1)}m vs ${diag.apex.refRadiusM.toFixed(1)}m）。`,
    });
  } else if (diag.exit.deltaInsideM >= 0.35) {
    actions.push({
      tag: '出弯放宽',
      title: `出弯顺势向外多用 ${diag.exit.deltaInsideM.toFixed(1)} m 路面`,
      detail: `出弯过早收在内侧会憋住车速，顺势放宽到外侧能更早摆正车头全油。`,
    });
  } else if (corner.lineAsymmetryRatio >= 1.25) {
    actions.push({
      tag: '切弯时机',
      title: '略微晚切弯心（晚 Apex）',
      detail: '弯后段曲率比前半段更急，入弯稍等半拍再切入，把出弯通道打开。',
    });
  } else {
    actions.push({
      tag: '走线稳定',
      title: `走线与 ${refName} 基本一致（最大差 ${diag.maxSepM.toFixed(1)}m）`,
      detail: '路线方向已经很稳，本弯提速重点放在弯心带速与出弯开油节奏。',
    });
  }

  // 2. Speed / rhythm / coasting action
  const minGap = refLap.minSpeedKmh - targetLap.minSpeedKmh;
  const idealMinGap = corner.idealMinSpeedKmh - targetLap.minSpeedKmh;
  if (corner.targetCoastingSeconds >= 0.28) {
    actions.push({
      tag: '消除滑行',
      title: `减少弯中 ${corner.targetCoastingSeconds.toFixed(2)} s 空油滑行`,
      detail: '收油后滑行过久会白白掉速，松刹后尽早衔接到稳定油门过弯心。',
    });
  } else if (minGap >= 1.2) {
    actions.push({
      tag: '弯心带速',
      title: `弯心多带 +${minGap.toFixed(1)} km/h（目标 ${refLap.minSpeedKmh.toFixed(1)}）`,
      detail: isAiMode
        ? `更大转弯半径（${diag.apex.refRadiusM.toFixed(1)}m）配合当前抓地上限，弯心可多带速通过。`
        : `${refName} 在同一弯已验证能跑出 ${refLap.minSpeedKmh.toFixed(1)} km/h，减少入弯过度减速即可追回。`,
    });
  } else if (idealMinGap >= 2.0) {
    actions.push({
      tag: '抓地潜力',
      title: `弯心还可多带 +${idealMinGap.toFixed(1)} km/h`,
      detail: `当前横向抓地仅用到本场上限的 ${corner.gripUtilizationPct}%，车身稳定后可更大胆带速。`,
    });
  } else {
    actions.push({
      tag: '弯心节奏',
      title: `保持 ${targetLap.minSpeedKmh.toFixed(1)} km/h 顺滑过弯`,
      detail: '减少弯中二次修正方向，让轮胎抓地力更均匀地过渡到出弯加速。',
    });
  }

  // 3. Exit target action
  const exitGap = Math.max(
    refLap.exitSpeedKmh - targetLap.exitSpeedKmh,
    corner.idealExitSpeedKmh - targetLap.exitSpeedKmh,
  );
  const exitGoal = Math.max(refLap.exitSpeedKmh, corner.idealExitSpeedKmh);
  actions.push({
    tag: '出弯目标',
    title:
      exitGap >= 1.0
        ? `出弯速度拉到 ${exitGoal.toFixed(1)} km/h（+${exitGap.toFixed(1)}）`
        : `稳住出弯 ${targetLap.exitSpeedKmh.toFixed(1)} km/h 全油节奏`,
    detail:
      exitGap >= 1.0
        ? '优先保出弯而不是硬抢入弯，每多出 2 km/h 会一路赚到下段直道末端。'
        : '本弯出弯速度已经很扎实，下一节把这套节奏稳定复现到每一圈。',
  });

  return actions;
}

export function CoachLineSimulator({ session, corner, onExportNote }: Props) {
  const [mode, setMode] = useState<CompareMode>('multi');
  const [trackWidthM, setTrackWidthM] = useState<number>(7);
  const [lateralMag, setLateralMag] = useState<number>(1);
  const [showAllLaps, setShowAllLaps] = useState<boolean>(true);
  const [playing, setPlaying] = useState<boolean>(false);
  const [rate, setRate] = useState<number>(0.75);
  const [timeSec, setTimeSec] = useState<number>(0);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportPct, setExportPct] = useState<number>(0);
  const [exportError, setExportError] = useState<string>('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { w: wrapW, h: wrapH } = usePlotSize(wrapRef);

  const analysis = useMemo(
    () => buildCornerLineAnalysis(session, corner, trackWidthM),
    [session, corner, trackWidthM],
  );

  const [lapA, setLapA] = useState<number | null>(null);
  const [lapB, setLapB] = useState<number | null>(null);

  useEffect(() => {
    if (!analysis) return;
    setLapA(analysis.defaultFastLapNumber);
    setLapB(analysis.defaultTargetLapNumber);
    const baseDur = analysis.realLaps[0]?.durationSec ?? 2;
    setTimeSec(baseDur * 0.48);
    setPlaying(false);
  }, [
    analysis?.corner.id,
    session.sourceName,
    analysis?.defaultFastLapNumber,
    analysis?.defaultTargetLapNumber,
  ]);

  const refLine = useMemo(() => {
    if (!analysis) return null;
    if (mode === 'ai') return analysis.aiLine;
    return analysis.realLaps.find((l) => l.lapNumber === lapA) ?? analysis.realLaps[0] ?? null;
  }, [analysis, mode, lapA]);

  const targetLine = useMemo(() => {
    if (!analysis) return null;
    return (
      analysis.realLaps.find((l) => l.lapNumber === lapB) ??
      analysis.realLaps[analysis.realLaps.length - 1] ??
      analysis.realLaps[0] ??
      null
    );
  }, [analysis, lapB]);

  const vis = useMemo(() => {
    if (!analysis || !refLine || !targetLine) return null;
    return buildVisualGeometry(analysis, refLine, targetLine, lateralMag);
  }, [analysis, refLine, targetLine, lateralMag]);

  const diag = useMemo(() => {
    if (!analysis || !refLine || !targetLine) return null;
    return diagnoseLineComparison(analysis, refLine, targetLine, mode === 'ai');
  }, [analysis, refLine, targetLine, mode]);

  const actions = useMemo(() => {
    if (!diag || !refLine || !targetLine) return [];
    return buildActionPlan(corner, diag, refLine, targetLine, mode === 'ai');
  }, [corner, diag, refLine, targetLine, mode]);

  const refLabel =
    mode === 'ai'
      ? 'AI 赛车线'
      : refLine
        ? `L${refLine.lapNumber}${refLine.rank === 1 ? ' 最快' : ''}`
        : '标杆圈';
  const targetLabel = targetLine ? `L${targetLine.lapNumber}` : '对比圈';

  // Playback loop (guarded for headless test environment)
  useEffect(() => {
    if (!playing || !vis) return;
    if (!canvasRef.current?.getContext('2d')) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setTimeSec((prev) => {
        const next = prev + dt * rate;
        return next >= vis.duration + 0.4 ? 0 : next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, rate, vis]);

  // Responsive canvas drawing fitted to exact wrap dimensions
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis || !vis || !diag) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(320, wrapW || 720);
    const cssH = Math.max(260, wrapH || 440);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.save();
    ctx.scale(dpr, dpr);
    renderCornerFrame(
      ctx,
      cssW,
      cssH,
      analysis,
      vis,
      diag,
      refLabel,
      targetLabel,
      showAllLaps,
      lateralMag,
      Math.min(vis.duration, timeSec),
    );
    ctx.restore();
  }, [analysis, vis, diag, refLabel, targetLabel, showAllLaps, lateralMag, timeSec, wrapW, wrapH]);

  const handleExportVideo = async () => {
    if (!analysis || !vis || !diag || exporting) return;
    setExporting(true);
    setExportError('');
    setExportPct(0);
    try {
      const { Output, Mp4OutputFormat, BufferTarget, CanvasSource } = await import('mediabunny');
      const W = 1280;
      const H = 720;
      const fps = 30;
      const offscreen = document.createElement('canvas');
      offscreen.width = W;
      offscreen.height = H;
      const ctx = offscreen.getContext('2d');
      if (!ctx) throw new Error('无法创建离线画布');

      const output = new Output({
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new BufferTarget(),
      });
      const source = new CanvasSource(offscreen, { codec: 'avc', bitrate: 4_500_000 });
      output.addVideoTrack(source, { frameRate: fps });
      await output.start();

      const totalVideoSec = Math.max(1.5, vis.duration / rate);
      const totalFrames = Math.ceil(totalVideoSec * fps);
      for (let f = 0; f <= totalFrames; f++) {
        const simT = Math.min(vis.duration, (f / fps) * rate);
        renderCornerFrame(
          ctx,
          W,
          H,
          analysis,
          vis,
          diag,
          refLabel,
          targetLabel,
          showAllLaps,
          lateralMag,
          simT,
        );
        await source.add(f / fps, 1 / fps);
        if (f % 6 === 0) setExportPct(Math.round((f / totalFrames) * 100));
      }

      source.close();
      await output.finalize();
      const buffer = output.target.buffer;
      if (!buffer) throw new Error('生成视频缓冲为空');

      const blob = new Blob([buffer], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ApexKart-${corner.id}-multi-lap.mp4`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      setExportPct(100);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : '浏览器暂不支持 MP4 编码导出');
    } finally {
      setExporting(false);
    }
  };

  if (!analysis || !vis || !diag || !refLine || !targetLine) {
    return (
      <section className="race-panel text-center">
        <p>该弯道有效采样点不足，暂无法生成走线对比。</p>
      </section>
    );
  }

  const lapDeltaSec = targetLine.durationSec - refLine.durationSec;

  return (
    <>
      {/* Center Column: Real Multi-Lap Corner Comparison Canvas */}
      <section className="coach-sim-panel" aria-label="AI 走线对比演示">
        <div className="coach-sim-toolbar">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-white">
              <Sparkles size={14} className="text-amber-400" />
              AI 走线对比演示 · {corner.name}
            </h3>
            <div className="segmented-tabs">
              <button aria-pressed={mode === 'multi'} onClick={() => setMode('multi')}>
                多圈实跑
              </button>
              <button aria-pressed={mode === 'ai'} onClick={() => setMode('ai')}>
                AI 赛车线
              </button>
            </div>
            {mode === 'multi' && (
              <label className="coach-inline-ctl">
                <span className="text-emerald-400">绿线</span>
                <select
                  aria-label="选择标杆实跑圈"
                  value={refLine.lapNumber}
                  onChange={(e) => setLapA(+e.target.value)}
                >
                  {analysis.realLaps.map((l) => (
                    <option key={l.lapNumber} value={l.lapNumber}>
                      L{l.lapNumber} · {l.durationSec.toFixed(2)}s{l.rank === 1 ? ' 最快' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="coach-inline-ctl">
              <span className="text-amber-400">{mode === 'ai' ? '你的圈' : '黄线'}</span>
              <select
                aria-label="选择对比实跑圈"
                value={targetLine.lapNumber}
                onChange={(e) => setLapB(+e.target.value)}
              >
                {analysis.realLaps.map((l) => (
                  <option key={l.lapNumber} value={l.lapNumber}>
                    L{l.lapNumber} · {l.durationSec.toFixed(2)}s
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label className="coach-inline-ctl" title="叠加本场所有有效圈真实 GPS 轨迹（绿快→红慢）">
              <input
                type="checkbox"
                checked={showAllLaps}
                onChange={(e) => setShowAllLaps(e.target.checked)}
              />
              <Layers size={12} />
              <span>全部 {analysis.realLaps.length} 圈</span>
            </label>

            <div className="segmented-tabs" role="group" aria-label="横向走线差放大倍率">
              {[1, 2, 3].map((m) => (
                <button
                  key={m}
                  aria-pressed={lateralMag === m}
                  onClick={() => setLateralMag(m)}
                  title={m === 1 ? '1× 真实几何比例' : `横向偏差放大 ${m} 倍，便于看清细微走线差`}
                >
                  {m}×
                </button>
              ))}
            </div>

            <label className="coach-inline-ctl" title="按实际赛道宽度微调底图">
              <span>路宽</span>
              <select
                aria-label="赛道宽度"
                value={trackWidthM}
                onChange={(e) => setTrackWidthM(+e.target.value)}
              >
                {[6, 7, 8, 10].map((w) => (
                  <option key={w} value={w}>
                    {w}m
                  </option>
                ))}
              </select>
            </label>

            <button
              className="coach-export-btn"
              onClick={handleExportVideo}
              disabled={exporting}
              title="将本弯实跑走线对比导出为 MP4 视频"
            >
              <Download size={13} />
              {exporting ? `${exportPct}%` : '导出视频'}
            </button>
          </div>
        </div>

        {/* Flex-filling Canvas */}
        <div ref={wrapRef} className="sim-canvas-wrap">
          <canvas ref={canvasRef} className="w-full h-full block" />
        </div>

        {/* Bottom Playback & Lap Ranking Bar */}
        <div className="coach-bottom-bar">
          <div className="coach-sim-controls">
            <button
              className="coach-play-btn"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? '暂停走线动画' : '播放走线动画'}
            >
              {playing ? <Pause size={13} /> : <Play size={13} />}
              {playing ? '暂停' : '回放'}
            </button>
            <button
              className="coach-icon-ctl"
              onClick={() => {
                setTimeSec(0);
                setPlaying(true);
              }}
              title="从入弯重新播放"
            >
              <RotateCcw size={13} />
            </button>
            <input
              type="range"
              min={0}
              max={vis.duration}
              step={0.02}
              value={Math.min(vis.duration, timeSec)}
              onChange={(e) => {
                setPlaying(false);
                setTimeSec(+e.target.value);
              }}
              className="flex-1 accent-amber-400"
              aria-label="走线回放进度"
            />
            <span className="coach-num text-xs text-neutral-400">
              {timeSec.toFixed(2)}s / {vis.duration.toFixed(2)}s
            </span>
            <div className="segmented-tabs">
              {[0.5, 0.75, 1].map((r) => (
                <button key={r} aria-pressed={rate === r} onClick={() => setRate(r)}>
                  {r}×
                </button>
              ))}
            </div>
          </div>

          {analysis.realLaps.length > 1 && (
            <div className="coach-lap-strip" aria-label="本弯各圈实测排名">
              <span className="text-[11px] text-neutral-500 shrink-0">点选对比圈：</span>
              {analysis.realLaps.map((l) => {
                const isRef = mode === 'multi' && l.lapNumber === refLine.lapNumber;
                const isTgt = l.lapNumber === targetLine.lapNumber;
                return (
                  <button
                    key={l.lapNumber}
                    type="button"
                    className={
                      'coach-lap-chip' +
                      (isRef ? ' is-ref' : '') +
                      (isTgt ? ' is-target' : '')
                    }
                    onClick={() => setLapB(l.lapNumber)}
                    title={`点击将 L${l.lapNumber} 设为黄线对比圈（弯心最低速 ${l.minSpeedKmh.toFixed(1)} km/h）`}
                  >
                    <b>L{l.lapNumber}</b>
                    <span>{l.durationSec.toFixed(2)}s</span>
                  </button>
                );
              })}
            </div>
          )}
          {exportError && <p className="px-3 pb-1 text-xs text-rose-400">{exportError}</p>}
        </div>
      </section>

      {/* Right Column: Actionable AI Coaching & Real 3-Phase Diagnostics */}
      <aside className="coach-advice-rail" aria-label="AI 提速方案与三段走线诊断">
        {/* Hero Gain Card */}
        <div className="coach-advice-hero">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-400">
              <Target size={13} />
              本弯怎么提升
            </span>
            {onExportNote && (
              <button className="coach-mini-btn" onClick={onExportNote} title="导出本弯训练单">
                <Download size={12} />
                训练单
              </button>
            )}
          </div>
          <div className="coach-advice-gains">
            <div>
              <small>相对物理极限</small>
              <strong className="text-emerald-400">
                -{corner.physicsPotentialSec.toFixed(2)}s
              </strong>
            </div>
            <div>
              <small>
                L{targetLine.lapNumber} vs {mode === 'ai' ? 'AI 线' : `L${refLine.lapNumber}`}
              </small>
              <strong className={lapDeltaSec > 0.02 ? 'text-rose-400' : 'text-emerald-400'}>
                {lapDeltaSec >= 0 ? '+' : ''}
                {lapDeltaSec.toFixed(2)}s
              </strong>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-neutral-300">{diag.summaryAction}</p>
        </div>

        {/* Real 3-Phase Line & Speed Breakdown */}
        <div className="coach-advice-block">
          <div className="coach-block-title">
            三段实测对比（L{targetLine.lapNumber} vs {mode === 'ai' ? 'AI 赛车线' : `L${refLine.lapNumber}`}）
          </div>
          <div className="coach-phase-list">
            <div className="coach-phase-row">
              <div className="coach-phase-row-top">
                <span>入弯 Entry</span>
                <b className={Math.abs(diag.entry.deltaInsideM) >= 0.35 ? 'text-sky-300' : 'text-neutral-200'}>
                  {Math.abs(diag.entry.deltaInsideM) >= 0.22
                    ? `${diag.entry.deltaInsideM > 0 ? '偏内' : '偏外'} ${Math.abs(diag.entry.deltaInsideM).toFixed(1)}m`
                    : '重合'}
                </b>
                <em className={diag.entry.speedDiffKmh >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {diag.entry.speedDiffKmh >= 0 ? '+' : ''}
                  {diag.entry.speedDiffKmh.toFixed(1)} km/h
                </em>
              </div>
              <small>
                入弯速 {diag.entry.targetSpeedKmh.toFixed(1)} vs {diag.entry.refSpeedKmh.toFixed(1)} km/h
              </small>
            </div>

            <div className="coach-phase-row">
              <div className="coach-phase-row-top">
                <span>弯心 Apex</span>
                <b className={Math.abs(diag.apex.deltaInsideM) >= 0.35 ? 'text-sky-300' : 'text-neutral-200'}>
                  {Math.abs(diag.apex.deltaInsideM) >= 0.22
                    ? `${diag.apex.deltaInsideM > 0 ? '偏内' : '偏外'} ${Math.abs(diag.apex.deltaInsideM).toFixed(1)}m`
                    : '重合'}
                </b>
                <em className={diag.apex.speedDiffKmh >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {diag.apex.speedDiffKmh >= 0 ? '+' : ''}
                  {diag.apex.speedDiffKmh.toFixed(1)} km/h
                </em>
              </div>
              <small>
                弯弧半径 {diag.apex.targetRadiusM.toFixed(1)}m vs {diag.apex.refRadiusM.toFixed(1)}m · 最低速{' '}
                {diag.apex.targetSpeedKmh.toFixed(1)}
              </small>
            </div>

            <div className="coach-phase-row">
              <div className="coach-phase-row-top">
                <span>出弯 Exit</span>
                <b className={Math.abs(diag.exit.deltaInsideM) >= 0.35 ? 'text-sky-300' : 'text-neutral-200'}>
                  {Math.abs(diag.exit.deltaInsideM) >= 0.22
                    ? `${diag.exit.deltaInsideM > 0 ? '偏内' : '偏外'} ${Math.abs(diag.exit.deltaInsideM).toFixed(1)}m`
                    : '重合'}
                </b>
                <em className={diag.exit.speedDiffKmh >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {diag.exit.speedDiffKmh >= 0 ? '+' : ''}
                  {diag.exit.speedDiffKmh.toFixed(1)} km/h
                </em>
              </div>
              <small>
                出弯速 {diag.exit.targetSpeedKmh.toFixed(1)} vs {diag.exit.refSpeedKmh.toFixed(1)} km/h
              </small>
            </div>
          </div>
        </div>

        {/* Actionable AI Coaching Steps */}
        <div className="coach-advice-block coach-actions-scroll">
          <div className="coach-block-title">
            <Flame size={13} className="text-amber-400" />
            下节直接这样改
          </div>
          <div className="space-y-2">
            {actions.map((act, idx) => (
              <div key={act.tag} className="coach-action-item">
                <div className="coach-action-head">
                  <span>0{idx + 1} · {act.tag}</span>
                </div>
                <h4>{act.title}</h4>
                <p>{act.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </aside>
    </>
  );
}
