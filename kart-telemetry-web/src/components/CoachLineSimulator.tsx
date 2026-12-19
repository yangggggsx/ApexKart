import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import type { AlignedPoint, CornerSegment, SessionAnalytics } from '../telemetry/types';

type Mode = 'ideal' | 'ref';

type Props = {
  session: SessionAnalytics;
  corner: CornerSegment;
};

type SamplePoint = {
  s: number;
  x: number;
  y: number;
  speed: number;
  throttle: number;
  brake: number;
  longG: number;
  latG: number;
  lateralOffsetM: number;
  state: AlignedPoint['targetState'];
  t: number;
};

function interpolateByTime(series: SamplePoint[], t: number): SamplePoint {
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
    s: a.s + (b.s - a.s) * u,
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    speed: a.speed + (b.speed - a.speed) * u,
    throttle: a.throttle + (b.throttle - a.throttle) * u,
    brake: a.brake + (b.brake - a.brake) * u,
    longG: a.longG + (b.longG - a.longG) * u,
    latG: a.latG + (b.latG - a.latG) * u,
    lateralOffsetM: a.lateralOffsetM + (b.lateralOffsetM - a.lateralOffsetM) * u,
    state: u < 0.5 ? a.state : b.state,
    t,
  };
}

function buildCornerSimData(session: SessionAnalytics, corner: CornerSegment, mode: Mode) {
  const maxS = session.alignedPoints.at(-1)?.s ?? 0;
  const startS = Math.max(0, corner.entryS - 22);
  const endS = Math.min(maxS, corner.exitS + 24);
  const slice = session.alignedPoints.filter((p) => p.s >= startS && p.s <= endS);
  if (slice.length < 4) return null;

  const t0Target = slice[0].targetTime;
  const t0Ghost = mode === 'ideal' ? slice[0].idealTime : slice[0].refTime;

  // Build synchronized time-indexed paths starting from t = 0 at startS
  const targetSeries: SamplePoint[] = slice.map((p) => ({
    s: p.s,
    x: p.targetX,
    y: p.targetY,
    speed: p.targetSpeedKmh,
    throttle: p.targetThrottle,
    brake: p.targetBrake,
    longG: p.targetLongG,
    latG: p.targetLatG,
    lateralOffsetM: p.lateralOffsetM,
    state: p.targetState,
    t: Math.max(0, p.targetTime - t0Target),
  }));

  const ghostSeries: SamplePoint[] = slice.map((p) => {
    const speed = mode === 'ideal' ? p.idealSpeedKmh : p.refSpeedKmh;
    const rawT = (mode === 'ideal' ? p.idealTime : p.refTime) - t0Ghost;
    return {
      s: p.s,
      x: p.refX,
      y: p.refY,
      speed,
      throttle: mode === 'ideal' ? (p.idealSpeedKmh > p.refSpeedKmh + 1 ? 100 : p.refThrottle) : p.refThrottle,
      brake: p.refBrake,
      longG: p.refLongG,
      latG: p.refLatG,
      lateralOffsetM: 0,
      state: p.refState,
      t: Math.max(0, rawT),
    };
  });

  // Ensure monotonic times
  for (let i = 1; i < targetSeries.length; i++) {
    if (targetSeries[i].t <= targetSeries[i - 1].t) targetSeries[i].t = targetSeries[i - 1].t + 0.001;
    if (ghostSeries[i].t <= ghostSeries[i - 1].t) ghostSeries[i].t = ghostSeries[i - 1].t + 0.001;
  }

  const targetDur = targetSeries[targetSeries.length - 1].t;
  const ghostDur = ghostSeries[ghostSeries.length - 1].t;
  const duration = Math.max(targetDur, ghostDur, 0.5);

  // Locate apex point and peak geometric line-separation point inside the corner
  const apexPt = ghostSeries.reduce((best, p) =>
    Math.abs(p.s - corner.apexS) < Math.abs(best.s - corner.apexS) ? p : best,
  );
  let maxSepIdx = -1;
  let maxSepM = 0;
  for (let i = 0; i < targetSeries.length; i++) {
    const p = targetSeries[i];
    if (p.s < corner.entryS - 4 || p.s > corner.exitS + 4) continue;
    const sep = Math.hypot(p.x - ghostSeries[i].x, p.y - ghostSeries[i].y);
    if (sep > maxSepM) {
      maxSepM = sep;
      maxSepIdx = i;
    }
  }

  // Compute bounding box
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of slice) {
    minX = Math.min(minX, p.refX, p.targetX);
    maxX = Math.max(maxX, p.refX, p.targetX);
    minY = Math.min(minY, p.refY, p.targetY);
    maxY = Math.max(maxY, p.refY, p.targetY);
  }

  return {
    slice,
    targetSeries,
    ghostSeries,
    duration,
    targetDur,
    ghostDur,
    apexPt,
    maxSepIdx,
    maxSepM,
    bounds: { minX, maxX, minY, maxY },
  };
}

function renderSimulatorFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sim: NonNullable<ReturnType<typeof buildCornerSimData>>,
  corner: CornerSegment,
  mode: Mode,
  timeSec: number,
) {
  const scaleUi = w / 960;
  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0b1019');
  bg.addColorStop(1, '#070a10');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
  ctx.lineWidth = 1;
  const step = 48 * scaleUi;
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

  // World -> Screen mapping (reserve bottom 110px*scaleUi for HUD & top 58px*scaleUi for title)
  const padX = 64 * scaleUi;
  const topSpace = 62 * scaleUi;
  const bottomSpace = 114 * scaleUi;
  const drawW = Math.max(100, w - padX * 2);
  const drawH = Math.max(100, h - topSpace - bottomSpace);
  const spanX = Math.max(12, sim.bounds.maxX - sim.bounds.minX);
  const spanY = Math.max(12, sim.bounds.maxY - sim.bounds.minY);
  const scale = Math.min(drawW / spanX, drawH / spanY);
  const cx = (sim.bounds.minX + sim.bounds.maxX) * 0.5;
  const cy = (sim.bounds.minY + sim.bounds.maxY) * 0.5;
  const centerScreenY = topSpace + drawH * 0.5;

  const toScreen = (wx: number, wy: number) => ({
    sx: w * 0.5 + (wx - cx) * scale,
    sy: centerScreenY - (wy - cy) * scale,
  });

  // Track asphalt corridor (width ~ 8.5m kart track)
  const roadPx = Math.max(24 * scaleUi, Math.min(82 * scaleUi, scale * 8.5));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Outer kerb border
  ctx.beginPath();
  sim.ghostSeries.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = roadPx + 4 * scaleUi;
  ctx.stroke();

  // Asphalt fill
  ctx.strokeStyle = '#181e29';
  ctx.lineWidth = roadPx;
  ctx.stroke();

  // Faint centerline dash
  ctx.save();
  ctx.setLineDash([8 * scaleUi, 10 * scaleUi]);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1.5 * scaleUi;
  ctx.stroke();
  ctx.restore();

  // Shade the geometric ribbon between the two racing lines so path differences jump out
  ctx.beginPath();
  sim.ghostSeries.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  for (let i = sim.targetSeries.length - 1; i >= 0; i--) {
    const pt = toScreen(sim.targetSeries[i].x, sim.targetSeries[i].y);
    ctx.lineTo(pt.sx, pt.sy);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.fill();

  // Ghost ideal/benchmark line (emerald green)
  ctx.beginPath();
  sim.ghostSeries.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.88)';
  ctx.lineWidth = 3.2 * scaleUi;
  ctx.stroke();

  // Target actual line (amber)
  ctx.beginPath();
  sim.targetSeries.forEach((p, i) => {
    const pt = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  });
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.88)';
  ctx.lineWidth = 2.8 * scaleUi;
  ctx.stroke();

  // Apex marker
  const ap = toScreen(sim.apexPt.x, sim.apexPt.y);
  ctx.beginPath();
  ctx.arc(ap.sx, ap.sy, 5 * scaleUi, 0, Math.PI * 2);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();
  ctx.font = `600 ${Math.round(11 * scaleUi)}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.fillStyle = '#7dd3fc';
  ctx.textAlign = 'center';
  ctx.fillText('弯心 APEX', ap.sx, ap.sy - 12 * scaleUi);

  // Highlight largest geometric racing-line separation inside the corner
  if (sim.maxSepIdx >= 0 && sim.maxSepM >= 0.35) {
    const pT = toScreen(sim.targetSeries[sim.maxSepIdx].x, sim.targetSeries[sim.maxSepIdx].y);
    const pG = toScreen(sim.ghostSeries[sim.maxSepIdx].x, sim.ghostSeries[sim.maxSepIdx].y);
    ctx.save();
    ctx.setLineDash([4 * scaleUi, 3 * scaleUi]);
    ctx.beginPath();
    ctx.moveTo(pG.sx, pG.sy);
    ctx.lineTo(pT.sx, pT.sy);
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2 * scaleUi;
    ctx.stroke();
    ctx.restore();
    const midX = (pG.sx + pT.sx) * 0.5;
    const midY = (pG.sy + pT.sy) * 0.5;
    const off = sim.targetSeries[sim.maxSepIdx].lateralOffsetM;
    const dir = off >= 0 ? '偏左' : '偏右';
    ctx.font = `600 ${Math.round(10.5 * scaleUi)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = '#fda4af';
    ctx.textAlign = 'center';
    ctx.fillText(`走线最大差 ${dir} ${sim.maxSepM.toFixed(1)}m`, midX, midY + 16 * scaleUi);
  }

  // Interpolate both karts at current elapsed simulation time
  const curTarget = interpolateByTime(sim.targetSeries, timeSec);
  const curGhost = interpolateByTime(sim.ghostSeries, timeSec);

  const drawKart = (
    series: SamplePoint[],
    cur: SamplePoint,
    fill: string,
    glow: string,
    label: string,
    labelOffset: number,
  ) => {
    const p = toScreen(cur.x, cur.y);
    // Compute heading tangent
    const next = interpolateByTime(series, cur.t + 0.08);
    const pNext = toScreen(next.x, next.y);
    const angle =
      Math.hypot(pNext.sx - p.sx, pNext.sy - p.sy) > 0.2
        ? Math.atan2(pNext.sy - p.sy, pNext.sx - p.sx)
        : 0;

    // Halo glow
    ctx.save();
    ctx.translate(p.sx, p.sy);
    ctx.rotate(angle);
    ctx.shadowColor = glow;
    ctx.shadowBlur = 16 * scaleUi;
    ctx.fillStyle = fill;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * scaleUi;
    const kw = 20 * scaleUi;
    const kh = 11 * scaleUi;
    ctx.beginPath();
    ctx.roundRect(-kw / 2, -kh / 2, kw, kh, 4 * scaleUi);
    ctx.fill();
    ctx.stroke();
    // Front nose indicator
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(kw * 0.15, -kh * 0.25, kw * 0.25, kh * 0.5);
    ctx.restore();

    ctx.font = `700 ${Math.round(11 * scaleUi)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = fill;
    ctx.textAlign = 'center';
    ctx.fillText(label, p.sx, p.sy + labelOffset * scaleUi);
  };

  drawKart(
    sim.ghostSeries,
    curGhost,
    '#34d399',
    'rgba(52, 211, 153, 0.85)',
    mode === 'ideal' ? 'AI 模拟' : '标杆圈',
    -15,
  );
  drawKart(sim.targetSeries, curTarget, '#f59e0b', 'rgba(245, 158, 11, 0.85)', '你的走线', 22);

  // Top bar HUD
  ctx.fillStyle = 'rgba(11, 14, 20, 0.82)';
  ctx.fillRect(0, 0, w, 50 * scaleUi);
  ctx.fillStyle = '#242e40';
  ctx.fillRect(0, 50 * scaleUi, w, 1);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f59e0b';
  ctx.font = `700 ${Math.round(14 * scaleUi)}px "Space Grotesk", system-ui, sans-serif`;
  ctx.fillText('APEXKART AI 走线模拟', 20 * scaleUi, 25 * scaleUi);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = `600 ${Math.round(13 * scaleUi)}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.fillText(
    `${corner.name}  ·  ${mode === 'ideal' ? '推荐节奏对比' : '标杆走线对比'}`,
    210 * scaleUi,
    25 * scaleUi,
  );

  // Live phase badge
  const phaseLabel =
    curTarget.s < corner.apexS - 3
      ? '入弯阶段'
      : curTarget.s <= corner.apexS + 4
        ? '弯心控速'
        : '出弯加速';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 ${Math.round(12 * scaleUi)}px "JetBrains Mono", monospace`;
  ctx.fillText(`${phaseLabel}  ·  ${timeSec.toFixed(2)}s / ${sim.duration.toFixed(2)}s`, w - 20 * scaleUi, 25 * scaleUi);

  // Bottom telemetry HUD bar
  const hudY = h - 98 * scaleUi;
  ctx.fillStyle = 'rgba(13, 18, 27, 0.92)';
  ctx.fillRect(0, hudY, w, 98 * scaleUi);
  ctx.fillStyle = '#242e40';
  ctx.fillRect(0, hudY, w, 1);

  // Left: Speed comparison
  const distLead = curGhost.s - curTarget.s;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#34d399';
  ctx.font = `700 ${Math.round(28 * scaleUi)}px "Space Grotesk", monospace`;
  ctx.fillText(curGhost.speed.toFixed(1), 24 * scaleUi, hudY + 42 * scaleUi);
  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 ${Math.round(11 * scaleUi)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(
    `${mode === 'ideal' ? 'AI 理想速度' : '标杆速度'} (km/h)`,
    24 * scaleUi,
    hudY + 72 * scaleUi,
  );

  ctx.fillStyle = '#f59e0b';
  ctx.font = `700 ${Math.round(28 * scaleUi)}px "Space Grotesk", monospace`;
  ctx.fillText(curTarget.speed.toFixed(1), 175 * scaleUi, hudY + 42 * scaleUi);
  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 ${Math.round(11 * scaleUi)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText('你的速度 (km/h)', 175 * scaleUi, hudY + 72 * scaleUi);

  // Middle: Live racing-line offset & gap
  const totalGain = Math.max(0, sim.targetDur - sim.ghostDur);
  const absLat = Math.abs(curTarget.lateralOffsetM);
  const lineCue =
    absLat < 0.25
      ? '走线基本贴合'
      : `当前走线${curTarget.lateralOffsetM >= 0 ? '偏左' : '偏右'} ${absLat.toFixed(1)} m`;
  ctx.fillStyle = distLead > 0.3 ? '#fb7185' : '#34d399';
  ctx.font = `700 ${Math.round(20 * scaleUi)}px "JetBrains Mono", monospace`;
  ctx.fillText(
    `${lineCue} · ${distLead >= 0 ? `慢 ${distLead.toFixed(1)}m` : `快 ${Math.abs(distLead).toFixed(1)}m`}`,
    330 * scaleUi,
    hudY + 38 * scaleUi,
  );
  ctx.fillStyle = '#cbd5e1';
  ctx.font = `500 ${Math.round(11.5 * scaleUi)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(
    `本弯可追 -${totalGain.toFixed(2)}s · ${
      absLat >= 0.6
        ? '注意对照绿色路线调整入弯站位与弯心贴合度'
        : curTarget.state === 'coasting'
          ? '弯中尽量保持油门衔接，减少滑行'
          : '出弯顺势放宽，尽早摆正车身全油加速'
    }`,
    330 * scaleUi,
    hudY + 70 * scaleUi,
  );

  // Right: Pedal bars (Target kart)
  const barX = w - 210 * scaleUi;
  const barW = 140 * scaleUi;
  const barH = 11 * scaleUi;
  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 ${Math.round(11 * scaleUi)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillText('油门', barX - 34 * scaleUi, hudY + 33 * scaleUi);
  ctx.fillStyle = '#1e2736';
  ctx.fillRect(barX, hudY + 27 * scaleUi, barW, barH);
  ctx.fillStyle = '#34d399';
  ctx.fillRect(barX, hudY + 27 * scaleUi, (barW * Math.min(100, curTarget.throttle)) / 100, barH);

  ctx.fillStyle = '#94a3b8';
  ctx.fillText('制动', barX - 34 * scaleUi, hudY + 64 * scaleUi);
  ctx.fillStyle = '#1e2736';
  ctx.fillRect(barX, hudY + 58 * scaleUi, barW, barH);
  ctx.fillStyle = '#fb7185';
  ctx.fillRect(barX, hudY + 58 * scaleUi, (barW * Math.min(100, curTarget.brake)) / 100, barH);
}

export function CoachLineSimulator({ session, corner }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>('ideal');
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(0.75);
  const [time, setTime] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

  const sim = useMemo(() => buildCornerSimData(session, corner, mode), [session, corner, mode]);

  // Reset playback when switching corner or mode
  useEffect(() => {
    setTime(0);
    setPlaying(true);
    setExportMsg('');
  }, [corner.id, mode]);

  // Animation loop (skip infinite RAF spinning if canvas 2D context is unavailable, e.g. headless tests)
  useEffect(() => {
    if (!playing || !sim) return;
    if (!canvasRef.current?.getContext('2d')) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      setTime((prev) => {
        const next = prev + dt * speed;
        return next >= sim.duration ? 0 : next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, sim]);

  // Paint frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sim) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 720;
    const height = Math.round((width * 9) / 16);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderSimulatorFrame(ctx, width, height, sim, corner, mode, time);
  }, [sim, corner, mode, time]);

  // Export crisp 1280x720 MP4 using mediabunny WebCodecs pipeline
  const exportMp4 = async () => {
    if (!sim || exporting) return;
    setExporting(true);
    setExportMsg('正在生成走线演示 MP4…');
    try {
      const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeVideo } = await import(
        'mediabunny'
      );
      const width = 1280;
      const height = 720;
      const fps = 30;
      const bitrate = 5_000_000;
      if (!(await canEncodeVideo('avc', { width, height, frameRate: fps, bitrate }))) {
        throw new Error('当前浏览器不支持 H.264 离线编码，请使用最新版 Chrome / Edge。');
      }
      const offscreen = document.createElement('canvas');
      offscreen.width = width;
      offscreen.height = height;
      const ctx = offscreen.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('无法创建导出画布。');

      const output = new Output({
        format: new Mp4OutputFormat({ fastStart: false }),
        target: new BufferTarget(),
      });
      const source = new CanvasSource(offscreen, { codec: 'avc', bitrate, keyFrameInterval: 1 });
      output.addVideoTrack(source, { frameRate: fps });
      await output.start();

      // Export at 0.75x speed so driver can clearly study braking and apex line
      const playbackScale = 0.75;
      const totalVideoSec = Math.max(2, sim.duration / playbackScale);
      const frameCount = Math.ceil(totalVideoSec * fps);
      for (let i = 0; i < frameCount; i++) {
        const simT = Math.min(sim.duration, (i / fps) * playbackScale);
        renderSimulatorFrame(ctx, width, height, sim, corner, mode, simT);
        await source.add(i / fps, 1 / fps);
      }
      await output.finalize();
      const blob = new Blob([output.target.buffer!], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ApexKart-AI-${corner.id}-${mode}.mp4`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setExportMsg(`已导出 ${a.download}`);
    } catch (err) {
      setExportMsg(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  if (!sim) return null;

  return (
    <section className="race-panel space-y-3" aria-label="AI 理想走线动态模拟">
      <div className="race-head">
        <h3>
          <Sparkles size={16} />
          AI 走线对比演示 · {corner.name}
        </h3>
        <div className="duel-row">
          <div className="segmented-tabs">
            <button
              aria-pressed={mode === 'ideal'}
              onClick={() => setMode('ideal')}
            >
              推荐走线节奏
            </button>
            <button
              aria-pressed={mode === 'ref'}
              onClick={() => setMode('ref')}
            >
              本场最快圈走线
            </button>
          </div>
          <button
            className="race-primary"
            disabled={exporting}
            onClick={exportMp4}
            title="本地生成 720p H.264 走线演示视频"
          >
            <Download size={14} />
            {exporting ? '生成中…' : '导出走线视频'}
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
        <canvas
          ref={canvasRef}
          aria-label={`${corner.name} AI 走线模拟动画`}
          className="block aspect-video w-full"
        />
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="race-primary"
          onClick={() => setPlaying((p) => !p)}
          aria-label={playing ? '暂停模拟' : '播放模拟'}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
          {playing ? '暂停' : '播放'}
        </button>
        <button
          onClick={() => {
            setTime(0);
            setPlaying(true);
          }}
          aria-label="重播"
        >
          <RotateCcw size={14} />
        </button>
        <input
          type="range"
          aria-label="模拟进度"
          className="scrubber-range flex-1"
          min={0}
          max={sim.duration}
          step={0.02}
          value={time}
          onChange={(e) => {
            setPlaying(false);
            setTime(+e.target.value);
          }}
        />
        <div className="flex items-center gap-1">
          {[0.5, 0.75, 1].map((r) => (
            <button key={r} aria-pressed={speed === r} onClick={() => setSpeed(r)}>
              {r}×
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-4">
          <span className="text-emerald-300">━ {mode === 'ideal' ? '推荐走线' : '最快圈走线'}</span>
          <span className="text-amber-300">━ 你的实际走线</span>
          <span className="text-sky-300">▒ 两条路线几何偏差带</span>
        </div>
        {exportMsg && <span className="text-sky-300">{exportMsg}</span>}
      </div>
    </section>
  );
}
