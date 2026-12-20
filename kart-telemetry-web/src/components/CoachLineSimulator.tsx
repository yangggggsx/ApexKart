import {
  useEffect,
  useMemo,
  useRef,
  useState,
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
  loadSatelliteOffset,
  loadSatelliteProvider,
  saveSatelliteOffset,
  saveSatelliteProvider,
  subscribeSatelliteOffsetUpdates,
  subscribeTileUpdates,
  type SatelliteOffset,
  type SatelliteProvider,
} from '../telemetry/satelliteTiles';
import { SIM_LAP_NUMBER, type CornerSegment, type SessionAnalytics } from '../telemetry/types';
import { usePlotSize } from './usePlotSize';

export type CompareMode = 'multi' | 'ai';
type RightTab = 'plan' | 'vehicle';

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
) {
  const { spine } = analysis;
  const projectPt = (i: number, offM: number) => {
    const sp = spine[i];
    return {
      x: sp.x + sp.nx * offM,
      y: sp.y + sp.ny * offM,
    };
  };

  const leftEdge = spine.map((sp, i) => projectPt(i, sp.leftEdgeOff));
  const rightEdge = spine.map((sp, i) => projectPt(i, sp.rightEdgeOff));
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
  const padX = 46 * scaleUi;
  const topSpace = 18 * scaleUi;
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
  aligningSat: boolean,
  timeSec: number,
  camZoom = 1,
  camPan: { dx: number; dy: number } = { dx: 0, dy: 0 },
  requireCors = false,
): CanvasViewport {
  const scaleUi = Math.max(0.76, Math.min(1.15, Math.min(w / 820, h / 500)));
  const vp = computeViewport(w, h, vis.bounds, camZoom, camPan);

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
        dimAlpha: aligningSat ? 0.14 : 0.3,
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
  // Pure dark-grid coordinate fallback only (no artificial dashed boundary lines over satellite imagery)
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
  }

  // Optional all real session laps overlay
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

  // Shaded separation ribbon between benchmark & target line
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
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.fill();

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
        : `${c.name} 几乎一致`;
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

  // Clean Bottom HUD strip (speeds + live lateral/distance gap; right corner reserved for Reset View control)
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
    Math.abs(liveGapM) >= 0.22
      ? `当前横向差：${liveGapM > 0 ? '偏内' : '偏外'} ${Math.abs(liveGapM).toFixed(1)} m`
      : '当前位置走线几乎一致',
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

  return vp;
}

/**
 * Translates instantaneous vehicle dynamics states into plain, driver-friendly Chinese explanations.
 */
