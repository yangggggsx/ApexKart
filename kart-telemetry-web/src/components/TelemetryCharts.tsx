import { useLayoutEffect, useRef, type PointerEvent } from 'react';
import { SIM_LAP_NUMBER, type AlignedPoint, type CornerSegment } from '../telemetry/types';
import { usePlotSize } from './usePlotSize';
export type TelemetryChannel = 'speed' | 'delta' | 'pedal' | 'forces';
const defaultChannels: TelemetryChannel[] = ['speed', 'delta', 'pedal', 'forces'];
const channelWeight: Record<TelemetryChannel, number> = {
  speed: 0.34,
  delta: 0.22,
  pedal: 0.22,
  forces: 0.22,
};

type Props = {
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  activeS: number | null;
  focusedCornerId: string | null;
  referenceLapNumber: number;
  targetLapNumber: number;
  showIdealSpeed: boolean;
  channels?: TelemetryChannel[];
  onHoverS: (s: number | null) => void;
};
type Value = (p: AlignedPoint) => number;
const blue = '#7cb9ec',
  amber = '#efb164',
  rose = '#ee827e',
  green = '#59bd96',
  violet = '#ab9edb';
export function TelemetryCharts({
  alignedPoints,
  corners,
  activeS,
  focusedCornerId,
  showIdealSpeed,
  channels = defaultChannels,
  onHoverS,
  referenceLapNumber,
  targetLapNumber,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null),
    box = useRef<HTMLDivElement>(null);
  const { w, h } = usePlotSize(box);
  const turn = corners.find((c) => c.id === focusedCornerId);
  const start = turn ? Math.max(0, turn.entryS - 20) : 0,
    end = Math.min(alignedPoints.at(-1)!.s, turn ? turn.exitS + 20 : Infinity);
  const narrow = w < 520,
    left = narrow ? 38 : 48,
    right = w - (narrow ? 19 : 24),
    width = right - left;
  const seek = (e: PointerEvent<HTMLCanvasElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    onHoverS(x >= left && x <= right ? start + ((end - start) * (x - left)) / width : null);
  };
  useLayoutEffect(() => {
    const el = canvas.current,
      ctx = el?.getContext('2d');
    if (!el || !ctx || width <= 0 || h <= 0 || end <= start) return;
    const style = getComputedStyle(el);
    const font = style.fontFamily;
    const numbers = style.getPropertyValue('--data').trim() || font;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(w * dpr);
    el.height = Math.round(h * dpr);
    ctx.scale(dpr, dpr);
    const points = alignedPoints.filter((p) => p.s >= start && p.s <= end);
    if (points.length < 2) return;
    const x = (s: number) => left + ((s - start) / (end - start)) * width;
    const active =
      activeS !== null && activeS >= start && activeS <= end
        ? (points.find((p) => p.s >= activeS) ?? points.at(-1))
        : null;
    const activeChannels = channels.length ? channels : defaultChannels;
    const totalWeight = activeChannels.reduce((sum, ch) => sum + channelWeight[ch], 0);
    const heading = narrow ? 35 : 38;
    const space = Math.max(40, h - activeChannels.length * heading - 10);
    const ticks = Math.max(3, Math.min(10, Math.floor(width / 74)));
    let top = 0;
    // Put captions in their own row. All channels share a distance axis.
    const band = (
      channel: TelemetryChannel,
      title: string,
      unit: string,
      legend: [string, string][],
      min: number,
      max: number,
      levels: number[],
      format: (n: number) => string,
    ) => {
      const y0 = top + heading,
        y1 = y0 + (space * channelWeight[channel]) / totalWeight,
        mid = top + heading * 0.52;
      const y = (v: number) => y1 - ((v - min) / (max - min)) * (y1 - y0);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#e2e7ef';
      ctx.font = '600 ' + (narrow ? 12 : 13) + 'px ' + font;
      ctx.fillText(title, 7, mid);
      const offset = ctx.measureText(title).width + 14;
      ctx.font = '11px ' + font;
      ctx.fillStyle = '#9aa6b5';
      ctx.fillText(unit, offset, mid);
      let sx = w - 7;
      for (const [name, color] of [...legend].reverse()) {
        ctx.font = (narrow ? 10.5 : 12) + 'px ' + font;
        const len = ctx.measureText(name).width;
        if (sx - len - 17 < offset + ctx.measureText(unit).width + 2) break;
        ctx.fillStyle = '#b6c0cc';
        ctx.fillText(name, sx - len, mid);
        ctx.fillStyle = color;
        ctx.fillRect(sx - len - 15, mid - 1, 10, 2);
        sx -= len + 30;
      }
      ctx.fillStyle = '#0b0b0c';
      ctx.fillRect(left, y0, width, y1 - y0);
      for (const c of corners) {
        const from = x(Math.max(start, c.entryS)),
          to = x(Math.min(end, c.exitS));
        if (to <= from) continue;
        ctx.fillStyle = c === turn ? 'rgba(245, 158, 11, 0.08)' : 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(from, y0, to - from, y1 - y0);
      }
      for (let k = 0; k <= ticks; k++) {
        const px = left + (width * k) / ticks;
        ctx.fillStyle = '#181818';
        ctx.fillRect(Math.round(px), y0, 1, y1 - y0);
      }
      ctx.textAlign = 'right';
      ctx.font = '600 ' + (narrow ? 10 : 11.5) + 'px ' + numbers;
      for (const v of levels) {
        const py = y(v);
        ctx.fillStyle = v === 0 ? '#333333' : '#1b1b1b';
        ctx.fillRect(left, Math.round(py), width, 1);
        ctx.fillStyle = '#888888';
        ctx.fillText(format(v), left - 8, py);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, y0, width, y1 - y0);
      ctx.clip();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const line = (
        get: Value,
        color: string | CanvasGradient,
        thick: number,
        dash: number[] = [],
        area?: { base: number; fill: CanvasGradient },
      ) => {
        ctx.beginPath();
        points.forEach((p, i) => {
          const px = x(p.s),
            py = y(get(p));
          if (i) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
        });
        ctx.lineWidth = thick;
        ctx.strokeStyle = color;
        ctx.setLineDash(dash);
        ctx.stroke();
        ctx.setLineDash([]);
        if (area) {
          ctx.lineTo(x(points.at(-1)!.s), y(area.base));
          ctx.lineTo(x(points[0].s), y(area.base));
          ctx.closePath();
          ctx.fillStyle = area.fill;
          ctx.fill();
        }
      };
      const gradient = (color: string, base: number, peak: number) => {
        const g = ctx.createLinearGradient(0, y(peak), 0, y(base));
        g.addColorStop(0, color + '39');
        g.addColorStop(1, color + '20');
        return g;
      };
      const finish = (get: Value, color: string) => {
        if (active) {
          const px = x(active.s),
            py = y(get(active));
          ctx.fillStyle = '#dce7efaa';
          ctx.fillRect(px, y0, 1, y1 - y0);
          ctx.beginPath();
          ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = '#131518';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
        top = y1;
      };
      return { line, finish, gradient, y, y0, y1 };
    };

    if (activeChannels.includes('speed')) {
      const speeds = points.flatMap((p) => [
        p.refSpeedKmh,
        p.targetSpeedKmh,
        ...(showIdealSpeed ? [p.idealSpeedKmh] : []),
      ]);
      const low = Math.max(0, Math.floor((Math.min(...speeds) - 2) / 10) * 10),
        high = Math.ceil((Math.max(...speeds) + 2) / 10) * 10;
      const speed = band(
        'speed',
        '速度',
        'km/h',
        [],
        low,
        high,
        Array.from({ length: 5 }, (_, i) => low + (i * (high - low)) / 4),
        (v) => String(+v.toFixed(1)),
      );
      if (showIdealSpeed) speed.line((p) => p.idealSpeedKmh, green, 1.25, [2, 4]);
      speed.line((p) => p.refSpeedKmh, blue, 1.6, [5, 3]);
      speed.line((p) => p.targetSpeedKmh, amber, 1.8);
      speed.finish((p) => p.targetSpeedKmh, amber);
    }

    // Draw corner ID markers along the top header of the first visible band
    ctx.font = '600 11px ' + numbers;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#929ead';
    let last = left + 65;
    for (const c of corners) {
      const px = x(c.apexS);
      if (px > last + 28 && px < right) {
        ctx.fillText(c.id, px, heading / 2);
        last = px;
      }
    }

    if (activeChannels.includes('delta')) {
      const abs = Math.max(0.05, ...points.map((p) => Math.abs(p.deltaT)));
      const step = Math.pow(10, Math.floor(Math.log10(abs))) / 2;
      const limit = Math.ceil((abs * 1.08) / step) * step;
      const delta = band(
        'delta',
        '时间差',
        's',
        [
          ['快于基准', green],
          ['慢于基准', rose],
        ],
        -limit,
        limit,
        [-limit, 0, limit],
        (v) => (v > 0 ? '+' : '') + Number(v.toPrecision(3)),
      );
      const fill = ctx.createLinearGradient(0, delta.y0, 0, delta.y1);
      const stroke = ctx.createLinearGradient(0, delta.y0, 0, delta.y1);
      for (const [at, color] of [
        [0, rose],
        [0.5, rose],
        [0.5, green],
        [1, green],
      ] as const) {
        fill.addColorStop(at, color + '26');
        stroke.addColorStop(at, color);
      }
      delta.line((p) => p.deltaT, stroke, 1.9, [], { base: 0, fill });
      delta.finish((p) => p.deltaT, active && active.deltaT < 0 ? green : rose);
    }

    if (activeChannels.includes('pedal')) {
      const pedal = band(
        'pedal',
        '推算踏板',
        '%',
        [
          ['油门', green],
          ['制动', rose],
          ['滑行', violet],
          ['基准', blue],
        ],
        -100,
        100,
        [-100, 0, 100],
        String,
      );
      points.forEach((p, i) => {
        if (i && p.targetState === 'coasting') {
          ctx.fillStyle = violet + '49';
          ctx.fillRect(
            x(points[i - 1].s),
            pedal.y0,
            Math.max(1, x(p.s) - x(points[i - 1].s)),
            pedal.y1 - pedal.y0,
          );
        }
      });
      pedal.line((p) => p.targetThrottle, green, 1.25, [], {
        base: 0,
        fill: pedal.gradient(green, 0, 100),
      });
      pedal.line((p) => -p.targetBrake, rose, 1.25, [], {
        base: 0,
        fill: pedal.gradient(rose, 0, -100),
      });
      pedal.line((p) => (p.refBrake > 0 ? -p.refBrake : p.refThrottle), blue + 'b0', 1.2, [3, 4]);
      pedal.finish(
        (p) => p.targetThrottle - p.targetBrake,
        active && active.targetBrake > 0 ? rose : green,
      );
    }

    if (activeChannels.includes('forces')) {
      const maxG = Math.max(
        1,
        ...points.map((p) => Math.max(Math.abs(p.targetLatG), Math.abs(p.targetLongG))),
      );
      const gLim = Math.ceil(maxG * 2) / 2;
      const forces = band(
        'forces',
        '加速度',
        'G',
        [
          ['纵向', '#ffb45a'],
          ['横向', violet],
        ],
        -gLim,
        gLim,
        [-gLim, 0, gLim],
        String,
      );
      forces.line((p) => p.targetLatG, violet, 1.6);
      forces.line((p) => p.targetLongG, '#ffb45a', 1.6);
      forces.finish((p) => p.targetLatG, violet);
    }
  }, [
    w,
    h,
    width,
    start,
    end,
    alignedPoints,
    activeS,
    corners,
    turn,
    showIdealSpeed,
    channels,
    left,
    narrow,
    right,
  ]);
  return (
    <div ref={box}>
      <canvas
        ref={canvas}
        role="img"
        aria-label={
          (targetLapNumber === SIM_LAP_NUMBER ? '模拟圈' : 'L' + targetLapNumber) +
          ' 与 ' +
          (referenceLapNumber === SIM_LAP_NUMBER
            ? '模拟圈'
            : referenceLapNumber
              ? 'L' + referenceLapNumber
              : '外部基准') +
          ' 的速度、时间差、推算踏板和加速度'
        }
        className="w-full h-full cursor-crosshair"
        onPointerMove={seek}
        onPointerDown={seek}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') onHoverS(null);
        }}
      />
    </div>
  );
}
