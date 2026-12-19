import { useEffect, useRef, useState } from 'react';
import { Crosshair, Upload } from 'lucide-react';
import { calibrate, type Anchor, type Clock, type Side } from '../telemetry/distanceVideo';
import type { LapData } from '../telemetry/types';

type Clip = {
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
  const [lapNum, setLap] = useState(selected);
  const [finish, setFinish] = useState(false);
  const [now, setNow] = useState(0);
  const [first, setFirst] = useState(clip?.first);
  const [second, setSecond] = useState(clip?.second);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const lap = laps.find((l) => l.lapNumber === lapNum) ?? laps[0];
  const seek = (time: number) => {
    const v = video.current;
    if (!v || !ready || !Number.isFinite(time)) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(v.duration, time));
    setNow(v.currentTime);
  };
  const mark = (another: boolean) => {
    const v = video.current!;
    v.pause();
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
  if (!clip) return null;
  return (
    <section className="race-panel space-y-3">
      <div className="race-head">
        <h3>
          <Crosshair size={16} />
          校准{files.split ? (side === 'ref' ? '基准录像' : '目标录像') : '整场录像'}
        </h3>
        <button onClick={close}>返回对比</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <video
          aria-label="校准画面"
          className="w-full max-h-[430px] rounded-lg bg-black"
          src={clip.url}
          controls
          playsInline
          muted
          ref={video}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (!Number.isFinite(v.duration) || v.duration <= 0) {
              setError('无法读取视频时长，请更换文件。');
              return;
            }
            setReady(true);
            v.currentTime =
              clip.first?.media ?? (files.split ? 0 : Math.min(lap.startTime, v.duration * 0.9));
          }}
          onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
          onError={() => {
            setError('无法解码，请换用浏览器支持的 MP4 视频。');
            setReady(false);
          }}
        />
        <div className="min-w-0 space-y-3">
          <div className="truncate text-slate-400">{clip.name}</div>
          <p>
            ① 拖动画面到一次过线，选中对应的圈和起点或终点。单圈剪辑如从起点开始，直接使用第 0 秒。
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
            <span className="font-mono text-sky-300">
              GPS {(finish ? lap.endTime : lap.startTime).toFixed(3)} s
            </span>
          </div>
          <div className="duel-row">
            <button disabled={!ready} onClick={() => seek(0)}>
              片头
            </button>
            <button
              disabled={!ready}
              onClick={() => seek((video.current?.currentTime ?? now) - 1 / files.fps)}
            >
              −1 帧
            </button>
            <button
              disabled={!ready}
              onClick={() => seek((video.current?.currentTime ?? now) + 1 / files.fps)}
            >
              +1 帧
            </button>
            <span className="font-mono">视频 {now.toFixed(3)} s</span>
          </div>
          <p>② 记录首个对齐点即可开始。长录像可再选一次过线，添加第二点修正线性漂移。</p>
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
                <p key={i}>
                  点 {i + 1} · 视频 {a.media.toFixed(3)} s ↔ GPS {a.session.toFixed(3)} s
                </p>
              ),
          )}
          {error && (
            <div role="alert" className="text-rose-300">
              {error}
            </div>
          )}
          <div className="duel-row">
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
