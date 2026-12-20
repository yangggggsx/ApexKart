import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Pause, Play, Upload } from 'lucide-react';
import { calibrate, type Anchor, type Clock, type Side } from '../telemetry/distanceVideo';
import type { AlignedPoint, CornerSegment, LapData } from '../telemetry/types';

export type Clip = {
  file: File;
  url: string;
  name: string;
  clock?: Clock;
  first?: Anchor;
  second?: Anchor;
};
function useClip() {
  const [clip, set] = useState<Clip>();
  const url = clip?.url;
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  return { clip, set };
}

export function useRecordings() {
  const ref = useClip(),
    target = useClip();
  const [split, setSplit] = useState(false);
  const [fps, setFps] = useState(30);
  return {
    ref,
    target,
    split,
    setSplit,
    fps,
    setFps,
    clear: () => {
      ref.set(undefined);
      target.set(undefined);
      setSplit(false);
    },
  };
}
export type Recordings = ReturnType<typeof useRecordings>;

export function ImportClip({
  label,
  load,
  className = '',
}: {
  label: string;
  load: (f: File) => void;
  className?: string;
}) {
  return (
    <label className={'clip-import' + (className ? ' ' + className : '')}>
      <Upload size={14} />
      {label}
      <input
        className="sr-only"
        type="file"
        accept="video/*,.mov,.mp4"
        aria-label={label}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) load(file);
        }}
      />
    </label>
  );
}

const fmtTime = (t: number) => {
  const mins = Math.floor(t / 60);
  const secs = t - mins * 60;
  return `${mins}:${secs.toFixed(3).padStart(6, '0')}`;
};

function findCornerApexSessionTime(
  lap: LapData,
  corner: CornerSegment,
  alignedPoints: AlignedPoint[],
): { time: number; x: number; y: number } {
  const refPt = alignedPoints.reduce((best, p) =>
    Math.abs(p.s - corner.apexS) < Math.abs(best.s - corner.apexS) ? p : best,
  );
  const samples = lap.samples;
  if (samples.length < 3) {
    return { time: lap.startTime + refPt.refTime, x: refPt.refX, y: refPt.refY };
  }
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const dx = samples[i].x - refPt.refX;
    const dy = samples[i].y - refPt.refY;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  // Sub-sample projection onto neighboring segment for precision
  let bestTime = samples[bestIdx].time;
  let bestX = samples[bestIdx].x;
  let bestY = samples[bestIdx].y;
  let subBestD2 = bestD2;
  for (const seg of [bestIdx - 1, bestIdx]) {
    if (seg < 0 || seg >= samples.length - 1) continue;
    const a = samples[seg];
    const b = samples[seg + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-6) continue;
    const u = Math.max(0, Math.min(1, ((refPt.refX - a.x) * vx + (refPt.refY - a.y) * vy) / len2));
    const px = a.x + vx * u;
    const py = a.y + vy * u;
    const d2 = (px - refPt.refX) ** 2 + (py - refPt.refY) ** 2;
    if (d2 < subBestD2) {
      subBestD2 = d2;
      bestTime = a.time + (b.time - a.time) * u;
      bestX = px;
      bestY = py;
    }
  }
  return { time: bestTime, x: bestX, y: bestY };
}

