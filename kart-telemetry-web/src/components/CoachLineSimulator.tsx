import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  Download,
  Flame,
  Globe,
  Layers,
  Pause,
  PenTool,
  Play,
  RotateCcw,
  Sparkles,
  Target,
} from 'lucide-react';
import {
  buildCornerLineAnalysis,
  diagnoseLineComparison,
  type CornerLineAnalysis,
  type CornerPhaseDiagnostics,
  type LineSample,
  type ProjectedLapLine,
} from '../telemetry/cornerLineModel';
import {
  drawSatelliteLayer,
  loadCornerWalls,
  loadSatelliteOffset,
  saveCornerWalls,
  saveSatelliteOffset,
  subscribeTileUpdates,
  type CustomCornerWalls,
  type SatelliteOffset,
  type SatelliteProvider,
} from '../telemetry/satelliteTiles';
import {
  detectCornerWallsFromSatellite,
  type WallDetectionResult,
} from '../telemetry/satelliteWallDetector';
import type { CornerSegment, SessionAnalytics } from '../telemetry/types';
import { usePlotSize } from './usePlotSize';

type CompareMode = 'multi' | 'ai';
type WallEditStep = 'off' | 'inner' | 'outer';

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

type CanvasViewport = {
  w: number;
  h: number;
  cx: number;
  cy: number;
  scale: number;
  centerScreenY: number;
  topSpace: number;
  bottomSpace: number;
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

function paceColor(pace01: number, alpha = 0.45): string {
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
  const outerEdge = spine.map((sp, i) => projectPt(i, sp.outerEdgeOff));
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
    outerEdge,
    centerLine,
    refPts,
    targetPts,
    allLapPts,
    duration: Math.max(refLine.durationSec, targetLine.durationSec, 0.5),
    bounds: { minX, maxX, minY, maxY },
  };
}

