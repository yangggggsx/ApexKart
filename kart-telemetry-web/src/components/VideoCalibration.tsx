import { useEffect, useRef, useState } from 'react';
import { Crosshair, Pause, Play, Upload } from 'lucide-react';
import { calibrate, type Anchor, type Clock, type Side } from '../telemetry/distanceVideo';
import type { LapData } from '../telemetry/types';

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

export function ImportClip({ label, load }: { label: string; load: (f: File) => void }) {
  return (
    <label className="clip-import">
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

export function Alignment({
  files,
  side,
  laps,
  selected,
  close,
}: {
  files: Recordings;
  side: Side;
  laps: LapData[];
  selected: number;
  close: () => void;
}) {
  const { clip, set } = files[side];
  const video = useRef<HTMLVideoElement>(null);
  // Default to the first valid lap (L1) for intuitive alignment
  const firstLapNum = laps[0]?.lapNumber ?? selected;
  const [lapNum, setLap] = useState(firstLapNum);
  const [finish, setFinish] = useState(false);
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
    const anchor = { media: v.currentTime, session: finish ? lap.endTime : lap.startTime };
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
    <section className="race-panel space-y-4">
      <div className="race-head">
        <h3>
          <Crosshair size={16} />
          校准{files.split ? (side === 'ref' ? '基准录像' : '目标录像') : '整场录像'}
          <span className="ml-2 text-xs font-normal text-slate-400">
            默认以第 1 圈（L{firstLapNum}）起点对齐
          </span>
        </h3>
        <button onClick={close}>返回对比</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-3">
          <video
            aria-label="校准画面"
            className="w-full max-h-[430px] cursor-pointer rounded-xl bg-black"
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

          {/* Smooth dual-layer timeline scrubber */}
          <div className="scrubber-box space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-amber-300">
                当前 {fmtTime(now)}
              </span>
              <span className="font-mono text-slate-400">总长 {fmtTime(duration)}</span>
            </div>

            {/* Coarse full-video scrubber */}
            <label className="grid gap-1 text-[11px] text-slate-400">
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
            <label className="grid gap-1 text-[11px] text-sky-300">
              <div className="flex items-center justify-between">
                <span>
                  精密微调滑轨（{fineMin.toFixed(1)}s ~ {fineMax.toFixed(1)}s，丝滑毫秒级找过线帧）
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
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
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
                  {playing ? <Pause size={14} /> : <Play size={14} />}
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
            <p className="text-[11px] text-slate-400">
              快捷键：Space 慢放/暂停 · ← / → 逐帧 · Shift+←/→ ±0.5s · Enter 锁定首点
            </p>
          </div>
        </div>

        <div className="min-w-0 space-y-3.5">
          <div className="truncate text-xs text-slate-400">{clip.name}</div>
          <p>
            ① 拖动精密滑轨，把画面停在 <strong>L{lap.lapNumber}</strong> 过起终点线的瞬间。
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
              aria-label="过线类型"
              value={Number(finish)}
              onChange={(e) => setFinish(!!+e.target.value)}
            >
              <option value={0}>起点</option>
              <option value={1}>终点</option>
            </select>
            <span className="font-mono text-xs text-sky-300">
              GPS {(finish ? lap.endTime : lap.startTime).toFixed(3)} s
            </span>
          </div>

          <p>② 点击「锁定当前帧」即可开始；长录像可再选后续过线添加第二点修正漂移。</p>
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
                  className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-3 py-2 font-mono text-xs text-emerald-300"
                >
                  校准点 {i + 1} · 视频 {a.media.toFixed(3)} s ↔ GPS {a.session.toFixed(3)} s
                </div>
              ),
          )}
          {error && (
            <div role="alert" className="text-rose-300">
              {error}
            </div>
          )}
          <div className="duel-row pt-1">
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
