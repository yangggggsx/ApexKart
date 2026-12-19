import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Cpu,
  Download,
  Flame,
  Globe,
  Layers,
  Move,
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
  loadAllCornerWalls,
  loadCornerWalls,
  loadSatelliteOffset,
  loadSatelliteProvider,
  saveCornerWalls,
  saveSatelliteOffset,
  saveSatelliteProvider,
  subscribeSatelliteOffsetUpdates,
  subscribeTileUpdates,
  type CustomCornerWalls,
  type SatelliteOffset,
  type SatelliteProvider,
} from '../telemetry/satelliteTiles';
import { solveFullLapOptimalLine } from '../telemetry/fullLapLineSolver';
import {
  detectCornerWallsFromSatellite,
  type WallDetectionResult,
} from '../telemetry/satelliteWallDetector';
import { SIM_LAP_NUMBER, type CornerSegment, type SessionAnalytics } from '../telemetry/types';
import { usePlotSize } from './usePlotSize';

export type CompareMode = 'multi' | 'ai';
type RightTab = 'plan' | 'vehicle';
type DragHandle = { side: 'inner' | 'outer'; index: number };

export type ActiveLineCompare = {
  mode: CompareMode;
  refLapNumber: number;
  targetLapNumber: number;
  fastRealLapNumber: number;
  startS: number;
  endS: number;
  label: string;
};

type Props = {
  session: SessionAnalytics;
  corner: CornerSegment;
  onExportNote?: () => void;
  onActiveCompareChange?: (pair: ActiveLineCompare) => void;
};