export function Alignment({
  files,
  side,
  laps,
  corners = [],
  alignedPoints = [],
  selected,
  close,
}: {
  files: Recordings;
  side: Side;
  laps: LapData[];
  corners?: CornerSegment[];
  alignedPoints?: AlignedPoint[];
  selected: number;
  close: () => void;
}) {
  const { clip, set } = files[side];
  const video = useRef<HTMLVideoElement>(null);
  // Default to the first valid lap (L1) for intuitive alignment
  const firstLapNum = laps[0]?.lapNumber ?? selected;
  const [lapNum, setLap] = useState(firstLapNum);
  const [anchorKind, setAnchorKind] = useState<string>('start');
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fineCenter, setFineCenter] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(0.5);
  const [first, setFirst] = useState(clip?.first);
  const [second, setSecond] = useState(clip?.second);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const lap = laps.find((l) => l.lapNumber === lapNum) ?? laps[0];

  const anchorTarget = useMemo(() => {
    if (anchorKind === 'start') {
      const p0 = lap.samples[0] ?? alignedPoints[0];
      return {
        label: '起点',
        sessionTime: lap.startTime,
        x: p0 && 'x' in p0 ? p0.x : alignedPoints[0]?.refX ?? 0,
        y: p0 && 'y' in p0 ? p0.y : alignedPoints[0]?.refY ?? 0,
      };
    }
    if (anchorKind === 'end') {
      const pe = lap.samples[lap.samples.length - 1];
      return {
        label: '终点',
        sessionTime: lap.endTime,
        x: pe?.x ?? alignedPoints.at(-1)?.refX ?? 0,
        y: pe?.y ?? alignedPoints.at(-1)?.refY ?? 0,
      };
    }
    const cid = anchorKind.replace(/^corner:/, '');
    const corner = corners.find((c) => c.id === cid);
    if (corner && alignedPoints.length > 0) {
      const hit = findCornerApexSessionTime(lap, corner, alignedPoints);
      return {
        label: `${corner.name} 弯心`,
        sessionTime: hit.time,
        x: hit.x,
        y: hit.y,
      };
    }
    return {
      label: '起点',
      sessionTime: lap.startTime,
      x: alignedPoints[0]?.refX ?? 0,
      y: alignedPoints[0]?.refY ?? 0,
    };
  }, [anchorKind, lap, corners, alignedPoints]);

  const previewMap = useMemo(() => {
    if (alignedPoints.length < 4) return null;
    const pts = alignedPoints.filter((_, i) => i % 2 === 0 || i === alignedPoints.length - 1);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.refX < minX) minX = p.refX;
      if (p.refX > maxX) maxX = p.refX;
      if (p.refY < minY) minY = p.refY;
      if (p.refY > maxY) maxY = p.refY;
    }
    const W = 240;
    const H = 104;
    const pad = 14;
    const scale = Math.min(
      (W - pad * 2) / Math.max(10, maxX - minX),
      (H - pad * 2) / Math.max(10, maxY - minY),
    );
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const mx = (x: number) => W * 0.5 + (x - cx) * scale;
    const my = (y: number) => H * 0.5 - (y - cy) * scale;
    return {
      W,
      H,
      path: pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${mx(p.refX).toFixed(1)},${my(p.refY).toFixed(1)}`)
        .join(' '),
      ax: mx(anchorTarget.x),
      ay: my(anchorTarget.y),
    };
  }, [alignedPoints, anchorTarget.x, anchorTarget.y]);

  const twoPointDriftPct = useMemo(() => {
    if (!first || !second) return null;
    const span = second.session - first.session;
    if (Math.abs(span) < 10) return null;
    const scale = (second.media - first.media) / span;
    return (scale - 1) * 100;
  }, [first, second]);

  const seek = (time: number, recenter = false) => {
    const v = video.current;
    if (!v || !ready || !Number.isFinite(time)) return;
    v.pause();
    setPlaying(false);
    const clamped = Math.max(0, Math.min(v.duration || duration, time));
    v.currentTime = clamped;
    setNow(clamped);
    if (recenter || Math.abs(clamped - fineCenter) > 4.8) {
      setFineCenter(clamped);
    }
  };

  const togglePlay = () => {
    const v = video.current;
    if (!v || !ready) return;
    if (v.paused) {
      v.playbackRate = rate;
      void v.play();
      setPlaying(true);
    } else {
      v.pause();
      setPlaying(false);
      setFineCenter(v.currentTime);
    }
  };

  const mark = (another: boolean) => {
    const v = video.current!;
    v.pause();
    setPlaying(false);
    const anchor = { media: v.currentTime, session: anchorTarget.sessionTime };
    try {
      calibrate(v.duration, another && first ? first : anchor, another ? anchor : undefined);
      if (another) setSecond(anchor);
      else {
        setFirst(anchor);
        setSecond(undefined);
      }
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Keyboard shortcuts for fast frame-accurate alignment
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seek((video.current?.currentTime ?? now) - (e.shiftKey ? 0.5 : 1 / files.fps));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seek((video.current?.currentTime ?? now) + (e.shiftKey ? 0.5 : 1 / files.fps));
      } else if (e.key === 'Enter' && ready) {
        e.preventDefault();
        mark(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!clip) return null;

  const fineMin = Math.max(0, fineCenter - 5);
  const fineMax = Math.min(duration || 10, fineCenter + 5);

  return (
    <section className="race-panel duel-align-shell">
      <div className="race-head shrink-0">
        <h3>
          <Crosshair size={15} />
          校准{files.split ? (side === 'ref' ? '基准录像' : '目标录像') : '整场录像'}
          <span className="ml-2 text-xs font-normal text-neutral-400">
            默认以第 1 圈（L{firstLapNum}）对齐
          </span>
        </h3>
        <button onClick={close}>返回对比</button>
      </div>
      <div className="duel-align-grid">
        <div className="duel-align-left">
          <div className="duel-align-video-wrap">
            <video
              aria-label="校准画面"
              className="w-full h-full cursor-pointer bg-black object-contain"
              src={clip.url}
              playsInline
              muted
              ref={video}
              onClick={togglePlay}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (!Number.isFinite(v.duration) || v.duration <= 0) {
                  setError('无法读取视频时长，请更换文件。');
                  return;
                }
                setDuration(v.duration);
                setReady(true);
                const initial = clip.first?.media ?? 0;
                v.currentTime = initial;
                setNow(initial);
                setFineCenter(initial);
              }}
              onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
              onPause={() => setPlaying(false)}
              onPlay={() => setPlaying(true)}
              onError={() => {
                setError('无法解码，请换用浏览器支持的 MP4 视频。');
                setReady(false);
              }}
            />
          </div>

          {/* Smooth dual-layer timeline scrubber */}
          <div className="scrubber-box space-y-1.5 shrink-0">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-amber-300">
                当前 {fmtTime(now)}
              </span>
              <span className="font-mono text-neutral-400">总长 {fmtTime(duration)}</span>
            </div>

            {/* Coarse full-video scrubber */}
            <label className="grid gap-0.5 text-[11px] text-neutral-400">
              <span>全片进度（拖动粗定位）</span>
              <input
                type="range"
                aria-label="全片视频进度"
                className="scrubber-range"
                min={0}
                max={duration || 1}
                step={0.05}
                disabled={!ready}
                value={now}
                onChange={(e) => seek(+e.target.value, true)}
              />
            </label>

            {/* Precision ±5s fine vernier scrubber */}
            <label className="grid gap-0.5 text-[11px] text-sky-300">
              <div className="flex items-center justify-between">
                <span>
                  精密微调（{fineMin.toFixed(1)}s ~ {fineMax.toFixed(1)}s）
                </span>
                <button
                  type="button"
                  className="px-1.5 py-0.5 text-[10px]"
                  disabled={!ready}
                  onClick={() => setFineCenter(now)}
                >
                  以当前为中心
                </button>
              </div>
              <input
                type="range"
                aria-label="精密微调进度"
                className="scrubber-range is-fine"
                min={fineMin}
                max={Math.max(fineMin + 0.1, fineMax)}
                step={0.005}
                disabled={!ready}
                value={Math.max(fineMin, Math.min(fineMax, now))}
                onChange={(e) => seek(+e.target.value, false)}
              />
            </label>

            {/* Multi-step shuttle + playback speed */}
            <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
              <div className="flex flex-wrap items-center gap-1">
                <button disabled={!ready} onClick={() => seek(now - 5, true)}>
                  −5s
                </button>
                <button disabled={!ready} onClick={() => seek(now - 1, true)}>
                  −1s
                </button>
                <button disabled={!ready} onClick={() => seek(now - 0.1)}>
                  −0.1s
                </button>
                <button disabled={!ready} onClick={() => seek(now - 1 / files.fps)}>
                  −1 帧
                </button>
                <button
                  className="race-primary"
                  disabled={!ready}
                  onClick={togglePlay}
                  title="空格键播放/暂停"
                >
                  {playing ? <Pause size={13} /> : <Play size={13} />}
                  {playing ? '暂停' : '慢放'}
                </button>
                <button disabled={!ready} onClick={() => seek(now + 1 / files.fps)}>
                  +1 帧
                </button>
                <button disabled={!ready} onClick={() => seek(now + 0.1)}>
                  +0.1s
                </button>
                <button disabled={!ready} onClick={() => seek(now + 1, true)}>
                  +1s
                </button>
                <button disabled={!ready} onClick={() => seek(now + 5, true)}>
                  +5s
                </button>
              </div>
              <div className="flex items-center gap-1">
                {[0.25, 0.5, 1].map((r) => (
                  <button
                    key={r}
                    aria-pressed={rate === r}
                    onClick={() => {
                      setRate(r);
                      if (video.current) video.current.playbackRate = r;
                    }}
                  >
                    {r}×
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="duel-align-right">
          <p className="text-xs leading-relaxed">
            ① 拖动滑轨停在 <strong>L{lap.lapNumber} · {anchorTarget.label}</strong> 瞬间（推荐选明显弯心，更容易对准）。
          </p>
          <div className="duel-row">
            <select
              aria-label="校准圈"
              value={lap.lapNumber}
              onChange={(e) => setLap(+e.target.value)}
            >
              {laps.map((l) => (
                <option key={l.lapNumber} value={l.lapNumber}>
                  L{l.lapNumber} · {l.lapTime.toFixed(3)} s
                </option>
              ))}
            </select>
            <select
              aria-label="对齐参照点"
              value={anchorKind}
              onChange={(e) => setAnchorKind(e.target.value)}
            >
              <option value="start">起点（GPS 起终点线）</option>
              <option value="end">终点</option>
              {corners.map((c) => (
                <option key={c.id} value={`corner:${c.id}`}>
                  {c.name} · 弯心（推荐）
                </option>
              ))}
            </select>
            <span className="font-mono text-xs text-sky-300">
              GPS {anchorTarget.sessionTime.toFixed(3)} s
            </span>
          </div>

          {previewMap && (
            <div className="rounded bg-[#0a0a0c] px-2.5 py-1.5">
              <div className="mb-1 flex items-center justify-between text-[11px] text-neutral-400">
                <span>对齐参照点位置</span>
                <span className="text-amber-400">{anchorTarget.label}</span>
              </div>
              <svg viewBox={`0 0 ${previewMap.W} ${previewMap.H}`} className="h-[82px] w-full block">
                <path
                  d={previewMap.path}
                  fill="none"
                  stroke="#3f3f46"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle
                  cx={previewMap.ax}
                  cy={previewMap.ay}
                  r="6"
                  fill="#f59e0b"
                  stroke="#ffffff"
                  strokeWidth="1.8"
                />
              </svg>
            </div>
          )}

          <p className="text-xs leading-relaxed">
            ② 点击「锁定当前帧」即可开始；同一段连续录像通常只需单点校准（1.000×）。
          </p>
          <div className="duel-row">
            <button onClick={() => mark(false)} disabled={!ready}>
              {first ? '重设首点' : '锁定当前帧'}
            </button>
            <button onClick={() => mark(true)} disabled={!first || !ready}>
              添加第二点
            </button>
            {second && <button onClick={() => setSecond(undefined)}>取消第二点</button>}
          </div>
          {[first, second].map(
            (a, i) =>
              a && (
                <div
                  key={i}
                  className="rounded border border-emerald-500/30 bg-emerald-950/20 px-2.5 py-1.5 font-mono text-xs text-emerald-300"
                >
                  校准点 {i + 1} · 视频 {a.media.toFixed(3)} s ↔ GPS {a.session.toFixed(3)} s
                </div>
              ),
          )}
          {twoPointDriftPct !== null && Math.abs(twoPointDriftPct) > 0.15 && (
            <div className="rounded border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-200">
              两点时钟偏差 {twoPointDriftPct >= 0 ? '+' : ''}
              {twoPointDriftPct.toFixed(2)}%（每圈约{' '}
              {Math.round((twoPointDriftPct / 100) * lap.lapTime * 1000)} ms），建议点「取消第二点」保持 1.000×。
            </div>
          )}
          {error && (
            <div role="alert" className="text-xs text-rose-300">
              {error}
            </div>
          )}
          <div className="duel-row pt-1 mt-auto">
            <button
              className="race-primary"
              disabled={!ready || !first}
              onClick={() => {
                if (!first) return;
                set({
                  ...clip,
                  first,
                  second,
                  clock: calibrate(video.current!.duration, first, second),
                });
                close();
              }}
            >
              应用校准
            </button>
            <button
              onClick={() => {
                set(undefined);
                close();
              }}
            >
              移除此录像
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
