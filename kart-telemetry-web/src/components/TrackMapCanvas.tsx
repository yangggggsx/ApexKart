import { usePlotSize } from './usePlotSize';
import React, { useEffect, useRef, useState } from 'react';
import { AlignedPoint, CornerSegment, StartFinishLine } from '../telemetry/types';
import {
  drawSatelliteLayer,
  loadSatelliteOffset,
  subscribeSatelliteOffsetUpdates,
  subscribeTileUpdates,
  type SatelliteProvider,
} from '../telemetry/satelliteTiles';

export type TrackColorMode = 'speed' | 'delta' | 'pedal' | 'latg';

interface TrackMapCanvasProps {
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  startFinishLine: StartFinishLine;
  originLat?: number;
  originLon?: number;
  satelliteProvider?: SatelliteProvider;
  colorMode: TrackColorMode;
  activeS: number | null;
  focusedCornerId: string | null;
  isSettingGate: boolean;
  onSelectCorner: (cornerId: string | null) => void;
  onHoverS: (s: number | null) => void;
  onCustomGateSet: (p1: { x: number; y: number }, p2: { x: number; y: number }) => void;
}

function colorForPoint(p: AlignedPoint, mode: TrackColorMode, maxSpd: number): string {
  if (mode === 'speed') {
    const t = Math.max(0, Math.min(1, (p.targetSpeedKmh - 25) / Math.max(20, maxSpd - 25)));
    // Blue -> Cyan -> Emerald -> Amber -> Red
    const hue = 210 - t * 200;
    return `hsl(${hue}, 90%, 55%)`;
  }
  if (mode === 'delta') {
    // Compare speed diff as local instant gain/loss indicator
    const diff = p.speedDiffKmh;
    if (diff >= 1.0) return '#59bd96';
    if (diff <= -1.0) return '#e56864';
    return '#e6ad64';
  }
  if (mode === 'pedal') {
    if (p.targetState === 'braking') return '#e56864';
    if (p.targetState === 'coasting') return '#a598d1';
    if (p.targetState === 'scrub') return '#e6ad64';
    if (p.targetState === 'throttle') {
      return '#59bd96';
    }
    return '#94a3b8';
  }
  // latg
  const g = Math.min(1, Math.abs(p.targetLatG) / 1.3);
  const hue = 180 - g * 165;
  return `hsl(${hue}, 92%, 55%)`;
}

