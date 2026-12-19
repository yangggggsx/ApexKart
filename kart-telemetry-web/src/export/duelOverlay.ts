import { frameAt, type Span } from '../telemetry/distanceVideo';
import type { SessionAnalytics } from '../telemetry/types';
import type { Paint } from './encodeMovie';

const blue = '#42c6ff',
  gold = '#ffbd39',
  white = '#f5f8ff',
  muted = '#a3b5cd';
const signed = (n: number, d = 3) => (n >= 0 ? '+' : '') + n.toFixed(d);
export function duelOverlay(session: SessionAnalytics, span: Span, title: string): Paint {
  const grid = session.alignedPoints;
  const startDelta = frameAt(grid, span.start).delta;
  const rows = grid.filter((p) => p.s >= span.start && p.s <= span.end);
  const values = rows.flatMap((p) => [p.refSpeedKmh, p.targetSpeedKmh]);
  const lo = values.reduce((a, b) => Math.min(a, b), Infinity);
  const hi = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const x = (s: number) => 48 + (1824 * (s - span.start)) / (span.end - span.start);
  const y = (v: number) => 1016 - (94 * (v - lo)) / Math.max(1, hi - lo);
  const paths = (['refSpeedKmh', 'targetSpeedKmh'] as const).map((key) => {
    const path = new Path2D();
    rows.forEach((p) => path.lineTo(x(p.s), y(p[key])));
    return path;
  });
  return (ctx, s) => {
    const point = frameAt(grid, s);
    const turn = session.corners.find((t) => s >= t.entryS && s <= t.exitS);
    function text(
      str: string,
      x: number,
      y: number,
      size: number,
      color = white,
      right = false,
      mono = false,
    ) {
      ctx.textAlign = right ? 'right' : 'left';
      ctx.fillStyle = color;
      ctx.font =
        '600 ' + size + 'px ' + (mono ? 'ui-monospace, monospace' : 'system-ui, sans-serif');
      ctx.fillText(str, x, y);
    }
    function bar(x: number, y: number, w: number, h: number, c: string) {
      ctx.fillStyle = c;
      ctx.fillRect(x, y, w, h);
    }
    text('APEXKART', 46, 57, 33, gold);
    text('双圈对比   /   ' + title, 280, 56, 27, muted);
    text((turn?.id ?? '直道') + '    ' + s.toFixed(1) + ' m', 1872, 58, 32, white, true, true);
    bar(0, 86, 1920, 1, '#2c3a50');
    for (const side of ['ref', 'target'] as const) {
      const ref = side === 'ref',
        base = ref ? 0 : 960,
        color = ref ? blue : gold;
      const data = point[side];
      bar(base, 174, 960, 6, color);
      text(
        ref ? '基准   L' + session.referenceLapNumber : '目标   L' + session.targetLapNumber,
        base + 48,
        146,
        36,
        color,
      );
      text(data.time.toFixed(3) + ' s', base + 912, 146, 40, white, true, true);
      text(data.speed.toFixed(1), base + 48, 811, 68, color, false, true);
      text('km/h', base + 269, 811, 26, muted);
      for (const [k, v] of [data.throttle, data.brake].entries()) {
        const top = 750 + k * 46;
        text(k ? '制动' : '油门', base + 410, top + 21, 23, muted);
        bar(base + 480, top + 5, 310, 14, '#223149');
        bar(
          base + 480,
          top + 5,
          310 * Math.min(1, Math.max(0, v / 100)),
          14,
          k ? '#fc788e' : '#35dca1',
        );
        text(Math.round(v) + '%', base + 910, top + 22, 25, white, true, true);
      }
    }
    bar(959, 90, 2, 749, '#253549');
    bar(0, 838, 1920, 65, '#101f36');
    text(
      '全圈 Δ   ' + signed(point.delta) + ' s',
      48,
      882,
      29,
      point.delta > 0 ? '#ff8994' : '#42e6ae',
    );
    text('区间 Δ   ' + signed(point.delta - startDelta) + ' s', 510, 882, 29);
    text('速度差   ' + signed(point.speedDiff, 1) + ' km/h', 976, 882, 29);
    text('目标减基准  ·  踏板由 GPS 推断', 1870, 880, 23, muted, true);
    for (let i = 0; i <= 12; i++) bar(48 + i * 152, 916, 1, 106, '#253349');
    paths.forEach((path, i) => {
      ctx.strokeStyle = i ? gold : blue;
      ctx.lineWidth = 3;
      ctx.stroke(path);
    });
    bar(x(s) - 1, 910, 3, 116, white);
    text(span.start.toFixed(1) + ' m', 48, 1056, 22, muted);
    text('速度曲线    /    km/h', 855, 1056, 21, muted);
    text(span.end.toFixed(1) + ' m', 1872, 1056, 22, muted, true);
  };
}