function describeLiveDynamics(pt: DisplayPoint) {
  const lat = Math.round(pt.latGripUsagePct);
  const wt = Math.round(pt.weightTransferPct);
  const brk = Math.round(pt.availBrakePct);

  const gripText =
    lat >= 82
      ? `已接近轮胎侧滑极限，转向抓地吃紧，此时需平顺松刹避免推头`
      : lat >= 45
        ? `处于中段过弯受力，轮胎仍有余量兼顾小幅控速与修方向`
        : `侧向负载较轻，轮胎抓地可充分用于直线重刹或全油加速`;

  const weightText =
    wt >= 55
      ? `车身重心正在快速左右切换，方向输入要柔和防止后轮突甩`
      : wt >= 25
        ? `重心正在平稳过渡，车身姿态可控，可顺势衔接油门或刹车`
        : `车身姿态稳定，几乎没有剧烈侧倾摆动`;

  const brakeText =
    brk >= 70
      ? `纵向抓地余量充足，适合全力重刹减速`
      : brk >= 30
        ? `仅剩循迹轻带刹车空间，随转向加深需逐步抬脚释放刹车`
        : `轮胎几乎全被转向占用，此时重刹极易抱死或推头`;

  return [
    { label: '横向抓地', level: lat >= 82 ? '极高' : lat >= 45 ? '中等' : '宽松', color: '#38bdf8', text: gripText },
    { label: '重心转移', level: wt >= 55 ? '剧烈' : wt >= 25 ? '过渡' : '平稳', color: '#a78bfa', text: weightText },
    { label: '刹车余量', level: brk >= 70 ? '充足' : brk >= 30 ? '循迹' : '极低', color: '#f59e0b', text: brakeText },
  ];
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
      title: `当前走线基本到位（改线空间仅 ${lineGain.toFixed(2)}s）`,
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
      detail: `当前弯弧偏急${lineGain >= 0.05 ? `，向内贴实路肩拉大过弯半径可赚 -${lineGain.toFixed(2)}s` : '，贴实弯心可提高过弯带速'}。`,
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
      title: `走线与 ${refName} 几乎一致（最大差 ${diag.maxSepM.toFixed(1)}m）`,
      detail: '路线方向已经很稳，本弯提速重点放在循迹刹车释放与弯心带速。',
    });
  }

  const minGap = refLap.minSpeedKmh - targetLap.minSpeedKmh;
  const idealMinGap = corner.idealMinSpeedKmh - targetLap.minSpeedKmh;
  if (corner.targetCoastingSeconds >= 0.28) {
    actions.push({
      tag: '消除滑行',
      title: `减少弯中 ${corner.targetCoastingSeconds.toFixed(2)} s 空油滑行`,
      detail: '松刹到开油之间空窗过长，随转向平滑抬刹、尽早衔接油门。',
    });
  } else if (minGap >= 1.0) {
    actions.push({
      tag: '弯心带速',
      title: `弯心多带 +${minGap.toFixed(1)} km/h（目标 ${refLap.minSpeedKmh.toFixed(1)}）`,
      detail: isAiMode
        ? `在实测轮胎抓地极限下，本弯弯心完全可以带入更高速度。`
        : `${refName} 在同一弯已实测跑出 ${refLap.minSpeedKmh.toFixed(1)} km/h，减少入弯过度减速即可追回。`,
    });
  } else if (idealMinGap >= 1.8) {
    actions.push({
      tag: '抓地潜力',
      title: `弯心还可多带 +${idealMinGap.toFixed(1)} km/h`,
      detail: `当前弯中横向抓地仍有明显余量，可更早抬刹把速度带进弯心。`,
    });
  } else {
    actions.push({
      tag: '循迹节奏',
      title: `稳住 ${targetLap.minSpeedKmh.toFixed(1)} km/h 顺滑过弯`,
      detail: '减少弯中二次修方向，把轮胎抓地平滑过渡到出弯牵引。',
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
        ? '尽早摆正车头全油，出弯每多 1–2 km/h 会一路累积到下段直道。'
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
    return nxt.entryS - corner.exitS <= 110 ? nxt : null;
  }, [session.corners, corner]);

  const linkedNextCorner = linkNext ? nextCorner : null;

  useEffect(() => {
    setAligningSat(false);
    setLinkNext(false);
    setCamZoom(1);
    setCamPan({ dx: 0, dy: 0 });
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

  // Single unified full-lap GPS-envelope ODE solution shared with Workbench
  const fullLapLine = session.fullLapLine;

  const analysis = useMemo(
    () =>
      buildCornerLineAnalysis(
        session,
        corner,
        trackWidthM,
        null,
        fullLapLine,
        linkedNextCorner,
      ),
    [session, corner, trackWidthM, fullLapLine, linkedNextCorner],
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
    return buildVisualGeometry(analysis, refLine, targetLine);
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
  }, [analysis?.corner.id]);

  // Playback loop
  useEffect(() => {
    if (!playing || !vis || aligningSat) return;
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
  }, [playing, rate, vis, aligningSat]);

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
      aligningSat,
      Math.min(vis.duration, timeSec),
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
    aligningSat,
    timeSec,
    wrapW,
    wrapH,
    tileTick,
    camZoom,
    camPan,
  ]);

  const toggleSatAlignMode = () => {
    if (aligningSat) {
      setAligningSat(false);
      return;
    }
    setPlaying(false);
    if (satProvider === 'none') {
      setSatProvider('esri');
      saveSatelliteProvider(session.originLat, session.originLon, 'esri');
    }
    setAligningSat(true);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (aligningSat) {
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
    e.currentTarget.setPointerCapture(e.pointerId);
    dragPanRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPan: { ...camPan },
      scale: Math.max(0.1, vp.scale),
    };
    setDraggingPan(true);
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
    if (dragPanRef.current) {
      const drag = dragPanRef.current;
      setCamPan({
        dx: drag.startPan.dx - (e.clientX - drag.startClientX) / drag.scale,
        dy: drag.startPan.dy + (e.clientY - drag.startClientY) / drag.scale,
      });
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
    }
  };

  const handleDoubleClick = () => {
    if (aligningSat) return;
    resetCamera();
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
          false,
          simT,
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

  const lineGainSec = cornerDecomp?.lineGainSec ?? 0;
  const driveGainSec = cornerDecomp?.drivingGainSec ?? corner.physicsPotentialSec;
  const minSpdGap = Math.max(
    refLine.minSpeedKmh - targetLine.minSpeedKmh,
    corner.idealMinSpeedKmh - targetLine.minSpeedKmh,
  );
  const lineVerdict =
    lineGainSec < 0.05
      ? { text: '走线基本到位', tone: 'text-emerald-400' }
      : { text: `走线可优化（-${lineGainSec.toFixed(2)}s）`, tone: 'text-sky-300' };
  const paceVerdict =
    minSpdGap >= 1.2
      ? { text: `弯中速度可提升 +${minSpdGap.toFixed(1)} km/h`, tone: 'text-amber-300' }
      : driveGainSec >= 0.06
        ? { text: `过弯节奏可追 -${driveGainSec.toFixed(2)}s`, tone: 'text-amber-300' }
        : { text: '弯速已接近极限', tone: 'text-emerald-400' };

  const liveDyn = liveRefPoint && mode === 'ai' ? describeLiveDynamics(liveRefPoint) : null;
  const vm = session.vehicleModel;
  const maxAccelG = Math.max(0.25, ...vm.accelCurve.map((c) => c.maxLongG));
  const isViewMoved =
    Math.abs(camZoom - 1) > 0.02 || Math.abs(camPan.dx) > 0.2 || Math.abs(camPan.dy) > 0.2;

  return (
    <>
      {/* Center Column: Real Satellite + Multi-Lap & AI Line Canvas */}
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
            <label className="coach-inline-ctl" title="切换卫星参考底图或纯黑坐标背景">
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
                : draggingPan
                  ? 'grabbing'
                  : 'grab',
            }}
          />

          {/* Reset View control placed at bottom-right inside HUD strip (replacing old scale bar) */}
          {!aligningSat && isViewMoved && (
            <div className="sim-zoom-reset" title="滚轮缩放、左键拖动平移、双击或点击复位">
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
                  按住鼠标直接拖动底图对齐 GPS 轨迹（全赛道与工作台共用偏移 · 东{' '}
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
                  {corner.name} · AI 总结
                </span>
                {onExportNote && (
                  <button className="coach-mini-btn" onClick={onExportNote} title="导出本弯训练单">
                    <Download size={12} />
                    训练单
                  </button>
                )}
              </div>

              {/* Concise 2-Point Highlighted AI Summary */}
              <div className="coach-ai-summary">
                <div className="coach-ai-headline">
                  <strong className={lineVerdict.tone}>{lineVerdict.text}</strong>
                  <span className="text-neutral-600">·</span>
                  <strong className={paceVerdict.tone}>{paceVerdict.text}</strong>
                </div>
                <p className="text-xs leading-relaxed text-neutral-300">{diag.summaryAction}</p>
              </div>

              {/* Plain-language real-time dynamics readout (replaces cryptic % bars & canvas HUD stats) */}
              {liveDyn && (
                <div className="coach-live-dyn">
                  {liveDyn.map((item) => (
                    <div key={item.label} className="coach-live-dyn-row">
                      <span className="coach-live-dyn-tag" style={{ color: item.color }}>
                        {item.label}·{item.level}
                      </span>
                      <p>{item.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="coach-advice-block">
              <div className="coach-block-title">
                三段实测对比（L{targetLine.lapNumber} vs {mode === 'ai' ? 'AI 赛车线' : `L${refLine.lapNumber}`}）
              </div>
              <div className="coach-phase-list">
                {(
                  [
                    { label: '入弯 Entry', phase: diag.entry },
                    { label: '弯心 Apex', phase: diag.apex },
                    { label: '出弯 Exit', phase: diag.exit },
                  ] as const
                ).map(({ label, phase }) => (
                  <div key={label} className="coach-phase-row">
                    <div className="coach-phase-row-top">
                      <span>{label}</span>
                      <b className={Math.abs(phase.deltaInsideM) >= 0.35 ? 'text-sky-300' : 'text-neutral-200'}>
                        {Math.abs(phase.deltaInsideM) >= 0.22
                          ? `${phase.deltaInsideM > 0 ? '偏内' : '偏外'} ${Math.abs(phase.deltaInsideM).toFixed(1)}m`
                          : '几乎一致'}
                      </b>
                      <em className={phase.speedDiffKmh >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {phase.speedDiffKmh >= 0 ? '+' : ''}
                        {phase.speedDiffKmh.toFixed(1)} km/h
                      </em>
                    </div>
                  </div>
                ))}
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
              基于 TUMFTM GGV 外包络公式按本节原始数据独立标定，严格满足「全圈最优走线 ≤ 同线物理极限 ≤ 本场实测 PB」。
            </p>
          </div>
        )}
      </aside>
    </>
  );
}