type DisplayPoint = {
  x: number;
  y: number;
  s: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  insideM: number;
  latGripUsagePct: number;
  availBrakePct: number;
  weightTransferPct: number;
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

function downsampleWall(pts: { x: number; y: number }[], targetCount = 10): { x: number; y: number }[] {
  if (pts.length <= targetCount) return pts.map((p) => ({ x: p.x, y: p.y }));
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < targetCount; i++) {
    const idx = Math.round((i * (pts.length - 1)) / (targetCount - 1));
    out.push({ x: pts[idx].x, y: pts[idx].y });
  }
  return out;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-6) return (px - ax) ** 2 + (py - ay) ** 2;
  const u = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  const cx = ax + vx * u;
  const cy = ay + vy * u;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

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
    latGripUsagePct: a.latGripUsagePct + (b.latGripUsagePct - a.latGripUsagePct) * u,
    availBrakePct: a.availBrakePct + (b.availBrakePct - a.availBrakePct) * u,
    weightTransferPct: a.weightTransferPct + (b.weightTransferPct - a.weightTransferPct) * u,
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
        latGripUsagePct: p.latGripUsagePct ?? 0,
        availBrakePct: p.availBrakePct ?? 100,
        weightTransferPct: p.weightTransferPct ?? 0,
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
  camZoom = 1,
  camPan: { dx: number; dy: number } = { dx: 0, dy: 0 },
): CanvasViewport {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  const padX = 48 * scaleUi;
  const topSpace = 36 * scaleUi;
  const bottomSpace = 56 * scaleUi;
  const drawW = Math.max(100, w - padX * 2);
  const drawH = Math.max(100, h - topSpace - bottomSpace);
  const spanX = Math.max(10, bounds.maxX - bounds.minX);
  const spanY = Math.max(10, bounds.maxY - bounds.minY);
  const scale = Math.min(drawW / spanX, drawH / spanY) * camZoom;
  const cx = (bounds.minX + bounds.maxX) * 0.5 + camPan.dx;
  const cy = (bounds.minY + bounds.maxY) * 0.5 + camPan.dy;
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
  satProvider: SatelliteProvider,
  satOffset: SatelliteOffset,
  wallSource: 'manual' | 'sat_auto' | 'estimated',
  editingWalls: boolean,
  aligningSat: boolean,
  draftWalls: CustomCornerWalls | null,
  activeHandle: DragHandle | null,
  timeSec: number,
  lockedViewport: CanvasViewport | null,
  camZoom = 1,
  camPan: { dx: number; dy: number } = { dx: 0, dy: 0 },
  requireCors = false,
): CanvasViewport {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  // Keep camera frozen during interactive node dragging so the satellite photo doesn't jump under the mouse
  const vp = lockedViewport ?? computeViewport(w, h, vis.bounds, camZoom, camPan);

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

  const useSatellite = satProvider !== 'none';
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
        dimAlpha: editingWalls || aligningSat ? 0.14 : 0.32,
      })
    : { drawn: 0, loading: 0 };

  const satVisible = satStatus.drawn > 0;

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
  } else {
    // Render crisp dashed GPS inner/outer envelope (or manual wall bounds) directly over the real GPS satellite map
    ctx.save();
    ctx.setLineDash([5 * scaleUi, 4 * scaleUi]);
    ctx.lineWidth = (editingWalls ? 2.2 : 1.5) * scaleUi;
    for (const [edge, color] of [
      [vis.innerEdge, wallSource === 'manual' || editingWalls ? 'rgba(248, 113, 113, 0.9)' : 'rgba(248, 113, 113, 0.58)'],
      [vis.outerEdge, wallSource === 'manual' || editingWalls ? 'rgba(226, 232, 240, 0.88)' : 'rgba(226, 232, 240, 0.52)'],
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

  // All real session laps overlay
  if (showAllLaps && vis.allLapPts.length > 1) {
    for (let k = vis.allLapPts.length - 1; k >= 0; k--) {
      const lap = vis.allLapPts[k];
      ctx.beginPath();
      lap.points.forEach((p, i) => {
        const pt = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(pt.sx, pt.sy);
        else ctx.lineTo(pt.sx, pt.sy);
      });
      ctx.strokeStyle = paceColor(lap.pace01, satVisible ? 0.45 : 0.35);
      ctx.lineWidth = 1.3 * scaleUi;
      ctx.stroke();
    }
  }

  if (!editingWalls) {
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
  }

  // Benchmark / AI racing line (emerald)
  ctx.beginPath();
  vis.refPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 3 * scaleUi;
  ctx.stroke();

  // Target line (amber)
  ctx.beginPath();
  vis.targetPts.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.5 * scaleUi;
  ctx.stroke();

  // Interactive Draggable Track Boundary Control Nodes
  if (editingWalls && draftWalls) {
    const drawHandles = (
      pts: { x: number; y: number }[],
      side: 'inner' | 'outer',
      color: string,
    ) => {
      if (pts.length >= 2) {
        ctx.beginPath();
        pts.forEach((p, i) => {
          const pt = toScreen(p.x, p.y);
          if (i === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        });
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * scaleUi;
        ctx.stroke();
      }
      pts.forEach((p, idx) => {
        const pt = toScreen(p.x, p.y);
        const isActive = activeHandle?.side === side && activeHandle.index === idx;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, (isActive ? 7.5 : 5.5) * scaleUi, 0, Math.PI * 2);
        ctx.fillStyle = isActive ? '#fbbf24' : color;
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      });
    };
    drawHandles(draftWalls.inner, 'inner', '#f87171');
    drawHandles(draftWalls.outer, 'outer', '#38bdf8');
  }

  // Entry direction chevron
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

  if (!editingWalls) {
    // Entry / Apex / Exit callout pins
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

    // Dual animated karts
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

    // Top status bar
    ctx.fillStyle = 'rgba(11, 11, 12, 0.72)';
    ctx.fillRect(0, 0, w, 30 * scaleUi);
    ctx.font = `600 ${Math.round(11.5 * scaleUi)}px -apple-system, "SF Pro Text", "PingFang SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#d4d4d8';
    const wallTag =
      wallSource === 'manual'
        ? `手动精调边界（均宽 ${analysis.trackWidthM.toFixed(1)}m）`
        : `纯 GPS 实测包络（最内~最外轨 · 均宽 ${analysis.trackWidthM.toFixed(1)}m）`;
    ctx.fillText(`${wallTag} · 本节 ${analysis.realLaps.length} 圈`, 14 * scaleUi, 19 * scaleUi);

    // Bottom HUD strip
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
      refLabel === 'AI 赛车线'
        ? `侧向抓地 ${Math.round(rNow.latGripUsagePct)}% · 重心转移 ${Math.round(rNow.weightTransferPct)}% · 剩余刹车 ${Math.round(rNow.availBrakePct)}%`
        : Math.abs(liveGapM) >= 0.2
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
  decomp?: { lineGainSec: number; drivingGainSec: number } | null,
): { tag: string; title: string; detail: string }[] {
  const actions: { tag: string; title: string; detail: string }[] = [];
  const refName = isAiMode ? 'AI 赛车线' : `L${refLap.lapNumber}`;
  const lineGain = decomp?.lineGainSec ?? 0;
  const driveGain = decomp?.drivingGainSec ?? corner.physicsPotentialSec;

  if (isAiMode && decomp && lineGain < 0.05) {
    actions.push({
      tag: '走线评估',
      title: `当前走线基本没问题（改线仅差 ${lineGain.toFixed(2)}s）`,
      detail:
        driveGain >= 0.08
          ? `不必纠结大改线路，本弯真正可抠的 -${driveGain.toFixed(2)}s 在刹车释放、弯心带速与开油时机。`
          : '当前走线与过弯节奏都已高度接近本节车辆物理上限。',
    });
  } else if (diag.entry.deltaInsideM >= 0.35) {
    actions.push({
      tag: '入弯走线',
      title: `入弯先向外多借 ${diag.entry.deltaInsideM.toFixed(1)} m`,
      detail: `对比 ${refName}，本圈入弯偏早向内收，先把车身摆到外侧再切入可拉大弯弧${lineGain >= 0.05 ? `（纯改线可赚 -${lineGain.toFixed(2)}s）` : ''}。`,
    });
  } else if (diag.apex.deltaInsideM <= -0.35) {
    actions.push({
      tag: '弯心贴线',
      title: `弯心向内侧路肩多靠 ${Math.abs(diag.apex.deltaInsideM).toFixed(1)} m`,
      detail: `当前最小转弯半径偏小（${diag.apex.targetRadiusM.toFixed(1)}m vs ${diag.apex.refRadiusM.toFixed(1)}m）${lineGain >= 0.05 ? `，纯改线可赚 -${lineGain.toFixed(2)}s` : ''}。`,
    });
  } else if (diag.exit.deltaInsideM >= 0.35) {
    actions.push({
      tag: '出弯放宽',
      title: `出弯顺势向外多用 ${diag.exit.deltaInsideM.toFixed(1)} m 路面`,
      detail: `在赛道外侧边界允许空间内更早放宽车头，可提前进入直道全油加速。`,
    });
  } else {
    actions.push({
      tag: '走线稳定',
      title: `走线与 ${refName} 接近（最大差 ${diag.maxSepM.toFixed(1)}m）`,
      detail: '路线方向已经很稳，本弯提速重点放在循迹刹车释放与弯心带速。',
    });
  }

  const minGap = refLap.minSpeedKmh - targetLap.minSpeedKmh;
  const idealMinGap = corner.idealMinSpeedKmh - targetLap.minSpeedKmh;
  if (corner.targetCoastingSeconds >= 0.28) {
    actions.push({
      tag: '消除滑行',
      title: `减少弯中 ${corner.targetCoastingSeconds.toFixed(2)} s 空油滑行`,
      detail: '松刹到开油之间空窗过长，按摩擦椭圆随转向平滑抬刹、尽早衔接油门。',
    });
  } else if (minGap >= 1.0) {
    actions.push({
      tag: '弯心带速',
      title: `弯心多带 +${minGap.toFixed(1)} km/h（目标 ${refLap.minSpeedKmh.toFixed(1)}）`,
      detail: isAiMode
        ? `在实测稳态抓地极限与 ${diag.apex.refRadiusM.toFixed(1)}m 半径约束下，弯心可稳态带入该速度。`
        : `${refName} 在同一弯已实测跑出 ${refLap.minSpeedKmh.toFixed(1)} km/h，减少入弯过度减速即可追回。`,
    });
  } else if (idealMinGap >= 1.8) {
    actions.push({
      tag: '抓地潜力',
      title: `弯心还可多带 +${idealMinGap.toFixed(1)} km/h`,
      detail: `当前横向抓地仅用到该速段稳态上限的 ${corner.gripUtilizationPct}%。`,
    });
  } else {
    actions.push({
      tag: '循迹节奏',
      title: `稳住 ${targetLap.minSpeedKmh.toFixed(1)} km/h 顺滑过弯`,
      detail: '减少弯中二次修方向，把轮胎摩擦椭圆平滑过渡到出弯牵引。',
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
      exitGap >= 0.8
        ? `出弯拉到 ${exitGoal.toFixed(1)} km/h（+${exitGap.toFixed(1)}）`
        : `稳住出弯 ${targetLap.exitSpeedKmh.toFixed(1)} km/h 节奏`,
    detail:
      exitGap >= 0.8
        ? '在摩擦椭圆允许牵引区间内尽早摆正全油，出弯每多 1–2 km/h 会一路累积到下段直道。'
        : '本弯出弯加速已接近实测动力极限，重点保持每圈稳定复现。',
  });

  return actions;
}

export function CoachLineSimulator({
  session,
  corner,
  onExportNote,
  onActiveCompareChange,
}: Props) {
  const [mode, setMode] = useState<CompareMode>('ai');
  const [rightTab, setRightTab] = useState<RightTab>('plan');
  const [linkNext, setLinkNext] = useState<boolean>(false);
  // Default to rendering directly on the real GPS satellite map while keeping physics 100% driven by pure GPS trajectory bounds
  const [satProvider, setSatProvider] = useState<SatelliteProvider>(() =>
    loadSatelliteProvider(session.originLat, session.originLon),
  );
  const [satOffset, setSatOffset] = useState<SatelliteOffset>(() =>
    loadSatelliteOffset(session.originLat, session.originLon),
  );
  const [aligningSat, setAligningSat] = useState<boolean>(false);
  const [draggingSat, setDraggingSat] = useState<boolean>(false);
  const [draggingPan, setDraggingPan] = useState<boolean>(false);
  const [camZoom, setCamZoom] = useState<number>(1);
  const [camPan, setCamPan] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const camRef = useRef({ zoom: 1, pan: { dx: 0, dy: 0 } });
  camRef.current = { zoom: camZoom, pan: camPan };
  const dragSatRef = useRef<{
    startClientX: number;
    startClientY: number;
    startOffset: SatelliteOffset;
    scale: number;
  } | null>(null);
  const dragPanRef = useRef<{
    startClientX: number;
    startClientY: number;
    startPan: { dx: number; dy: number };
    scale: number;
  } | null>(null);

  const [customWalls, setCustomWalls] = useState<CustomCornerWalls | null>(() =>
    loadCornerWalls(session.originLat, session.originLon, corner.id),
  );
  const [editingWalls, setEditingWalls] = useState<boolean>(false);
  const [draftWalls, setDraftWalls] = useState<CustomCornerWalls>({ inner: [], outer: [] });
  const [activeHandle, setActiveHandle] = useState<DragHandle | null>(null);
  const [hoverHandle, setHoverHandle] = useState<DragHandle | null>(null);
  const lockedViewportRef = useRef<CanvasViewport | null>(null);
  const [tileTick, setTileTick] = useState(0);

  const trackWidthM = 7;
  const [showAllLaps, setShowAllLaps] = useState<boolean>(false);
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

  useEffect(() => subscribeTileUpdates(() => setTileTick((t) => t + 1)), []);

  useEffect(() => {
    setSatProvider(loadSatelliteProvider(session.originLat, session.originLon));
    setSatOffset(loadSatelliteOffset(session.originLat, session.originLon));
    return subscribeSatelliteOffsetUpdates(() => {
      setSatOffset(loadSatelliteOffset(session.originLat, session.originLon));
    });
  }, [session.originLat, session.originLon]);

  const nextCorner = useMemo(() => {
    const idx = session.corners.findIndex((c) => c.id === corner.id);
    if (idx < 0 || idx + 1 >= session.corners.length) return null;
    const nxt = session.corners[idx + 1];
    // Only offer linking if the next corner is within 110m (e.g. S-bends / T3-T4)
    return nxt.entryS - corner.exitS <= 110 ? nxt : null;
  }, [session.corners, corner]);

  const linkedNextCorner = linkNext && !editingWalls ? nextCorner : null;

  useEffect(() => {
    setCustomWalls(loadCornerWalls(session.originLat, session.originLon, corner.id));
    setEditingWalls(false);
    setAligningSat(false);
    setActiveHandle(null);
    setLinkNext(false);
    setCamZoom(1);
    setCamPan({ dx: 0, dy: 0 });
    lockedViewportRef.current = null;
  }, [session.originLat, session.originLon, corner.id]);

  const resetCamera = () => {
    setCamZoom(1);
    setCamPan({ dx: 0, dy: 0 });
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

  // Pure GPS inner/outer envelope is the default physics boundary (100% decoupled from satellite imagery).
  // Manual walls ONLY take effect when the user explicitly edits or saves custom boundaries.
  const effectiveWalls =
    editingWalls && draftWalls.inner.length >= 2 && draftWalls.outer.length >= 2
      ? draftWalls
      : customWalls ?? null;

  const wallSource: 'manual' | 'sat_auto' | 'estimated' = customWalls ? 'manual' : 'estimated';

  // Reuse the unified single-session GPS-envelope full-lap line from session when no manual wall overrides exist
  const fullLapLine = useMemo(() => {
    const allSaved = loadAllCornerWalls(
      session.originLat,
      session.originLon,
      session.corners.map((c) => c.id),
    );
    if (effectiveWalls) {
      allSaved[corner.id] = effectiveWalls;
    }
    if (Object.keys(allSaved).length === 0 && session.fullLapLine) {
      return session.fullLapLine;
    }
    return solveFullLapOptimalLine(session, allSaved, trackWidthM);
  }, [session, corner.id, effectiveWalls, trackWidthM]);

  const analysis = useMemo(
    () =>
      buildCornerLineAnalysis(
        session,
        corner,
        trackWidthM,
        effectiveWalls,
        fullLapLine,
        linkedNextCorner,
      ) ?? baseAnalysis,
    [session, corner, trackWidthM, effectiveWalls, fullLapLine, linkedNextCorner, baseAnalysis],
  );

  const [lapA, setLapA] = useState<number | null>(null);
  const [lapB, setLapB] = useState<number | null>(null);

  useEffect(() => {
    if (!analysis) return;
    setLapA(analysis.defaultFastLapNumber);
    setLapB(analysis.defaultTargetLapNumber);
    setTimeSec(0);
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

  // Notify parent so Workbench / Video jump buttons always link to the exact two laps being compared here
  useEffect(() => {
    if (!onActiveCompareChange || !analysis || !refLine || !targetLine) return;
    const fastRealLapNumber = analysis.realLaps[0]?.lapNumber ?? session.bestLapNumber;
    const startS = Math.max(0, corner.entryS - 18);
    const endS = linkedNextCorner ? linkedNextCorner.exitS + 18 : corner.exitS + 18;
    const label = linkedNextCorner ? `${corner.id}–${linkedNextCorner.id}` : corner.id;
    onActiveCompareChange({
      mode,
      refLapNumber: mode === 'ai' ? SIM_LAP_NUMBER : refLine.lapNumber,
      targetLapNumber: targetLine.lapNumber,
      fastRealLapNumber,
      startS,
      endS,
      label,
    });
  }, [
    onActiveCompareChange,
    analysis,
    refLine,
    targetLine,
    mode,
    corner,
    linkedNextCorner,
    session.bestLapNumber,
  ]);

  const vis = useMemo(() => {
    if (!analysis || !refLine || !targetLine) return null;
    return buildVisualGeometry(analysis, refLine, targetLine, 1);
  }, [analysis, refLine, targetLine]);

  const diag = useMemo(() => {
    if (!analysis || !refLine || !targetLine) return null;
    return diagnoseLineComparison(analysis, refLine, targetLine, mode === 'ai');
  }, [analysis, refLine, targetLine, mode]);

  const cornerDecomp = fullLapLine?.cornerDecomposition[corner.id] ?? null;

  const actions = useMemo(() => {
    if (!diag || !refLine || !targetLine) return [];
    return buildActionPlan(corner, diag, refLine, targetLine, mode === 'ai', cornerDecomp);
  }, [corner, diag, refLine, targetLine, mode, cornerDecomp]);

  const refLabel =
    mode === 'ai'
      ? 'AI 赛车线'
      : refLine
        ? `L${refLine.lapNumber}${refLine.rank === 1 ? ' 最快' : ''}`
        : '标杆圈';
  const targetLabel = targetLine ? `L${targetLine.lapNumber}` : '对比圈';

  const liveRefPoint = useMemo(() => {
    if (!vis) return null;
    return interpolateByTime(vis.refPts, Math.min(vis.duration, timeSec));
  }, [vis, timeSec]);

  // Non-passive mouse-wheel zoom anchored at cursor position
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (editingWalls) return;
      const vp = viewportRef.current;
      if (!vp) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const curZoom = camRef.current.zoom;
      const factor = Math.exp(-e.deltaY * 0.0018);
      const nextZoom = Math.max(0.55, Math.min(6, +(curZoom * factor).toFixed(4)));
      if (Math.abs(nextZoom - curZoom) < 1e-4) return;
      const baseScale = vp.scale / Math.max(0.01, curZoom);
      const nextScale = baseScale * nextZoom;
      // Keep the world coordinate under the cursor pinned in place
      const wx = vp.cx + (sx - vp.w * 0.5) / vp.scale;
      const wy = vp.cy - (sy - vp.centerScreenY) / vp.scale;
      const nextCx = wx - (sx - vp.w * 0.5) / nextScale;
      const nextCy = wy + (sy - vp.centerScreenY) / nextScale;
      const baseCx = vp.cx - camRef.current.pan.dx;
      const baseCy = vp.cy - camRef.current.pan.dy;
      setCamZoom(nextZoom);
      setCamPan({ dx: nextCx - baseCx, dy: nextCy - baseCy });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [editingWalls, analysis?.corner.id]);

  // Playback loop
  useEffect(() => {
    if (!playing || !vis || editingWalls || aligningSat) return;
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
  }, [playing, rate, vis, editingWalls, aligningSat]);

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
      satProvider,
      satOffset,
      wallSource,
      editingWalls,
      aligningSat,
      editingWalls ? draftWalls : null,
      activeHandle ?? hoverHandle,
      Math.min(vis.duration, timeSec),
      editingWalls ? lockedViewportRef.current : null,
      camZoom,
      camPan,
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
    satProvider,
    satOffset,
    wallSource,
    editingWalls,
    aligningSat,
    draftWalls,
    activeHandle,
    hoverHandle,
    timeSec,
    wrapW,
    wrapH,
    tileTick,
    camZoom,
    camPan,
  ]);

  const seedEditableWalls = (forceAuto = false): CustomCornerWalls => {
    if (!forceAuto && customWalls && customWalls.inner.length >= 2 && customWalls.outer.length >= 2) {
      return {
        inner: downsampleWall(customWalls.inner, 10),
        outer: downsampleWall(customWalls.outer, 10),
      };
    }
    if (satDetect.walls) {
      return {
        inner: downsampleWall(satDetect.walls.inner, 10),
        outer: downsampleWall(satDetect.walls.outer, 10),
      };
    }
    if (baseAnalysis) {
      return {
        inner: downsampleWall(
          baseAnalysis.spine.map((sp) => ({
            x: sp.x + sp.nx * sp.innerEdgeOff,
            y: sp.y + sp.ny * sp.innerEdgeOff,
          })),
          10,
        ),
        outer: downsampleWall(
          baseAnalysis.spine.map((sp) => ({
            x: sp.x + sp.nx * sp.outerEdgeOff,
            y: sp.y + sp.ny * sp.outerEdgeOff,
          })),
          10,
        ),
      };
    }
    return { inner: [], outer: [] };
  };

  const enterWallEditor = () => {
    setPlaying(false);
    setAligningSat(false);
    setMode('ai');
    if (satProvider === 'none') {
      setSatProvider('esri');
      saveSatelliteProvider(session.originLat, session.originLon, 'esri');
    }
    lockedViewportRef.current = viewportRef.current;
    setDraftWalls(seedEditableWalls(false));
    setEditingWalls(true);
  };

  const toggleSatAlignMode = () => {
    if (aligningSat) {
      setAligningSat(false);
      return;
    }
    setPlaying(false);
    setEditingWalls(false);
    lockedViewportRef.current = null;
    if (satProvider === 'none') {
      setSatProvider('esri');
      saveSatelliteProvider(session.originLat, session.originLon, 'esri');
    }
    setAligningSat(true);
  };

  const commitWalls = () => {
    if (draftWalls.inner.length >= 2 && draftWalls.outer.length >= 2) {
      setCustomWalls(draftWalls);
      saveCornerWalls(session.originLat, session.originLon, corner.id, draftWalls);
    }
    lockedViewportRef.current = null;
    setActiveHandle(null);
    setEditingWalls(false);
  };

  const clearCustomWalls = () => {
    setCustomWalls(null);
    saveCornerWalls(session.originLat, session.originLon, corner.id, null);
    lockedViewportRef.current = null;
    setActiveHandle(null);
    setEditingWalls(false);
  };

  const getPointerCoords = (e: ReactPointerEvent<HTMLCanvasElement> | ReactMouseEvent<HTMLCanvasElement>) => {
    const vp = lockedViewportRef.current ?? viewportRef.current;
    const canvas = canvasRef.current;
    if (!vp || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const wx = vp.cx + (sx - vp.w * 0.5) / vp.scale;
    const wy = vp.cy - (sy - vp.centerScreenY) / vp.scale;
    return { sx, sy, wx, wy, vp };
  };

  const hitTestHandle = (sx: number, sy: number, vp: CanvasViewport): DragHandle | null => {
    const hitR2 = 13 * 13;
    let best: DragHandle | null = null;
    let bestD2 = hitR2;
    for (const side of ['inner', 'outer'] as const) {
      draftWalls[side].forEach((pt, index) => {
        const px = vp.w * 0.5 + (pt.x - vp.cx) * vp.scale;
        const py = vp.centerScreenY - (pt.y - vp.cy) * vp.scale;
        const d2 = (sx - px) ** 2 + (sy - py) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { side, index };
        }
      });
    }
    return best;
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (aligningSat) {
      const vp = viewportRef.current;
      if (!vp) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragSatRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startOffset: { ...satOffset },
        scale: Math.max(0.1, vp.scale),
      };
      setDraggingSat(true);
      return;
    }

    if (!editingWalls) {
      const vp = viewportRef.current;
      if (!vp) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragPanRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPan: { ...camPan },
        scale: Math.max(0.1, vp.scale),
      };
      setDraggingPan(true);
      return;
    }

    const c = getPointerCoords(e);
    if (!c) return;
    const hit = hitTestHandle(c.sx, c.sy, c.vp);
    if (hit) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveHandle(hit);
      return;
    }
    // Click near a wall segment -> insert a new draggable node on that segment
    let bestSeg: { side: 'inner' | 'outer'; insertAt: number } | null = null;
    let bestSegD2 = 14 * 14;
    for (const side of ['inner', 'outer'] as const) {
      const pts = draftWalls[side];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = c.vp.w * 0.5 + (pts[i].x - c.vp.cx) * c.vp.scale;
        const ay = c.vp.centerScreenY - (pts[i].y - c.vp.cy) * c.vp.scale;
        const bx = c.vp.w * 0.5 + (pts[i + 1].x - c.vp.cx) * c.vp.scale;
        const by = c.vp.centerScreenY - (pts[i + 1].y - c.vp.cy) * c.vp.scale;
        const d2 = pointToSegmentDistSq(c.sx, c.sy, ax, ay, bx, by);
        if (d2 < bestSegD2) {
          bestSegD2 = d2;
          bestSeg = { side, insertAt: i + 1 };
        }
      }
    }
    if (bestSeg) {
      const { side, insertAt } = bestSeg;
      setDraftWalls((prev) => {
        const arr = prev[side].slice();
        arr.splice(insertAt, 0, { x: c.wx, y: c.wy });
        return { ...prev, [side]: arr };
      });
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveHandle({ side, index: insertAt });
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (aligningSat && dragSatRef.current) {
      const drag = dragSatRef.current;
      const next: SatelliteOffset = {
        dxM: +(drag.startOffset.dxM + (e.clientX - drag.startClientX) / drag.scale).toFixed(2),
        dyM: +(drag.startOffset.dyM - (e.clientY - drag.startClientY) / drag.scale).toFixed(2),
      };
      setSatOffset(next);
      return;
    }

    if (!editingWalls) {
      if (dragPanRef.current) {
        const drag = dragPanRef.current;
        setCamPan({
          dx: drag.startPan.dx - (e.clientX - drag.startClientX) / drag.scale,
          dy: drag.startPan.dy + (e.clientY - drag.startClientY) / drag.scale,
        });
      }
      return;
    }

    const c = getPointerCoords(e);
    if (!c) return;
    if (activeHandle) {
      setDraftWalls((prev) => {
        const arr = prev[activeHandle.side].slice();
        arr[activeHandle.index] = { x: c.wx, y: c.wy };
        return { ...prev, [activeHandle.side]: arr };
      });
    } else {
      setHoverHandle(hitTestHandle(c.sx, c.sy, c.vp));
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragSatRef.current) {
      const drag = dragSatRef.current;
      const next: SatelliteOffset = {
        dxM: +(drag.startOffset.dxM + (e.clientX - drag.startClientX) / drag.scale).toFixed(2),
        dyM: +(drag.startOffset.dyM - (e.clientY - drag.startClientY) / drag.scale).toFixed(2),
      };
      dragSatRef.current = null;
      setDraggingSat(false);
      setSatOffset(next);
      saveSatelliteOffset(session.originLat, session.originLon, next);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    if (dragPanRef.current) {
      dragPanRef.current = null;
      setDraggingPan(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    if (activeHandle) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      setActiveHandle(null);
    }
  };

  const handleDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (aligningSat) return;
    if (!editingWalls) {
      resetCamera();
      return;
    }
    const c = getPointerCoords(e);
    if (!c) return;
    const hit = hitTestHandle(c.sx, c.sy, c.vp);
    if (hit && draftWalls[hit.side].length > 3) {
      setDraftWalls((prev) => ({
        ...prev,
        [hit.side]: prev[hit.side].filter((_, i) => i !== hit.index),
      }));
      setHoverHandle(null);
    }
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
          satProvider,
          satOffset,
          wallSource,
          false,
          false,
          null,
          null,
          simT,
          null,
          1,
          { dx: 0, dy: 0 },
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
  const vm = session.vehicleModel;
  const maxAccelG = Math.max(0.25, ...vm.accelCurve.map((c) => c.maxLongG));

  return (
    <>
      {/* Center Column: Real Satellite + Draggable Track Boundary Editor + Multi-Lap & AI Line */}
      <section className="coach-sim-panel" aria-label="AI 走线对比演示">
        <div className="coach-sim-toolbar">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-white">
              <Sparkles size={14} className="text-amber-400" />
              AI 走线对比演示 · {linkedNextCorner ? `${corner.id}–${linkedNextCorner.id} 连弯` : corner.name}
            </h3>
            <div className="segmented-tabs">
              <button
                aria-pressed={mode === 'multi'}
                onClick={() => {
                  setMode('multi');
                  setTimeSec(0);
                  setPlaying(false);
                }}
              >
                多圈实跑
              </button>
              <button
                aria-pressed={mode === 'ai'}
                onClick={() => {
                  setMode('ai');
                  setTimeSec(0);
                  setPlaying(false);
                }}
              >
                AI 赛车线
              </button>
            </div>
            {nextCorner && (
              <button
                type="button"
                className={'coach-inline-ctl' + (linkNext ? ' is-active' : '')}
                onClick={() => {
                  if (editingWalls) setEditingWalls(false);
                  setLinkNext((v) => !v);
                  setTimeSec(0);
                  setPlaying(false);
                  resetCamera();
                }}
                title={`将 ${corner.id} 与紧邻的 ${nextCorner.id} 连在一起查看全圈连续走线与重心转移衔接`}
              >
                <span>连看 {corner.id}–{nextCorner.id}</span>
              </button>
            )}
            {mode === 'multi' && (
              <label className="coach-inline-ctl">
                <span className="text-emerald-400">绿</span>
                <select
                  aria-label="选择标杆实跑圈"
                  value={refLine.lapNumber}
                  onChange={(e) => {
                    setLapA(+e.target.value);
                    setTimeSec(0);
                    setPlaying(false);
                  }}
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
                onChange={(e) => {
                  setLapB(+e.target.value);
                  setTimeSec(0);
                  setPlaying(false);
                }}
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
            <label className="coach-inline-ctl" title="真实 GPS 卫星地图仅用于视觉叠加渲染，AI 走线严格按本节实测 GPS 最内/最外轨边界计算">
              <Globe size={12} className="text-sky-400" />
              <select
                aria-label="参考底图"
                value={satProvider}
                onChange={(e) => {
                  const next = e.target.value as SatelliteProvider;
                  setSatProvider(next);
                  saveSatelliteProvider(session.originLat, session.originLon, next);
                  if (next === 'none') setAligningSat(false);
                }}
              >
                <option value="esri">Esri 卫星图</option>
                <option value="gaode">高德卫星图</option>
                <option value="none">纯黑坐标图</option>
              </select>
            </label>

            {satProvider !== 'none' && (
              <button
                type="button"
                className={'coach-inline-ctl' + (aligningSat ? ' is-active' : '')}
                aria-pressed={aligningSat}
                onClick={toggleSatAlignMode}
                title="进入底图拖拽模式，用鼠标直接移动卫星图与 GPS 对齐（全赛道与工作台共用同一偏移）"
              >
                <Move size={12} />
                <span>{aligningSat ? '完成对齐' : '对齐底图'}</span>
              </button>
            )}

            <button
              type="button"
              className={'coach-inline-ctl' + (customWalls || editingWalls ? ' is-active' : '')}
              onClick={() => (editingWalls ? setEditingWalls(false) : enterWallEditor())}
              title="拖拽红/蓝锚点手动精调真实赛道护栏，永久保存"
            >
              <PenTool size={12} />
              <span>{customWalls ? '已定边界' : '微调边界'}</span>
            </button>

            <button
              type="button"
              className={'coach-inline-ctl' + (showAllLaps ? ' is-active' : '')}
              aria-pressed={showAllLaps}
              onClick={() => setShowAllLaps((v) => !v)}
              title={`切换叠加本场全部 ${analysis.realLaps.length} 圈真实 GPS 轨迹（绿快→红慢）`}
            >
              <Layers size={12} />
              <span>
                {showAllLaps ? `隐藏全部走线 (${analysis.realLaps.length})` : '显示全部走线'}
              </span>
            </button>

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

        {/* Flex-filling Canvas */}
        <div ref={wrapRef} className="sim-canvas-wrap">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            className="w-full h-full block"
            style={{
              cursor: aligningSat
                ? draggingSat
                  ? 'grabbing'
                  : 'grab'
                : editingWalls
                  ? activeHandle
                    ? 'grabbing'
                    : hoverHandle
                      ? 'grab'
                      : 'crosshair'
                  : draggingPan
                    ? 'grabbing'
                    : 'grab',
            }}
          />

          {/* Zoom reset badge (mouse wheel zoom + drag pan) */}
          {!editingWalls && !aligningSat && (Math.abs(camZoom - 1) > 0.02 || Math.abs(camPan.dx) > 0.2 || Math.abs(camPan.dy) > 0.2) && (
            <div className="sat-nudge-pill" title="滚轮缩放、左键拖动平移、双击或点击复位">
              <span className="coach-num">{Math.round(camZoom * 100)}%</span>
              <button type="button" onClick={resetCamera} className="text-amber-400">
                复位视图
              </button>
            </div>
          )}

          {/* Drag-to-align Satellite Map Banner */}
          {aligningSat && (
            <div className="wall-trace-banner">
              <div className="flex flex-wrap items-center gap-2 text-neutral-200">
                <span>
                  按住鼠标直接拖动底图对齐 GPS 轨迹（全赛道弯道与工作台共用偏移 · 东{' '}
                  <b className="coach-num text-amber-300">
                    {satOffset.dxM >= 0 ? '+' : ''}
                    {satOffset.dxM.toFixed(1)}m
                  </b>{' '}
                  / 北{' '}
                  <b className="coach-num text-amber-300">
                    {satOffset.dyM >= 0 ? '+' : ''}
                    {satOffset.dyM.toFixed(1)}m
                  </b>
                  ）
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(satOffset.dxM !== 0 || satOffset.dyM !== 0) && (
                  <button type="button" onClick={resetSatOffset} className="text-rose-400">
                    归零
                  </button>
                )}
                <button type="button" className="is-primary" onClick={() => setAligningSat(false)}>
                  完成对齐
                </button>
              </div>
            </div>
          )}

          {/* Draggable Track Boundary Model Editor Banner */}
          {editingWalls && (
            <div className="wall-trace-banner">
              <div className="flex flex-wrap items-center gap-2 text-neutral-200">
                <span>
                  拖动 <b className="text-rose-400">红点(内侧)</b> / <b className="text-sky-400">蓝点(外侧)</b> 精修护栏（点线上插点 · 双击删点 · AI 线实时重算）
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDraftWalls(seedEditableWalls(true))}
                  title="重新从当前卫星图自动提取 10 个初始控制点"
                >
                  AI 重建初点
                </button>
                <button type="button" className="is-primary" onClick={commitWalls}>
                  保存赛道模型
                </button>
                {customWalls && (
                  <button type="button" onClick={clearCustomWalls} className="text-rose-400">
                    恢复自动
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    lockedViewportRef.current = null;
                    setActiveHandle(null);
                    setEditingWalls(false);
                  }}
                >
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
              onClick={() => {
                if (playing) {
                  setPlaying(false);
                } else {
                  setTimeSec(0);
                  setPlaying(true);
                }
              }}
              aria-label={playing ? '暂停走线动画' : '从头播放走线动画'}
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
                    onClick={() => {
                      setLapB(l.lapNumber);
                      setTimeSec(0);
                      setPlaying(false);
                    }}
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

      {/* Right Column: Tabbed AI Plan & White-Box Vehicle Dynamics Model */}
      <aside className="coach-advice-rail" aria-label="AI 提速方案与车辆动力学模型">
        <div className="coach-rail-tabs">
          <button
            type="button"
            aria-pressed={rightTab === 'plan'}
            onClick={() => setRightTab('plan')}
          >
            <Target size={12} />
            本弯提速方案
          </button>
          <button
            type="button"
            aria-pressed={rightTab === 'vehicle'}
            onClick={() => setRightTab('vehicle')}
          >
            <Cpu size={12} />
            车辆动力学模型
          </button>
        </div>

        {rightTab === 'plan' ? (
          <>
            <div className="coach-advice-hero">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-amber-400">
                  {corner.name} · 摩擦椭圆耦合求解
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
                  <small>纯改走线空间</small>
                  <strong
                    className={
                      (cornerDecomp?.lineGainSec ?? 0) >= 0.06 ? 'text-sky-300' : 'text-emerald-400'
                    }
                  >
                    {(cornerDecomp?.lineGainSec ?? 0) >= 0.05
                      ? `-${(cornerDecomp?.lineGainSec ?? 0).toFixed(2)}s`
                      : '走线已到位'}
                  </strong>
                </div>
                <div>
                  <small>操作与节奏空间</small>
                  <strong className="text-amber-300">
                    -{(cornerDecomp?.drivingGainSec ?? corner.physicsPotentialSec).toFixed(2)}s
                  </strong>
                </div>
              </div>
              {mode === 'ai' && liveRefPoint && (
                <div className="coach-friction-strip is-three">
                  <div>
                    <span>侧向抓地</span>
                    <b>{Math.round(liveRefPoint.latGripUsagePct)}%</b>
                    <i style={{ width: `${Math.min(100, liveRefPoint.latGripUsagePct)}%`, background: '#38bdf8' }} />
                  </div>
                  <div>
                    <span>重心转移</span>
                    <b>{Math.round(liveRefPoint.weightTransferPct)}%</b>
                    <i style={{ width: `${Math.min(100, liveRefPoint.weightTransferPct)}%`, background: '#a78bfa' }} />
                  </div>
                  <div>
                    <span>可用刹车</span>
                    <b>{Math.round(liveRefPoint.availBrakePct)}%</b>
                    <i style={{ width: `${Math.min(100, liveRefPoint.availBrakePct)}%`, background: '#f59e0b' }} />
                  </div>
                </div>
              )}
              <p className="text-xs leading-relaxed text-neutral-300">
                全圈连续 AI 圈速{' '}
                <b className="coach-num text-emerald-400">
                  {(fullLapLine?.lapTimeSec ?? session.physicsLimitLapTime).toFixed(3)}s
                </b>{' '}
                · 本弯对比 {lapDeltaSec >= 0 ? '+' : ''}
                {lapDeltaSec.toFixed(2)}s。{diag.summaryAction}
              </p>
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
                    最小半径 {diag.apex.targetRadiusM.toFixed(1)}m vs {diag.apex.refRadiusM.toFixed(1)}m · 最低速{' '}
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
          </>
        ) : (
          /* White-Box Vehicle Dynamics Parameters Identified Directly From Session Telemetry */
          <div className="coach-advice-block coach-actions-scroll space-y-3">
            <div className="coach-block-title">
              <Cpu size={13} className="text-sky-400" />
              本节实测 GGV 车辆模型（每节独立标定）
            </div>

            <div className="vm-grid">
              <div className="vm-card">
                <small>实测 PB / 同线 GGV</small>
                <strong>
                  {(
                    session.laps.find((l) => l.lapNumber === session.bestLapNumber)?.lapTime ?? 0
                  ).toFixed(2)}s → {(fullLapLine?.sameLineLapTimeSec ?? session.physicsLimitLapTime).toFixed(2)}s
                </strong>
              </div>
              <div className="vm-card">
                <small>全圈最优走线 GGV</small>
                <strong className="text-emerald-400">
                  {(fullLapLine?.lapTimeSec ?? session.physicsLimitLapTime).toFixed(2)}s（改线 -
                  {(fullLapLine?.totalLineGainSec ?? 0).toFixed(2)}s）
                </strong>
              </div>
              <div className="vm-card">
                <small>低速弯稳态抓地 (&lt;45)</small>
                <strong>{vm.lowSpeedLatGripG.toFixed(2)} g</strong>
              </div>
              <div className="vm-card">
                <small>高速弯稳态抓地 (≥45)</small>
                <strong>{vm.highSpeedLatGripG.toFixed(2)} g</strong>
              </div>
              <div className="vm-card">
                <small>纯直线稳态制动</small>
                <strong className="text-rose-400">{vm.pureBrakeLimitG.toFixed(2)} g</strong>
              </div>
              <div className="vm-card">
                <small>实测推重比 / 气动极速</small>
                <strong className="text-emerald-400">
                  {vm.effectivePowerWPerKg.toFixed(0)} W/kg · {vm.terminalSpeedKmh.toFixed(1)} km/h
                </strong>
              </div>
              <div className="vm-card">
                <small>出弯动力响应 / 硬轴拖滞</small>
                <strong className="text-amber-300">
                  τ={vm.powerPickupLagSec.toFixed(2)}s · {(vm.cornerScrubCoeff * 100).toFixed(1)}%
                </strong>
              </div>
              <div className="vm-card">
                <small>左弯 / 右弯稳态抓地</small>
                <strong>
                  {vm.leftLatGripG.toFixed(2)} / {vm.rightLatGripG.toFixed(2)} g
                </strong>
              </div>
              <div className="vm-card">
                <small>摩擦椭圆指数 (刹 / 加速)</small>
                <strong className="text-sky-300">
                  p = {vm.brakeEllipseExp.toFixed(2)} / {vm.tractionEllipseExp.toFixed(2)}
                </strong>
              </div>
              <div className="vm-card">
                <small>纵向载荷转移 (刹 / 油)</small>
                <strong>
                  {vm.brakeJerkLimitGps.toFixed(1)} / {vm.accelJerkLimitGps.toFixed(1)} g/s
                </strong>
              </div>
              <div className="vm-card">
                <small>横向重心转移上限</small>
                <strong className="text-violet-300">
                  {vm.lateralJerkLimitGps.toFixed(1)} g/s
                </strong>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="coach-block-title">直道实测单调加速曲线 a(v)</div>
              <div className="vm-accel-bars">
                {vm.accelCurve.map((bin) => (
                  <div key={bin.speedKmh} className="vm-accel-row">
                    <span>{Math.round(bin.speedKmh)} km/h</span>
                    <div className="vm-accel-track">
                      <i style={{ width: `${Math.min(100, (bin.maxLongG / maxAccelG) * 100)}%` }} />
                    </div>
                    <b>{bin.maxLongG.toFixed(2)} g</b>
                  </div>
                ))}
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-neutral-500">
              基于 TUMFTM GGV 外包络公式（0.3s 持续 P97）按本节原始数据独立标定，严格满足「全圈最优走线 ≤ 同线物理极限 ≤ 本场实测 PB」。
            </p>
          </div>
        )}
      </aside>
    </>
  );
}