function computeViewport(
  w: number,
  h: number,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): CanvasViewport {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  const padX = 48 * scaleUi;
  const topSpace = 36 * scaleUi;
  const bottomSpace = 56 * scaleUi;
  const drawW = Math.max(100, w - padX * 2);
  const drawH = Math.max(100, h - topSpace - bottomSpace);
  const spanX = Math.max(10, bounds.maxX - bounds.minX);
  const spanY = Math.max(10, bounds.maxY - bounds.minY);
  const scale = Math.min(drawW / spanX, drawH / spanY);
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const centerScreenY = topSpace + drawH * 0.5;
  return { w, h, cx, cy, scale, centerScreenY, topSpace, bottomSpace };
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
  session: SessionAnalytics,
  analysis: CornerLineAnalysis,
  vis: ReturnType<typeof buildVisualGeometry>,
  diag: CornerPhaseDiagnostics,
  refLabel: string,
  targetLabel: string,
  showAllLaps: boolean,
  lateralMag: number,
  satProvider: SatelliteProvider,
  satOffset: SatelliteOffset,
  wallSource: 'manual' | 'sat_auto' | 'estimated',
  draftWalls: CustomCornerWalls | null,
  wallStep: WallEditStep,
  timeSec: number,
  requireCors = false,
): CanvasViewport {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  const vp = computeViewport(w, h, vis.bounds);

  const toScreen = (wx: number, wy: number) => ({
    sx: vp.w * 0.5 + (wx - vp.cx) * vp.scale,
    sy: vp.centerScreenY - (wy - vp.cy) * vp.scale,
  });
  const screenToWorld = (sx: number, sy: number) => ({
    wx: vp.cx + (sx - vp.w * 0.5) / vp.scale,
    wy: vp.cy - (sy - vp.centerScreenY) / vp.scale,
  });

  ctx.fillStyle = '#0b0b0c';
  ctx.fillRect(0, 0, w, h);

  // 0. Real high-res satellite map underlay (only at 1x real geometric scale so GPS aligns 1:1!)
  const useSatellite = satProvider !== 'none' && lateralMag === 1;
  const satStatus = useSatellite
    ? drawSatelliteLayer({
        ctx,
        w,
        h,
        originLat: session.originLat,
        originLon: session.originLon,
        provider: satProvider,
        offset: satOffset,
        toScreen,
        screenToWorld,
        metersPerPx: 1 / Math.max(0.1, vp.scale),
        requireCors,
        dimAlpha: wallStep !== 'off' ? 0.14 : 0.34,
      })
    : { drawn: 0, loading: 0 };

  const satVisible = satStatus.drawn > 0;

  // Subtle architectural grid only when satellite isn't visible
  if (!satVisible) {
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
  }

  // 1. Track corridor polygon:
  //    - Without satellite: draw opaque asphalt polygon + white edges + red/white kerb
  //    - With satellite: keep the real satellite asphalt visible! Only draw traced real walls (if any)
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (!satVisible) {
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

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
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
  } else if ((wallSource === 'manual' || wallSource === 'sat_auto') && wallStep === 'off') {
    // Draw detected/traced real track walls cleanly on top of satellite photo
    ctx.save();
    ctx.setLineDash([6 * scaleUi, 5 * scaleUi]);
    ctx.lineWidth = 2 * scaleUi;
    for (const [edge, color] of [
      [vis.innerEdge, 'rgba(248, 113, 113, 0.88)'],
      [vis.outerEdge, 'rgba(226, 232, 240, 0.82)'],
    ] as const) {
      ctx.beginPath();
      edge.forEach((p, i) => {
        const pt = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. All real session laps heat overlay
  if (showAllLaps && vis.allLapPts.length > 1) {
    for (let k = vis.allLapPts.length - 1; k >= 0; k--) {
      const lap = vis.allLapPts[k];
      ctx.beginPath();
      lap.points.forEach((p, i) => {
        const pt = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = paceColor(lap.pace01, satVisible ? 0.5 : 0.36);
      ctx.lineWidth = 1.4 * scaleUi;
      ctx.stroke();
    }
  }

  // 3. Geometric deviation ribbon between Benchmark & Target
  if (wallStep === 'off') {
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
    ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
    ctx.fill();
  }

  // 4. Benchmark Line (emerald)
  ctx.beginPath();
  vis.refPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 3 * scaleUi;
  ctx.stroke();

  // 5. Target Line (amber)
  ctx.beginPath();
  vis.targetPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.6 * scaleUi;
  ctx.stroke();

  // Interactive Wall Tracing overlay when editing boundaries on satellite photo
  if (wallStep !== 'off' && draftWalls) {
    const drawDraft = (pts: { x: number; y: number }[], color: string) => {
      if (pts.length === 0) return;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const pt = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6 * scaleUi;
      ctx.stroke();
      for (const p of pts) {
        const pt = toScreen(p.x, p.y);
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, 4.5 * scaleUi, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    };
    drawDraft(draftWalls.inner, '#f87171');
    drawDraft(draftWalls.outer, '#38bdf8');
  }

  // Direction chevron at start
  if (vis.refPts.length > 3) {
    const p0 = toScreen(vis.centerLine[0].x, vis.centerLine[0].y);
    const p1 = toScreen(vis.centerLine[2].x, vis.centerLine[2].y);
    const ang = Math.atan2(p1.sy - p0.sy, p1.sx - p0.sx);
    ctx.save();
    ctx.translate(p0.sx, p0.sy);
    ctx.rotate(ang);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.beginPath();
    ctx.moveTo(6.5 * scaleUi, 0);
    ctx.lineTo(-4 * scaleUi, -4 * scaleUi);
    ctx.lineTo(-4 * scaleUi, 4 * scaleUi);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 6. Entry / Apex / Exit callout pins (hidden while tracing walls)
  if (wallStep === 'off') {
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
      ctx.strokeStyle = absM >= 0.25 ? '#38bdf8' : 'rgba(255,255,255,0.35)';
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
      const by = Math.max(vp.topSpace, Math.min(h - vp.bottomSpace - 18, midY - 10 * scaleUi));
      ctx.fillStyle = 'rgba(11, 11, 12, 0.88)';
      ctx.strokeStyle = absM >= 0.35 ? 'rgba(56, 189, 248, 0.6)' : 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 18 * scaleUi, 3 * scaleUi);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = absM >= 0.35 ? '#7dd3fc' : '#d4d4d8';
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
    ctx.fillStyle = 'rgba(11, 11, 12, 0.72)';
    ctx.fillRect(0, 0, w, 30 * scaleUi);
    ctx.font = `600 ${Math.round(11.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#d4d4d8';
    const wallTag =
      wallSource === 'manual'
        ? `手动真实边界（均宽 ${analysis.trackWidthM.toFixed(1)}m）`
        : wallSource === 'sat_auto'
          ? `AI 已识图锁定卫星路面边界（均宽 ${analysis.trackWidthM.toFixed(1)}m）`
          : satVisible
            ? '卫星底图已叠加（可切 Esri 自动识图或点「描边界」）'
            : satStatus.loading > 0
              ? '正在加载真实卫星图并识别路面边界…'
              : `实跑分散 ${analysis.realSpreadM.toFixed(1)} m`;
    ctx.fillText(`${wallTag} · ${analysis.realLaps.length} 圈`, 14 * scaleUi, 19 * scaleUi);

    // 9. Bottom Compact Telemetry Strip + 5m Scale Bar
    const hudY = h - 48 * scaleUi;
    ctx.fillStyle = 'rgba(14, 14, 16, 0.92)';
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

    const barMeters = 5;
    const barPx = Math.max(22 * scaleUi, Math.min(100 * scaleUi, barMeters * vp.scale));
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

  return vp;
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
  // Default to Esri World Imagery so CORS pixel reading works out-of-the-box for automatic asphalt wall detection
  const [satProvider, setSatProvider] = useState<SatelliteProvider>('esri');
  const [satOffset, setSatOffset] = useState<SatelliteOffset>(() =>
    loadSatelliteOffset(session.originLat, session.originLon),
  );
  const [customWalls, setCustomWalls] = useState<CustomCornerWalls | null>(() =>
    loadCornerWalls(session.originLat, session.originLon, corner.id),
  );
  const [wallStep, setWallStep] = useState<WallEditStep>('off');
  const [draftWalls, setDraftWalls] = useState<CustomCornerWalls>({ inner: [], outer: [] });
  const [tileTick, setTileTick] = useState(0);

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
  const viewportRef = useRef<CanvasViewport | null>(null);
  const { w: wrapW, h: wrapH } = usePlotSize(wrapRef);

  // Subscribe to async satellite tile loads
  useEffect(() => subscribeTileUpdates(() => setTileTick((t) => t + 1)), []);

  // Reload per-track offset & per-corner custom walls when switching session/corner
  useEffect(() => {
    setSatOffset(loadSatelliteOffset(session.originLat, session.originLon));
  }, [session.originLat, session.originLon]);

  useEffect(() => {
    setCustomWalls(loadCornerWalls(session.originLat, session.originLon, corner.id));
    setWallStep('off');
  }, [session.originLat, session.originLon, corner.id]);

  const nudgeSat = (dx: number, dy: number) => {
    setSatOffset((prev) => {
      const next = { dxM: +(prev.dxM + dx).toFixed(2), dyM: +(prev.dyM + dy).toFixed(2) };
      saveSatelliteOffset(session.originLat, session.originLon, next);
      return next;
    });
  };
  const resetSatOffset = () => {
    const zero = { dxM: 0, dyM: 0 };
    setSatOffset(zero);
    saveSatelliteOffset(session.originLat, session.originLon, zero);
  };

  const baseAnalysis = useMemo(
    () => buildCornerLineAnalysis(session, corner, trackWidthM),
    [session, corner, trackWidthM],
  );

  // Automatically read real satellite pixels to detect asphalt edges whenever tiles load or offset changes
  const satDetect: WallDetectionResult = useMemo(() => {
    if (customWalls || satProvider === 'none' || !baseAnalysis) {
      return { status: 'unavailable', walls: null };
    }
    return detectCornerWallsFromSatellite(
      session.originLat,
      session.originLon,
      satProvider,
      satOffset,
      baseAnalysis,
    );
  }, [
    customWalls,
    satProvider,
    satOffset,
    baseAnalysis,
    session.originLat,
    session.originLon,
    tileTick,
  ]);

  const effectiveWalls = customWalls ?? satDetect.walls ?? null;
  const wallSource: 'manual' | 'sat_auto' | 'estimated' = customWalls
    ? 'manual'
    : satDetect.walls
      ? 'sat_auto'
      : 'estimated';

  const analysis = useMemo(
    () =>
      effectiveWalls
        ? buildCornerLineAnalysis(session, corner, trackWidthM, effectiveWalls)
        : baseAnalysis,
    [session, corner, trackWidthM, effectiveWalls, baseAnalysis],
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

  // Playback loop
  useEffect(() => {
    if (!playing || !vis || wallStep !== 'off') return;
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
  }, [playing, rate, vis, wallStep]);

  // Draw canvas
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
    viewportRef.current = renderCornerFrame(
      ctx,
      cssW,
      cssH,
      session,
      analysis,
      vis,
      diag,
      refLabel,
      targetLabel,
      showAllLaps,
      lateralMag,
      satProvider,
      satOffset,
      wallSource,
      wallStep !== 'off' ? draftWalls : null,
      wallStep,
      Math.min(vis.duration, timeSec),
      false,
    );
    ctx.restore();
  }, [
    session,
    analysis,
    vis,
    diag,
    refLabel,
    targetLabel,
    showAllLaps,
    lateralMag,
    satProvider,
    satOffset,
    wallSource,
    draftWalls,
    wallStep,
    timeSec,
    wrapW,
    wrapH,
    tileTick,
  ]);

  const handleCanvasClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (wallStep === 'off' || !viewportRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const vp = viewportRef.current;
    const wx = vp.cx + (sx - vp.w * 0.5) / vp.scale;
    const wy = vp.cy - (sy - vp.centerScreenY) / vp.scale;
    setDraftWalls((prev) => ({
      ...prev,
      [wallStep]: [...prev[wallStep], { x: wx, y: wy }],
    }));
  };

  const startWallTrace = () => {
    setPlaying(false);
    setLateralMag(1);
    if (satProvider === 'none') {
      setSatProvider('esri');
    }
    setDraftWalls(customWalls ? structuredClone(customWalls) : { inner: [], outer: [] });
    setWallStep('inner');
  };

  const commitWallTrace = () => {
    if (draftWalls.inner.length >= 2 && draftWalls.outer.length >= 2) {
      setCustomWalls(draftWalls);
      saveCornerWalls(session.originLat, session.originLon, corner.id, draftWalls);
      setMode('ai');
    }
    setWallStep('off');
  };

  const clearCustomWalls = () => {
    setCustomWalls(null);
    setDraftWalls({ inner: [], outer: [] });
    saveCornerWalls(session.originLat, session.originLon, corner.id, null);
    setWallStep('off');
  };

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
          session,
          analysis,
          vis,
          diag,
          refLabel,
          targetLabel,
          showAllLaps,
          lateralMag,
          satProvider,
          satOffset,
          wallSource,
          null,
          'off',
          simT,
          true,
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
      a.download = `ApexKart-${corner.id}-line.mp4`;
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
      {/* Center Column: Real Satellite + Multi-Lap & AI Racing-Line Canvas */}
      <section className="coach-sim-panel" aria-label="AI 走线对比演示">
        <div className="coach-sim-toolbar">
          <div className="flex flex-wrap items-center gap-1.5">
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
                <span className="text-emerald-400">绿</span>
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
              <span className="text-amber-400">{mode === 'ai' ? '圈' : '黄'}</span>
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
            <label className="coach-inline-ctl" title="切换真实卫星底图源（Esri 支持 AI 自动识图提取真实路面边界）">
              <Globe size={12} className="text-sky-400" />
              <select
                aria-label="真实卫星地图"
                value={satProvider}
                onChange={(e) => {
                  const next = e.target.value as SatelliteProvider;
                  setSatProvider(next);
                  if (next !== 'none') setLateralMag(1);
                }}
              >
                <option value="esri">Esri 卫星 (AI识图)</option>
                <option value="gaode">高德卫星</option>
                <option value="none">纯黑底图</option>
              </select>
            </label>

            <button
              type="button"
              className={'coach-inline-ctl' + (customWalls || wallStep !== 'off' ? ' is-active' : '')}
              onClick={() => (wallStep === 'off' ? startWallTrace() : setWallStep('off'))}
              title="照着卫星图手动微调真实内侧路肩与外侧护栏"
            >
              <PenTool size={12} />
              <span>{customWalls ? '手动边界' : '描边界'}</span>
            </button>

            <label className="coach-inline-ctl" title="叠加本场所有有效圈真实 GPS 轨迹（绿快→红慢）">
              <input
                type="checkbox"
                checked={showAllLaps}
                onChange={(e) => setShowAllLaps(e.target.checked)}
              />
              <Layers size={12} />
              <span>{analysis.realLaps.length}圈</span>
            </label>

            <div className="segmented-tabs" role="group" aria-label="横向走线差放大倍率">
              {[1, 2, 3].map((m) => (
                <button
                  key={m}
                  aria-pressed={lateralMag === m}
                  onClick={() => setLateralMag(m)}
                  title={m === 1 ? '1× 真实比例（显示卫星底图）' : `横向放大 ${m}×（纯黑矢量模式）`}
                >
                  {m}×
                </button>
              ))}
            </div>

            {!analysis.hasCustomWalls && satProvider === 'none' && (
              <label className="coach-inline-ctl" title="按实际赛道宽度微调底图">
                <span>宽</span>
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
            )}

            <button
              className="coach-export-btn"
              onClick={handleExportVideo}
              disabled={exporting}
              title="将本弯走线对比导出为 MP4 视频"
            >
              <Download size={12} />
              {exporting ? `${exportPct}%` : '导出'}
            </button>
          </div>
        </div>

        {/* Flex-filling Canvas with Satellite Micro-Align & Wall-Tracing Overlays */}
        <div ref={wrapRef} className="sim-canvas-wrap">
          <canvas
            ref={canvasRef}
            onClick={handleCanvasClick}
            className={'w-full h-full block' + (wallStep !== 'off' ? ' cursor-crosshair' : '')}
          />

          {/* Compact floating satellite alignment nudge pill */}
          {satProvider !== 'none' && lateralMag === 1 && wallStep === 'off' && (
            <div className="sat-nudge-pill" title="若卫星图与 GPS 存在 1~3 米偏移，点击微调并自动重算 AI 边界">
              {satDetect.status === 'cors_blocked' && !customWalls && (
                <button
                  type="button"
                  onClick={() => setSatProvider('esri')}
                  className="text-amber-400 px-1.5"
                  title="当前瓦片源禁止像素读取，切换到 Esri 卫星即可自动识别真实路面边界"
                >
                  切Esri识图
                </button>
              )}
              <span>对齐底图</span>
              <button type="button" onClick={() => nudgeSat(-0.5, 0)}>←</button>
              <button type="button" onClick={() => nudgeSat(0, 0.5)}>↑</button>
              <button type="button" onClick={() => nudgeSat(0, -0.5)}>↓</button>
              <button type="button" onClick={() => nudgeSat(0.5, 0)}>→</button>
              {(satOffset.dxM !== 0 || satOffset.dyM !== 0) && (
                <button type="button" onClick={resetSatOffset} className="text-amber-400">
                  归零
                </button>
              )}
            </div>
          )}

          {/* Floating interactive real-wall tracing guide */}
          {wallStep !== 'off' && (
            <div className="wall-trace-banner">
              <div className="flex flex-wrap items-center gap-2">
                <strong className={wallStep === 'inner' ? 'text-rose-400' : 'text-sky-400'}>
                  {wallStep === 'inner'
                    ? `① 点击卫星图沿【内侧路肩】点 3~8 个点（已点 ${draftWalls.inner.length}）`
                    : `② 点击卫星图沿【外侧护栏】点 3~8 个点（已点 ${draftWalls.outer.length}）`}
                </strong>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setDraftWalls((p) => ({
                      ...p,
                      [wallStep]: p[wallStep].slice(0, -1),
                    }))
                  }
                  disabled={draftWalls[wallStep].length === 0}
                >
                  撤销点
                </button>
                {wallStep === 'inner' ? (
                  <button
                    type="button"
                    className="is-primary"
                    disabled={draftWalls.inner.length < 2}
                    onClick={() => setWallStep('outer')}
                  >
                    下一步：描外侧护栏
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={() => setWallStep('inner')}>
                      回内侧
                    </button>
                    <button
                      type="button"
                      className="is-primary"
                      disabled={draftWalls.inner.length < 2 || draftWalls.outer.length < 2}
                      onClick={commitWallTrace}
                    >
                      保存并重算 AI 线
                    </button>
                  </>
                )}
                {customWalls && (
                  <button type="button" onClick={clearCustomWalls} className="text-rose-400">
                    清除手动边界
                  </button>
                )}
                <button type="button" onClick={() => setWallStep('off')}>
                  取消
                </button>
              </div>
            </div>
          )}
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