export const TrackMapCanvas: React.FC<TrackMapCanvasProps> = ({
  alignedPoints,
  corners,
  startFinishLine,
  originLat,
  originLon,
  satelliteProvider = 'none',
  colorMode,
  activeS,
  focusedCornerId,
  isSettingGate,
  onSelectCorner,
  onHoverS,
  onCustomGateSet,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { w, h } = usePlotSize(containerRef);
  const [gateClick1, setGateClick1] = useState<{ x: number; y: number } | null>(null);
  const [tileTick, setTileTick] = useState(0);
  const turnLabels = useRef<{ x: number; y: number; id: string }[]>([]);

  useEffect(() => {
    if (satelliteProvider === 'none') return;
    const unsubTiles = subscribeTileUpdates(() => setTileTick((t) => t + 1));
    const unsubOffset = subscribeSatelliteOffsetUpdates(() => setTileTick((t) => t + 1));
    return () => {
      unsubTiles();
      unsubOffset();
    };
  }, [satelliteProvider]);
  const transformRef = useRef<{
    scale: number;
    cx: number;
    cy: number;
    width: number;
    height: number;
  }>({ scale: 1, cx: 0, cy: 0, width: 400, height: 300 });

  useEffect(() => {
    if (!isSettingGate) setGateClick1(null);
  }, [isSettingGate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || alignedPoints.length === 0) return;

    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const style = getComputedStyle(canvas);
    const numbers = style.getPropertyValue('--data').trim() || style.fontFamily;

    // Determine bounding box (full track or focused corner)
    const focused = focusedCornerId ? corners.find((c) => c.id === focusedCornerId) : null;
    const viewPts = focused
      ? alignedPoints.filter((p) => p.s >= focused.entryS - 18 && p.s <= focused.exitS + 18)
      : alignedPoints;
    const ptsForBounds = viewPts.length > 5 ? viewPts : alignedPoints;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of ptsForBounds) {
      minX = Math.min(minX, p.refX, p.targetX);
      maxX = Math.max(maxX, p.refX, p.targetX);
      minY = Math.min(minY, p.refY, p.targetY);
      maxY = Math.max(maxY, p.refY, p.targetY);
    }

    const pad = w < 385 ? 26 : 33;
    const spanX = Math.max(10, maxX - minX);
    const spanY = Math.max(10, maxY - minY);
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    transformRef.current = { scale, cx, cy, width: w, height: h };

    const toScreen = (wx: number, wy: number) => ({
      sx: w * 0.5 + (wx - cx) * scale,
      sy: h * 0.5 - (wy - cy) * scale,
    });
    const screenToWorld = (sx: number, sy: number) => ({
      wx: cx + (sx - w * 0.5) / scale,
      wy: cy - (sy - h * 0.5) / scale,
    });

    let satDrawn = 0;
    if (
      satelliteProvider !== 'none' &&
      originLat !== undefined &&
      originLon !== undefined
    ) {
      const res = drawSatelliteLayer({
        ctx,
        w,
        h,
        originLat,
        originLon,
        provider: satelliteProvider,
        offset: loadSatelliteOffset(originLat, originLon),
        toScreen,
        screenToWorld,
        metersPerPx: 1 / Math.max(0.1, scale),
        dimAlpha: 0.34,
      });
      satDrawn = res.drawn;
    }

    ctx.fillStyle = '#929eaf';
    ctx.textAlign = 'center';
    ctx.font = '600 11px ' + numbers;
    ctx.fillText('N', w - 18, 17);
    ctx.beginPath();
    ctx.moveTo(w - 18, 21);
    ctx.lineTo(w - 13, 34);
    ctx.lineTo(w - 18, 31);
    ctx.lineTo(w - 23, 34);
    ctx.closePath();
    ctx.fill();
    // Track asphalt ribbon under reference line (hidden when real satellite map is visible)
    const road = focused ? Math.max(14, Math.min(48, scale * 6)) : w < 385 ? 8 : 11;
    if (!satDrawn) {
      ctx.beginPath();
      alignedPoints.forEach((p, i) => {
        const { sx, sy } = toScreen(p.refX, p.refY);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#51545a';
      ctx.lineWidth = road;
      ctx.stroke();
      ctx.strokeStyle = '#2b2d31';
      ctx.lineWidth = road - 2;
      ctx.stroke();
    }
    // Reference racing line (dashed cyan-slate)
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    alignedPoints.forEach((p, i) => {
      const { sx, sy } = toScreen(p.refX, p.refY);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.strokeStyle = 'rgba(124, 185, 236, 0.85)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Target lap colored trace
    const maxSpd = Math.max(...alignedPoints.map((p) => p.targetSpeedKmh), 60);
    ctx.lineWidth = focused ? 4 : w < 385 ? 3.1 : 3.8;
    ctx.lineCap = 'round';
    for (let i = 1; i < alignedPoints.length; i++) {
      const a = alignedPoints[i - 1];
      const b = alignedPoints[i];
      const sa = toScreen(a.targetX, a.targetY);
      const sb = toScreen(b.targetX, b.targetY);
      ctx.beginPath();
      ctx.moveTo(sa.sx, sa.sy);
      ctx.lineTo(sb.sx, sb.sy);
      ctx.strokeStyle = colorForPoint(b, colorMode, maxSpd);
      ctx.stroke();
    }

    // Chequered start line, perpendicular to the driving direction.
    const g1 = toScreen(startFinishLine.p1.x, startFinishLine.p1.y),
      g2 = toScreen(startFinishLine.p2.x, startFinishLine.p2.y);
    const gc = toScreen(startFinishLine.center.x, startFinishLine.center.y);
    const gateLength = Math.min(Math.hypot(g1.sx - g2.sx, g1.sy - g2.sy), road + 9);
    ctx.save();
    ctx.translate(gc.sx, gc.sy);
    ctx.rotate(Math.atan2(g2.sy - g1.sy, g2.sx - g1.sx));
    const cell = gateLength / 8;
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 2; j++) {
        ctx.fillStyle = (i + j) % 2 ? '#fff' : '#11151b';
        ctx.fillRect((i - 4) * cell, (j - 1) * cell, cell + 0.1, cell + 0.1);
      }
    ctx.restore();
    ctx.fillStyle = '#e4e8f1';
    ctx.font = '600 11px ' + numbers;
    ctx.fillText('S/F', gc.sx, gc.sy - gateLength / 2 - 5);
    ctx.save();
    ctx.translate(gc.sx, gc.sy);
    ctx.rotate(Math.atan2(-startFinishLine.direction.dy, startFinishLine.direction.dx));
    ctx.beginPath();
    ctx.moveTo(12, -5);
    ctx.lineTo(20, 0);
    ctx.lineTo(12, 5);
    ctx.lineTo(14, 0);
    ctx.closePath();
    ctx.fillStyle = 'white';
    ctx.fill();
    ctx.restore();
    // Keep the driving trace visible under each corner label. Pick the clearest
    // nearby position, including on hairpins and when a sector is magnified.
    turnLabels.current = [];
    const stride = Math.max(1, Math.ceil(ptsForBounds.length / 500));
    const obstacles = ptsForBounds
      .filter((_, i) => i % stride === 0)
      .map((p) => toScreen(p.targetX, p.targetY));
    obstacles.push(gc, { sx: w - 18, sy: 24 }, { sx: 32, sy: h - 18 });
    ctx.font = '600 12px ' + numbers;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of corners) {
      const apex = alignedPoints.find((p) => p.s >= c.apexS);
      if (!apex) continue;
      const { sx, sy } = toScreen(apex.targetX, apex.targetY);
      if (sx < 0 || sx > w || sy < 0 || sy > h) continue;
      const radius = focused ? road / 2 + 15 : w < 385 ? 18 : 21;
      const nearby = obstacles.filter(
        (p) => Math.abs(sx - p.sx) <= 2 * radius && Math.abs(sy - p.sy) <= 2 * radius,
      );
      const outward = Math.atan2(sy - h / 2, sx - w / 2);
      let best = -Infinity,
        lx = sx,
        ly = sy;
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6,
          x = sx + Math.cos(a) * radius,
          y = sy + Math.sin(a) * radius;
        if (x < 14 || x > w - 14 || y < 8 || y > h - 8) continue;
        let score = radius;
        for (const p of nearby) score = Math.min(score, Math.hypot(p.sx - x, p.sy - y));
        for (const p of turnLabels.current)
          score = Math.min(score, Math.hypot(p.x - x, p.y - y) - 15);
        score += Math.cos(a - outward) * 3;
        if (score > best) {
          best = score;
          lx = x;
          ly = y;
        }
      }
      turnLabels.current.push({ x: lx, y: ly, id: c.id });
      const highlight = c.id === focusedCornerId;
      ctx.strokeStyle = '#151619';
      ctx.lineWidth = 3;
      ctx.strokeText(c.id, lx, ly);
      ctx.fillStyle = highlight ? '#f4bc70' : '#d7d9de';
      ctx.fillText(c.id, lx, ly);
    }
    // Active synchronized kart cursors
    if (activeS !== null) {
      const pt =
        alignedPoints.find((p) => p.s >= activeS) || alignedPoints[alignedPoints.length - 1];
      const refScreen = toScreen(pt.refX, pt.refY);
      const tgtScreen = toScreen(pt.targetX, pt.targetY);

      // Reference kart dot (cyan)
      ctx.beginPath();
      ctx.arc(refScreen.sx, refScreen.sy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#7cb9ec';
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Target kart dot (amber)
      ctx.beginPath();
      ctx.arc(tgtScreen.sx, tgtScreen.sy, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#efb164';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Pending custom gate first click marker
    if (gateClick1) {
      const p = toScreen(gateClick1.x, gateClick1.y);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }

    // Scale bar bottom-left
    const barM = focused ? (scale > 9 ? 5 : 10) : scale < 0.6 ? 100 : 25;
    const barPx = barM * scale;
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, h - 16);
    ctx.lineTo(14 + barPx, h - 16);
    ctx.stroke();
    ctx.fillStyle = 'rgba(226, 232, 240, 0.75)';
    ctx.font = '500 11px ' + numbers;
    ctx.textAlign = 'left';
    ctx.fillText(`${barM}m`, 14, h - 22);
  }, [
    w,
    h,
    alignedPoints,
    corners,
    startFinishLine,
    colorMode,
    activeS,
    focusedCornerId,
    gateClick1,
    originLat,
    originLon,
    satelliteProvider,
    tileTick,
  ]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { scale, cx, cy, width, height } = transformRef.current;
    return {
      wx: cx + (sx - width * 0.5) / scale,
      wy: cy - (sy - height * 0.5) / scale,
      sx,
      sy,
    };
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = screenToWorld(e.clientX, e.clientY);
    if (!pt) return;

    if (isSettingGate) {
      if (!gateClick1) {
        setGateClick1({ x: pt.wx, y: pt.wy });
      } else {
        onCustomGateSet(gateClick1, { x: pt.wx, y: pt.wy });
        setGateClick1(null);
      }
      return;
    }

    const label = turnLabels.current.find((p) => Math.hypot(p.x - pt.sx, p.y - pt.sy) < 13);
    if (label) {
      onSelectCorner(focusedCornerId === label.id ? null : label.id);
      return;
    }
    // A click directly on the apex also selects the turn.
    const { scale, cx, cy, width, height } = transformRef.current;
    for (const c of corners) {
      const apexPt = alignedPoints.find((p) => p.s >= c.apexS);
      if (!apexPt) continue;
      const csx = width * 0.5 + (apexPt.refX - cx) * scale;
      const csy = height * 0.5 - (apexPt.refY - cy) * scale;
      if (Math.hypot(pt.sx - csx, pt.sy - csy) < 16) {
        onSelectCorner(focusedCornerId === c.id ? null : c.id);
        return;
      }
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isSettingGate || alignedPoints.length === 0) return;
    const pt = screenToWorld(e.clientX, e.clientY);
    if (!pt) return;
    const label = turnLabels.current.find((p) => Math.hypot(p.x - pt.sx, p.y - pt.sy) < 13);
    const turn = label && corners.find((c) => c.id === label.id);
    if (turn) {
      onHoverS(turn.apexS);
      return;
    }
    let bestS: number | null = null;
    let bestD = Infinity;
    for (let i = 0; i < alignedPoints.length; i += 2) {
      const p = alignedPoints[i];
      const d = Math.hypot(p.targetX - pt.wx, p.targetY - pt.wy);
      if (d < bestD) {
        bestD = d;
        bestS = p.s;
      }
    }
    onHoverS(bestD < 18 ? bestS : null);
  };

  return (
    <div ref={containerRef} className="relative h-full w-full select-none">
      <canvas
        ref={canvasRef}
        aria-label="赛道路线与弯道"
        onClick={handleClick}
        onPointerMove={handleMouseMove}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') onHoverS(null);
        }}
        className={`h-full w-full rounded-lg ${isSettingGate ? 'cursor-crosshair' : 'cursor-pointer'}`}
      />
      {isSettingGate && (
        <div className="pointer-events-none absolute top-3 left-3 rounded-md bg-amber-500/90 px-2.5 py-1 text-xs font-semibold text-slate-950 shadow">
          {gateClick1 ? '请点击起终点线第 2 个端点' : '请点击起终点线第 1 个端点（横跨赛道）'}
        </div>
      )}
    </div>
  );
};
