import { MovieExport } from './MovieExport';
import { singleTimeline } from '../export/timeline';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Film, Pause, Play, Scissors, Sparkles, Upload } from 'lucide-react';
import { videoLaps, currentLapAt } from '../telemetry/videoTimeline';
import { sampleAtSessionTime } from '../telemetry/analyzeSession';
import { AlignedPoint, LapData, ProcessedSample, SessionAnalytics } from '../telemetry/types';
import type { Recordings } from './VideoCalibration';

interface VideoSyncPanelProps {
  analytics: SessionAnalytics;
  files?: Recordings;
  onSyncS: (s: number | null) => void;
}

function drawHudOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sample: ProcessedSample,
  lap: LapData | null,
  alignedPoint: AlignedPoint | null,
  refLapNumber: number,
  allSamples: ProcessedSample[],
) {
  const scale = w / 1280;
  const pad = Math.round(24 * scale);

  // Top-left: Lap & Delta badge
  ctx.save();
  ctx.fillStyle = 'rgba(9, 13, 22, 0.78)';
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.lineWidth = 1.5 * scale;
  const boxW = 240 * scale;
  const boxH = 82 * scale;
  ctx.beginPath();
  ctx.roundRect(pad, pad, boxW, boxH, 10 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 ${Math.round(13 * scale)}px ui-sans-serif, system-ui`;
  ctx.fillText(
    lap ? `LAP ${lap.lapNumber} · 总长 ${Math.round(lap.distanceM)}m` : 'SESSION',
    pad + 14 * scale,
    pad + 22 * scale,
  );

  const lapElapsed = lap ? Math.max(0, sample.time - lap.startTime) : sample.time;
  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 ${Math.round(26 * scale)}px ui-monospace, SFMono-Regular, monospace`;
  ctx.fillText(`${lapElapsed.toFixed(2)}s`, pad + 14 * scale, pad + 54 * scale);

  if (alignedPoint && lap && lap.lapNumber !== refLapNumber) {
    const dt = alignedPoint.deltaT;
    ctx.fillStyle = dt >= 0 ? '#f87171' : '#4ade80';
    ctx.font = `700 ${Math.round(16 * scale)}px ui-monospace, monospace`;
    ctx.fillText(
      `vs ${refLapNumber === 0 ? 'EXT' : 'L' + refLapNumber}: ${dt >= 0 ? '+' : ''}${dt.toFixed(2)}s`,
      pad + 125 * scale,
      pad + 53 * scale,
    );
  }

  // Bottom-left: Speed + Pedal bars + G-G circle
  const panelH = 128 * scale;
  const panelW = 390 * scale;
  const py = h - pad - panelH;
  ctx.fillStyle = 'rgba(9, 13, 22, 0.8)';
  ctx.beginPath();
  ctx.roundRect(pad, py, panelW, panelH, 12 * scale);
  ctx.fill();
  ctx.stroke();

  // Speed
  ctx.fillStyle = '#f8fafc';
  ctx.font = `800 ${Math.round(44 * scale)}px ui-monospace, monospace`;
  ctx.fillText(
    Math.round(sample.speedKmh).toString().padStart(2, '0'),
    pad + 18 * scale,
    py + 58 * scale,
  );
  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 ${Math.round(13 * scale)}px ui-sans-serif, system-ui`;
  ctx.fillText('KM/H', pad + 82 * scale, py + 56 * scale);

  // State badge
  const stateMap: Record<string, { label: string; color: string }> = {
    throttle: { label: '加速 THROTTLE', color: '#22c55e' },
    braking: { label: '制动 BRAKING', color: '#ef4444' },
    coasting: { label: '推测滑行', color: '#a855f7' },
    scrub: { label: '弯中减速', color: '#f97316' },
    cruise: { label: '巡航 CRUISE', color: '#64748b' },
  };
  const st = stateMap[sample.driverState] || stateMap.cruise;
  ctx.fillStyle = st.color;
  ctx.font = `700 ${Math.round(12 * scale)}px ui-sans-serif, system-ui`;
  ctx.fillText(st.label, pad + 18 * scale, py + 86 * scale);

  // Throttle & Brake bars
  const barX = pad + 145 * scale;
  const barW = 115 * scale;
  const barH = 14 * scale;

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(barX, py + 28 * scale, barW, barH);
  ctx.fillStyle = '#22c55e';
  ctx.fillRect(barX, py + 28 * scale, (barW * sample.inferredThrottle) / 100, barH);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = `600 ${Math.round(11 * scale)}px ui-sans-serif, system-ui`;
  ctx.fillText(`推算油门 ${Math.round(sample.inferredThrottle)}%`, barX, py + 22 * scale);

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(barX, py + 68 * scale, barW, barH);
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(barX, py + 68 * scale, (barW * sample.inferredBrake) / 100, barH);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(`推算刹车 ${Math.round(sample.inferredBrake)}%`, barX, py + 62 * scale);

  // G-G Circle inside bottom-left panel
  const gCx = pad + 328 * scale;
  const gCy = py + panelH * 0.5;
  const gR = 44 * scale;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.lineWidth = 1.2 * scale;
  ctx.beginPath();
  ctx.arc(gCx, gCy, gR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(gCx, gCy, gR * 0.62, 0, Math.PI * 2);
  ctx.stroke();

  const gx = gCx + (Math.max(-1.6, Math.min(1.6, sample.latG)) / 1.6) * gR;
  const gy = gCy - (Math.max(-1.6, Math.min(1.6, sample.longG)) / 1.6) * gR;
  ctx.beginPath();
  ctx.arc(gx, gy, 5.5 * scale, 0, Math.PI * 2);
  ctx.fillStyle = '#f59e0b';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5 * scale;
  ctx.stroke();

  // Top-right: Mini Track Map
  const mapSamples = lap ? lap.samples : allSamples;
  if (mapSamples.length > 5) {
    const mapSize = 148 * scale;
    const mx0 = w - pad - mapSize;
    const my0 = pad;
    ctx.fillStyle = 'rgba(9, 13, 22, 0.72)';
    ctx.beginPath();
    ctx.roundRect(mx0, my0, mapSize, mapSize, 10 * scale);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.stroke();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of mapSamples) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const mPad = 14 * scale;
    const mScale = Math.min(
      (mapSize - mPad * 2) / Math.max(10, maxX - minX),
      (mapSize - mPad * 2) / Math.max(10, maxY - minY),
    );
    const mcx = (minX + maxX) * 0.5;
    const mcy = (minY + maxY) * 0.5;
    const toMap = (wx: number, wy: number) => ({
      x: mx0 + mapSize * 0.5 + (wx - mcx) * mScale,
      y: my0 + mapSize * 0.5 - (wy - mcy) * mScale,
    });

    ctx.beginPath();
    mapSamples.forEach((p, i) => {
      const pt = toMap(p.x, p.y);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.65)';
    ctx.lineWidth = 2.5 * scale;
    ctx.stroke();

    const cur = toMap(sample.x, sample.y);
    ctx.beginPath();
    ctx.arc(cur.x, cur.y, 5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8 * scale;
    ctx.stroke();
  }

  ctx.restore();
}

export const VideoSyncPanel: React.FC<VideoSyncPanelProps> = ({ analytics, files, onSyncS }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sharedClip = files?.ref.clip;
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localFile, setLocalFile] = useState<File>();
  useEffect(
    () => () => {
      if (localUrl) URL.revokeObjectURL(localUrl);
    },
    [localUrl],
  );
  const videoUrl = sharedClip?.url ?? localUrl;
  const videoFile = sharedClip?.file ?? localFile;

  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [currentVideoTime, setCurrentVideoTime] = useState<number>(0);
  const [fineCenter, setFineCenter] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // sessionTime = videoTime + syncOffsetSec (auto-sync with calibrated dual clock when present)
  const calibratedOffset = sharedClip?.clock
    ? Number((-sharedClip.clock.offset / (sharedClip.clock.scale || 1)).toFixed(3))
    : 0;
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(calibratedOffset);
  useEffect(() => {
    if (sharedClip?.clock) {
      setSyncOffsetSec(
        Number((-sharedClip.clock.offset / (sharedClip.clock.scale || 1)).toFixed(3)),
      );
    }
  }, [sharedClip?.clock]);

  const [showHud, setShowHud] = useState<boolean>(true);
  const validLaps = videoLaps(analytics.laps);
  const firstLapNum = validLaps[0]?.lapNumber ?? analytics.targetLapNumber;
  const [lockLapNum, setLockLapNum] = useState<number>(firstLapNum);

  // Clipping state
  const [clipInSec, setClipInSec] = useState<number>(0);
  const [clipOutSec, setClipOutSec] = useState<number>(15);
  useEffect(() => {
    setLockLapNum(firstLapNum);
  }, [firstLapNum]);

  const findLapAndAligned = useCallback(
    (sessionTime: number) => {
      const lap = currentLapAt(analytics.laps, sessionTime);
      let aligned: AlignedPoint | null = null;
      if (lap && lap.lapNumber === analytics.targetLapNumber) {
        const elapsed = sessionTime - lap.startTime;
        aligned =
          analytics.alignedPoints.reduce((best, cur) =>
            Math.abs(cur.targetTime - elapsed) < Math.abs(best.targetTime - elapsed) ? cur : best,
          ) || null;
      }
      return { lap, aligned };
    },
    [analytics],
  );

  const renderHudFrame = useCallback(
    (vTime: number) => {
      const canvas = hudCanvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video) return;

      const w = video.clientWidth || 640;
      const h = video.clientHeight || 360;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const sessionTime = vTime + syncOffsetSec;
      const sample = sampleAtSessionTime(analytics.allSamples, sessionTime);
      if (!sample) return;

      const { lap, aligned } = findLapAndAligned(sessionTime);
      if (aligned) {
        onSyncS(aligned.s);
      }

      if (showHud) {
        drawHudOverlay(
          ctx,
          w,
          h,
          sample,
          lap,
          aligned,
          analytics.referenceLapNumber,
          analytics.allSamples,
        );
      }
    },
    [analytics, syncOffsetSec, showHud, findLapAndAligned, onSyncS],
  );

  // requestVideoFrameCallback loop for sub-frame HUD synchronization
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    let handle: number | null = null;
    let rafHandle: number | null = null;
    const vAny = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, meta: { mediaTime: number }) => void,
      ) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };

    const tickRvfc = (_now: number, meta: { mediaTime: number }) => {
      setCurrentVideoTime(meta.mediaTime);
      renderHudFrame(meta.mediaTime);
      if (vAny.requestVideoFrameCallback) {
        handle = vAny.requestVideoFrameCallback(tickRvfc);
      }
    };

    const tickRaf = () => {
      setCurrentVideoTime(video.currentTime);
      renderHudFrame(video.currentTime);
      if (!video.paused && !video.ended) {
        rafHandle = requestAnimationFrame(tickRaf);
      }
    };

    if (vAny.requestVideoFrameCallback) {
      handle = vAny.requestVideoFrameCallback(tickRvfc);
    } else {
      rafHandle = requestAnimationFrame(tickRaf);
    }

    return () => {
      if (handle !== null && vAny.cancelVideoFrameCallback) {
        vAny.cancelVideoFrameCallback(handle);
      }
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
    };
  }, [videoUrl, renderHudFrame]);

  // Redraw when paused and offset or showHud changes
  useEffect(() => {
    if (videoRef.current && videoUrl) {
      renderHudFrame(videoRef.current.currentTime);
    }
  }, [syncOffsetSec, showHud, videoUrl, renderHudFrame]);

  const handleVideoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setClipInSec(0);
    setVideoDuration(0);
    setCurrentVideoTime(0);
    setFineCenter(0);
    const url = URL.createObjectURL(file);
    if (files) {
      files.ref.set({ file, url, name: file.name });
    } else {
      setLocalUrl(url);
      setLocalFile(file);
    }
    setSyncOffsetSec(0);
    setIsPlaying(false);
  };

  const seekVideo = (targetTime: number, recenter = false) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(targetTime)) return;
    v.pause();
    const clamped = Math.max(0, Math.min(videoDuration || v.duration || 0, targetTime));
    v.currentTime = clamped;
    setCurrentVideoTime(clamped);
    renderHudFrame(clamped);
    if (recenter || Math.abs(clamped - fineCenter) > 4.8) {
      setFineCenter(clamped);
    }
  };

  const nudgeOffset = (deltaSec: number) => {
    setSyncOffsetSec((prev) => Number((prev + deltaSec).toFixed(4)));
  };

  const alignMotionStart = () => {
    const movingSample = analytics.allSamples.find((s) => s.speedKmh >= 12);
    const vTime = videoRef.current?.currentTime ?? 0;
    if (movingSample) {
      setSyncOffsetSec(Number((movingSample.time - vTime).toFixed(3)));
    }
  };

  const lockCurrentFrameToLapStart = () => {
    const lap = videoLaps(analytics.laps).find((l) => l.lapNumber === lockLapNum);
    const vTime = videoRef.current?.currentTime ?? 0;
    if (lap) {
      setSyncOffsetSec(Number((lap.startTime - vTime).toFixed(3)));
    }
  };

  const setClipToLap = (lapNumber: number) => {
    const lap = videoLaps(analytics.laps).find((l) => l.lapNumber === lapNumber);
    if (!lap) return;
    const inSec = Math.max(0, lap.startTime - syncOffsetSec);
    const outSec = Math.min(
      videoDuration || lap.endTime - syncOffsetSec,
      lap.endTime - syncOffsetSec,
    );
    setClipInSec(Number(inSec.toFixed(2)));
    setClipOutSec(Number(outSec.toFixed(2)));
    if (videoRef.current) {
      videoRef.current.currentTime = inSec;
    }
  };

  const startSec = Math.max(0, clipInSec);
  const endSec = Math.min(videoDuration, clipOutSec);

  return (
    <div className="space-y-4">
      {/* Video Upload / Status Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex items-center gap-2.5">
          <Film className="h-5 w-5 text-amber-400" />
          <div>
            <div className="text-sm font-semibold text-slate-100">
              DJI Osmo Nano 视频同步与遥测叠加剪辑台
            </div>
            <div className="text-xs text-slate-400">
              本地读取 MP4/MOV，支持单圈 HUD 剪辑、原声和 1080p 60 fps 导出。
            </div>
          </div>
        </div>
        <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400">
          <Upload className="h-4 w-4" />
          {videoUrl ? '更换视频文件' : '导入 Osmo Nano 视频'}
          <input type="file" accept="video/*" onChange={handleVideoFile} className="hidden" />
        </label>
      </div>

      {!videoUrl ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-900/40 px-6 py-12 text-center">
          <Film className="h-10 w-10 text-slate-500" />
          <p className="mt-3 text-sm font-medium text-slate-200">
            导入你的 Osmo Nano 车载 MP4 视频即可开始时间轴同步
          </p>
          <p className="mt-1 max-w-lg text-xs text-slate-400">
            推荐对齐技巧：拖动视频到任意一圈刚刚压过起点线的瞬间，点击「以当前帧对齐过线瞬间」，再对照后续过线检查漂移。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Video + HUD Canvas */}
          <div className="space-y-3 lg:col-span-8">
            <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-black">
              <video
                ref={videoRef}
                src={videoUrl}
                controls
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration || 0;
                  setVideoDuration(dur);
                  setClipOutSec(Number(Math.min(dur, 48).toFixed(2)));
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onSeeked={(e) => {
                  setCurrentVideoTime(e.currentTarget.currentTime);
                  renderHudFrame(e.currentTarget.currentTime);
                }}
                className="w-full max-h-[480px] object-contain"
              />
              <canvas
                ref={hudCanvasRef}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            </div>

            <div className="scrubber-box space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => seekVideo(currentVideoTime - 5, true)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    −5s
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime - 1, true)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    −1s
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime - 0.1)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    −0.1s
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime - 1 / (files?.fps || 60))}
                    className="rounded bg-slate-800 px-2 py-1 text-amber-300 hover:bg-slate-700"
                  >
                    −1帧
                  </button>
                  <button
                    onClick={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      if (v.paused) void v.play();
                      else {
                        v.pause();
                        setFineCenter(v.currentTime);
                      }
                    }}
                    className="flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {isPlaying ? '暂停' : '播放'}
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime + 1 / (files?.fps || 60))}
                    className="rounded bg-slate-800 px-2 py-1 text-amber-300 hover:bg-slate-700"
                  >
                    +1帧
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime + 0.1)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    +0.1s
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime + 1, true)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    +1s
                  </button>
                  <button
                    onClick={() => seekVideo(currentVideoTime + 5, true)}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    +5s
                  </button>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={showHud}
                    onChange={(e) => setShowHud(e.target.checked)}
                    className="accent-amber-500"
                  />
                  显示 HUD 叠加
                </label>
              </div>
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-sky-300">
                  <span>
                    局部精调滑轨（±5s · 当前 {currentVideoTime.toFixed(3)}s / {videoDuration.toFixed(2)}s）
                  </span>
                  <button
                    type="button"
                    className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200"
                    onClick={() => setFineCenter(currentVideoTime)}
                  >
                    居中当前帧
                  </button>
                </div>
                <input
                  type="range"
                  aria-label="单圈视频精调进度"
                  className="scrubber-range is-fine"
                  min={Math.max(0, fineCenter - 5)}
                  max={Math.max(Math.max(0, fineCenter - 5) + 0.1, Math.min(videoDuration || 10, fineCenter + 5))}
                  step={0.005}
                  value={Math.max(
                    Math.max(0, fineCenter - 5),
                    Math.min(Math.min(videoDuration || 10, fineCenter + 5), currentVideoTime),
                  )}
                  onChange={(e) => seekVideo(+e.target.value, false)}
                />
              </div>
            </div>
          </div>

          {/* Sync & Clip Controls */}
          <div className="space-y-3 lg:col-span-4">
            {/* Timeline Alignment Box */}
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                  <Crosshair className="h-4 w-4 text-amber-400" />
                  时间轴精准对齐
                </span>
                <span className="font-mono text-xs text-amber-400">
                  Offset: {syncOffsetSec >= 0 ? '+' : ''}
                  {syncOffsetSec.toFixed(3)}s
                </span>
              </div>

              {/* 1-click Start/Finish Lock */}
              <div className="space-y-2 rounded-lg bg-slate-950/70 p-2.5">
                <div className="text-[11px] text-slate-400">
                  最准方法：把视频停在某圈过起终点线的那一帧，点击锁定：
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={lockLapNum}
                    onChange={(e) => setLockLapNum(Number(e.target.value))}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
                  >
                    {videoLaps(analytics.laps).map((l) => (
                      <option key={l.lapNumber} value={l.lapNumber}>
                        第 L{l.lapNumber} 圈 ({l.lapTime.toFixed(2)}s)
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={lockCurrentFrameToLapStart}
                    className="flex-1 rounded bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
                  >
                    当前帧锁定为过线瞬间
                  </button>
                </div>
                <button
                  onClick={alignMotionStart}
                  className="flex w-full items-center justify-center gap-1.5 rounded bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  备选：将当前帧对齐 GPS 起步时刻 (&gt;12km/h)
                </button>
              </div>

              {/* Sub-frame trim */}
              <div>
                <div className="mb-1.5 text-[11px] text-slate-400">
                  帧级偏移微调（±1帧 = ±16.6ms @60fps）
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                  <button
                    onClick={() => nudgeOffset(-1)}
                    className="rounded bg-slate-800 py-1 font-mono text-slate-200 hover:bg-slate-700"
                  >
                    -1.0s
                  </button>
                  <button
                    onClick={() => nudgeOffset(-0.1)}
                    className="rounded bg-slate-800 py-1 font-mono text-slate-200 hover:bg-slate-700"
                  >
                    -100ms
                  </button>
                  <button
                    onClick={() => nudgeOffset(-1 / 60)}
                    className="rounded bg-slate-800 py-1 font-mono text-amber-300 hover:bg-slate-700"
                  >
                    -1 帧
                  </button>
                  <button
                    onClick={() => nudgeOffset(1)}
                    className="rounded bg-slate-800 py-1 font-mono text-slate-200 hover:bg-slate-700"
                  >
                    +1.0s
                  </button>
                  <button
                    onClick={() => nudgeOffset(0.1)}
                    className="rounded bg-slate-800 py-1 font-mono text-slate-200 hover:bg-slate-700"
                  >
                    +100ms
                  </button>
                  <button
                    onClick={() => nudgeOffset(1 / 60)}
                    className="rounded bg-slate-800 py-1 font-mono text-amber-300 hover:bg-slate-700"
                  >
                    +1 帧
                  </button>
                </div>
              </div>
            </div>

            {/* Clipping & Export Box */}
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                <Scissors className="h-4 w-4 text-emerald-400" />
                单圈自动剪辑与遥测导出
              </div>

              <div className="flex flex-wrap gap-1.5">
                {videoLaps(analytics.laps).map((l) => (
                  <button
                    key={l.lapNumber}
                    onClick={() => setClipToLap(l.lapNumber)}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-mono text-slate-300 hover:border-amber-500 hover:text-amber-300"
                  >
                    截取 L{l.lapNumber}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-400">入点 In (s)</label>
                  <div className="mt-1 flex gap-1">
                    <input
                      type="number"
                      step="0.1"
                      value={clipInSec}
                      onChange={(e) => setClipInSec(parseFloat(e.target.value) || 0)}
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200"
                    />
                    <button
                      onClick={() => setClipInSec(Number(currentVideoTime.toFixed(2)))}
                      className="rounded bg-slate-800 px-2 text-[10px] text-slate-300 hover:bg-slate-700"
                    >
                      当前
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400">出点 Out (s)</label>
                  <div className="mt-1 flex gap-1">
                    <input
                      type="number"
                      step="0.1"
                      value={clipOutSec}
                      onChange={(e) => setClipOutSec(parseFloat(e.target.value) || 0)}
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200"
                    />
                    <button
                      onClick={() => setClipOutSec(Number(currentVideoTime.toFixed(2)))}
                      className="rounded bg-slate-800 px-2 text-[10px] text-slate-300 hover:bg-slate-700"
                    >
                      当前
                    </button>
                  </div>
                </div>
              </div>

              {videoFile && (
                <MovieExport
                  key={videoUrl}
                  pause={() => videoRef.current?.pause()}
                  duration={() => Math.max(0, endSec - startSec)}
                  create={() => ({
                    ref: videoFile,
                    timeline: singleTimeline(startSec, endSec),
                    name: 'apexkart-' + startSec.toFixed(2) + 's-' + endSec.toFixed(2) + 's',
                    paint: showHud
                      ? (ctx, _s, media) => {
                          const sessionTime = media + syncOffsetSec;
                          const sample = sampleAtSessionTime(analytics.allSamples, sessionTime);
                          if (!sample) return;
                          const { lap, aligned } = findLapAndAligned(sessionTime);
                          drawHudOverlay(
                            ctx,
                            1920,
                            1080,
                            sample,
                            lap,
                            aligned,
                            analytics.referenceLapNumber,
                            analytics.allSamples,
                          );
                        }
                      : undefined,
                  })}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
