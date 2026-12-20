import { MovieExport } from './MovieExport';
import { dualTimeline } from '../export/timeline';
import { duelOverlay } from '../export/duelOverlay';
import { useMemo, useState, type ReactNode } from 'react';
import { Download, Pause, Play, Repeat2, StepBack, StepForward, X } from 'lucide-react';
import { videoLaps } from '../telemetry/videoTimeline';
import {
  frameAt,
  overlap,
  videoTiming,
  type Span,
  type Side,
  type Clock,
  type VideoTiming,
} from '../telemetry/distanceVideo';
import { useDistancePlayer } from './useDistancePlayer';
import type { AlignedPoint, LapData, SessionAnalytics } from '../telemetry/types';
import { Alignment, ImportClip, type Recordings } from './VideoCalibration';

const signed = (v: number, n = 3) => (v >= 0 ? '+' : '') + v.toFixed(n);
const sides = ['ref', 'target'] as const;
const labels = { ref: '基准', target: '目标' };
const colors = { ref: '#7cb9ec', target: '#efb164' };
type Region = Span & { name: string };
type Props = {
  session: SessionAnalytics;
  files: Recordings;
  region?: Region;
  editing?: Side;
  onEdit?: (side?: Side) => void;
  onRef: (v: number) => void;
  onTarget: (v: number) => void;
};

function route(grid: AlignedPoint[], side: Side) {
  const line = grid.filter((_, i) => i % Math.max(1, Math.floor(grid.length / 700)) === 0);
  const xs = line.map((p) => p[`${side}X`]),
    ys = line.map((p) => -p[`${side}Y`]);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const w = Math.max(...xs) - x,
    h = Math.max(...ys) - y;
  const unit = Math.max(w / 330, h / 165, 0.1);
  return {
    path: xs.map((v, i) => v + ',' + ys[i]).join(' '),
    unit,
    view: [x - unit * 18, y - unit * 18, w + unit * 36, h + unit * 36].join(' '),
  };
}

function SpeedPlot({
  grid,
  span,
  s,
  seek,
}: {
  grid: AlignedPoint[];
  span: Span;
  s: number;
  seek: (s: number) => void;
}) {
  const paths = useMemo(() => {
    const rows = grid.filter((p) => p.s >= span.start && p.s <= span.end);
    const data = rows.filter((_, i) => i % Math.max(1, Math.floor(rows.length / 1000)) === 0);
    const speeds = data.flatMap((p) => [p.refSpeedKmh, p.targetSpeedKmh]);
    const lo = Math.min(...speeds),
      range = Math.max(1, Math.max(...speeds) - lo);
    return sides.map((side) =>
      data
        .map(
          (p) =>
            (((p.s - span.start) * 1000) / Math.max(0.001, span.end - span.start)).toFixed(2) +
            ',' +
            (40 - (34 * (p[`${side}SpeedKmh`] - lo)) / range).toFixed(2),
        )
        .join(' '),
    );
  }, [grid, span.start, span.end]);
  const cursor = ((s - span.start) * 1000) / Math.max(0.001, span.end - span.start);
  const pct = Math.max(0, Math.min(100, (cursor / 1000) * 100));
  return (
    <div className="duel-plot" title="按住或点击速度曲线任意位置拖动双圈同步进度">
      <svg
        viewBox="0 0 1000 44"
        preserveAspectRatio="none"
        className="h-10 w-full block"
        aria-label="双圈速度曲线与同步进度条"
      >
        {sides.map((side, i) => (
          <polyline
            key={side}
            points={paths[i]}
            stroke={colors[side]}
            fill="none"
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path
          d={'M' + cursor + ' 0v44'}
          stroke="white"
          strokeWidth="1.6"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="duel-progress-rail" aria-hidden="true">
        <div className="duel-progress-fill" style={{ width: `${pct}%` }} />
        <div className="duel-progress-thumb" style={{ left: `${pct}%` }} />
      </div>
      <input
        type="range"
        aria-label="赛道距离"
        min={span.start}
        max={span.end}
        step="any"
        value={s}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            seek(s + (e.key === 'ArrowLeft' ? -0.5 : 0.5));
          }
        }}
        onChange={(e) => seek(+e.target.value)}
      />
    </div>
  );
}

type SyncTools = {
  globalOffset: number;
  scale: number;
  targetTrim: number;
  nudgeGlobal: (dt: number) => void;
  nudgeTarget: (dt: number) => void;
  resetTargetTrim: () => void;
  lockUnityScale: (currentSessionTime: number) => void;
};

type Pair = { ref: VideoTiming; target: VideoTiming; live: boolean };

function Player({
  session: g,
  laps,
  files,
  pair,
  span,
  title,
  onRef,
  onTarget,
  turnBar,
  fileTools,
  syncTools,
}: {
  session: SessionAnalytics;
  laps: LapData[];
  files: Recordings;
  pair: Pair;
  span: Span;
  title: string;
  onRef: (v: number) => void;
  onTarget: (v: number) => void;
  turnBar: ReactNode;
  fileTools: ReactNode;
  syncTools?: SyncTools;
}) {
  const { ref, target, live } = pair;
  const player = useDistancePlayer(ref, target, span, live);
  const { s, seek } = player;
  const [exportOpen, setExportOpen] = useState(false);
  const [nudgeTargetMode, setNudgeTargetMode] = useState<'target' | 'global'>('target');
  const frame = frameAt(g.alignedPoints, s);
  const maps = useMemo(
    () => ({ ref: route(g.alignedPoints, 'ref'), target: route(g.alignedPoints, 'target') }),
    [g],
  );
  const selected = g.corners.find((t) => t.id === title);
  const turn = selected ?? g.corners.find((t) => s >= t.entryS && s <= t.exitS);
  const step = (sign: number) => seek(ref.positionAt(ref.timeAt(s) + sign / files.fps));
  const loss = frame.delta - frameAt(g.alignedPoints, span.start).delta;
  const frameStep = 1 / files.fps;
  const refLapObj = g.laps.find((l) => l.lapNumber === g.referenceLapNumber);
  const targetLapObj = g.laps.find((l) => l.lapNumber === g.targetLapNumber);
  const lapDelta = refLapObj && targetLapObj ? targetLapObj.lapTime - refLapObj.lapTime : null;
  const currentRefSessionTime = (refLapObj?.startTime ?? 0) + frame.ref.time;
  const hasScaleDrift = !!syncTools && Math.abs(syncTools.scale - 1) > 0.001;
  const driftMsPerLap = syncTools
    ? Math.round((syncTools.scale - 1) * (refLapObj?.lapTime ?? 48) * 1000)
    : 0;
  const canSelect = laps.length > 1;

  return (
    <div className="duel-player-shell">
      {/* Core Hero: Two Side-by-Side Unobstructed Videos with Single-Source Lap Selectors on Top */}
      <div className="duel-lanes-grid">
        {sides.map((side) => {
          const lane = frame[side],
            map = maps[side];
          const clip = files.split ? files[side].clip : files.ref.clip;
          const isRef = side === 'ref';
          const lap = isRef ? g.referenceLapNumber : g.targetLapNumber;
          return (
            <section className="duel-lane" key={side} style={{ color: colors[side] }}>
              {/* Single-source title + lap selector directly above each video */}
              <div className="duel-lane-head">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-xs shrink-0">{labels[side]}</span>
                  <select
                    className="duel-lap-select"
                    aria-label={'视频' + labels[side] + '圈'}
                    value={lap}
                    disabled={!canSelect}
                    onChange={(e) => (isRef ? onRef : onTarget)(+e.target.value)}
                  >
                    {laps.map((l) => (
                      <option key={l.lapNumber} value={l.lapNumber}>
                        L{l.lapNumber} · {l.lapTime.toFixed(3)}s
                        {g.bestLapNumber === l.lapNumber ? ' PB' : ''}
                      </option>
                    ))}
                  </select>
                  {!isRef && lapDelta !== null && (
                    <span
                      className={
                        'font-mono text-xs shrink-0 ' +
                        (lapDelta >= 0 ? 'text-rose-400' : 'text-emerald-400')
                      }
                    >
                      {signed(lapDelta)}s
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs text-neutral-300 shrink-0">
                  {lane.time.toFixed(3)} s
                </span>
              </div>

              {/* 100% Unobstructed Video Viewport (no floating speed box / timestamp / minimap covering video!) */}
              <div className="duel-screen">
                {live ? (
                  <video
                    muted
                    playsInline
                    preload="auto"
                    disablePictureInPicture
                    aria-label={labels[side] + '画面'}
                    ref={isRef ? player.left : player.right}
                    src={clip?.url}
                    onLoadedMetadata={player.align}
                    onError={player.fail}
                  />
                ) : (
                  <svg
                    className="duel-map"
                    viewBox={map.view}
                    aria-label={labels[side] + '走线'}
                  >
                    <polyline
                      points={map.path}
                      fill="none"
                      stroke="#35445c"
                      strokeWidth={map.unit * 9}
                      strokeLinejoin="round"
                    />
                    <polyline
                      points={map.path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={map.unit * 2}
                      strokeLinejoin="round"
                    />
                    <circle
                      cx={lane.x}
                      cy={-lane.y}
                      r={map.unit * 7}
                      stroke="white"
                      fill="currentColor"
                      strokeWidth={map.unit * 2}
                    />
                  </svg>
                )}
              </div>

              {/* Clean Telemetry Strip Below Video (Speed + Pedals + G-G + Mini Track Map, 0% occlusion!) */}
              <div className="duel-data-v2">
                <div className="duel-speed-readout">
                  <b>{lane.speed.toFixed(1)}</b>
                  <span>km/h</span>
                </div>
                <div className="grid gap-0.5 min-w-0">
                  <span>油门 {Math.round(lane.throttle)}%</span>
                  <meter min="0" max="100" value={lane.throttle} />
                </div>
                <div className="grid gap-0.5 min-w-0">
                  <span>制动 {Math.round(lane.brake)}%</span>
                  <meter min="0" max="100" value={lane.brake} />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <svg width="30" height="30" viewBox="-21 -21 42 42" aria-label="横纵向加速度">
                    <circle r="19" stroke="#52525b" fill="#09090b" />
                    <path d="M-19 0H19 M0 -19V19" stroke="#27272a" />
                    <circle
                      r="3.4"
                      fill="white"
                      cx={-Math.max(-16, Math.min(16, lane.lat * 10))}
                      cy={-Math.max(-16, Math.min(16, lane.long * 10))}
                    />
                  </svg>
                  <span className="text-[10.5px] leading-tight text-neutral-400">
                    横 {signed(lane.lat, 2)}g
                    <br />纵 {signed(lane.long, 2)}g
                  </span>
                </div>
                {live && (
                  <svg
                    className="duel-inline-map"
                    viewBox={map.view}
                    aria-label={labels[side] + '赛道位置'}
                  >
                    <polyline
                      points={map.path}
                      fill="none"
                      stroke="#3f3f46"
                      strokeWidth={map.unit * 7}
                      strokeLinejoin="round"
                    />
                    <polyline
                      points={map.path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={map.unit * 2.5}
                      strokeLinejoin="round"
                    />
                    <circle
                      cx={lane.x}
                      cy={-lane.y}
                      r={map.unit * 10}
                      stroke="white"
                      fill="currentColor"
                      strokeWidth={map.unit * 2.5}
                    />
                  </svg>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Bottom Dock: Playback + Corner Selector + Speed-Curve Progress Bar + Bottom-Right File Tools */}
      <div className="race-panel duel-controls-panel">
        <div className="race-head">
          <div className="duel-row">
            <button className="race-primary" onClick={player.toggle}>
              {player.playing ? <Pause size={14} /> : <Play size={14} />}
              {player.playing ? '暂停' : '同步播放'}
            </button>
            <button aria-label="上一帧" onClick={() => step(-1)}>
              <StepBack size={14} />
            </button>
            <button aria-label="下一帧" onClick={() => step(1)}>
              <StepForward size={14} />
            </button>
            <select
              aria-label="播放速度"
              value={player.speed}
              onChange={(e) => player.setSpeed(+e.target.value)}
            >
              {[0.25, 0.5, 1, 1.5, 2].map((v) => (
                <option key={v} value={v}>
                  {v}×
                </option>
              ))}
            </select>
            <button aria-pressed={player.loop} onClick={() => player.setLoop(!player.loop)}>
              <Repeat2 size={13} />
              循环
            </button>
            <span className="hidden xl:inline-block h-4 w-px bg-neutral-800 mx-0.5" />
            {turnBar}
          </div>

          <div className="duel-row font-mono text-xs shrink-0">
            <strong className="text-sm text-white">
              {turn?.id ?? '直道'} · {s.toFixed(1)} m
            </strong>
            <span className={frame.delta > 0 ? 'text-rose-300' : 'text-emerald-300'}>
              全圈 Δ {signed(frame.delta)} s
            </span>
            <span>区间 Δ {signed(loss)} s</span>
            <span>差 {signed(frame.speedDiff, 1)} km/h</span>
          </div>
        </div>

        <SpeedPlot grid={g.alignedPoints} span={span} s={s} seek={seek} />

        {player.error && (
          <div role="alert" className="text-xs text-rose-300">
            {player.error}
          </div>
        )}

        {/* Bottom Utility Row: Sleek Single-Group Alignment Stepper (left) + Video Tools (bottom-right) */}
        <div className="duel-utility-row">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {live && syncTools ? (
              <>
                {hasScaleDrift && (
                  <button
                    type="button"
                    className="race-primary"
                    title={`双点时钟比例偏差 ${syncTools.scale.toFixed(4)}×（每圈约 ${driftMsPerLap} ms）`}
                    onClick={() => syncTools.lockUnityScale(currentRefSessionTime)}
                  >
                    锁定 1.000× 消漂移
                  </button>
                )}
                <div className="sync-compact-bar">
                  <div className="sync-mode-switch" role="group" aria-label="对齐微调对象">
                    <button
                      type="button"
                      aria-pressed={nudgeTargetMode === 'target'}
                      onClick={() => setNudgeTargetMode('target')}
                      title="左侧基准视频不动，仅单独微调右侧目标视频画面"
                    >
                      仅右侧
                    </button>
                    <button
                      type="button"
                      aria-pressed={nudgeTargetMode === 'global'}
                      onClick={() => setNudgeTargetMode('global')}
                      title="同时平移左右两侧视频与遥测数据的整体偏移"
                    >
                      整体
                    </button>
                  </div>
                  <div className="sync-stepper" role="group" aria-label="时间微调步进">
                    <button
                      type="button"
                      onClick={() =>
                        nudgeTargetMode === 'target'
                          ? syncTools.nudgeTarget(-0.1)
                          : syncTools.nudgeGlobal(-0.1)
                      }
                    >
                      −0.1s
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        nudgeTargetMode === 'target'
                          ? syncTools.nudgeTarget(-frameStep)
                          : syncTools.nudgeGlobal(-frameStep)
                      }
                    >
                      −1帧
                    </button>
                    <span className="sync-stepper-val">
                      {nudgeTargetMode === 'target'
                        ? `${signed(syncTools.targetTrim, 2)}s`
                        : '整体'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        nudgeTargetMode === 'target'
                          ? syncTools.nudgeTarget(frameStep)
                          : syncTools.nudgeGlobal(frameStep)
                      }
                    >
                      +1帧
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        nudgeTargetMode === 'target'
                          ? syncTools.nudgeTarget(0.1)
                          : syncTools.nudgeGlobal(0.1)
                      }
                    >
                      +0.1s
                    </button>
                  </div>
                  {nudgeTargetMode === 'target' && Math.abs(syncTools.targetTrim) > 0.001 && (
                    <button
                      type="button"
                      className="sync-reset-link"
                      onClick={syncTools.resetTargetTrim}
                    >
                      归零
                    </button>
                  )}
                </div>
              </>
            ) : (
              <span className="text-[11px] text-neutral-500">
                拖动速度曲线同步定位 · 点上方「导入本地录像」即可同步实拍画面
              </span>
            )}
          </div>

          <div className="duel-row shrink-0">
            {fileTools}
            {live && (
              <button type="button" onClick={() => setExportOpen(true)}>
                <Download size={13} />
                导出 MP4
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Compact Export Modal (takes 0px layout height until clicked) */}
      {live && exportOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setExportOpen(false)}
        >
          <div className="w-full max-w-xl space-y-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-end">
              <button
                type="button"
                className="ghost"
                aria-label="关闭导出窗口"
                onClick={() => setExportOpen(false)}
              >
                <X size={14} />
                关闭
              </button>
            </div>
            <MovieExport
              dual
              pause={() => seek(s)}
              duration={(sound) => dualTimeline(pair, span, sound).duration}
              create={(sound) => ({
                ref: files.ref.clip!.file,
                target: (files.split ? files.target : files.ref).clip!.file,
                timeline: dualTimeline(pair, span, sound),
                name:
                  'apexkart-L' +
                  g.referenceLapNumber +
                  '-vs-L' +
                  g.targetLapNumber +
                  '-' +
                  Math.round(span.start) +
                  'm-' +
                  Math.round(span.end) +
                  'm',
                paint: duelOverlay(g, span, title),
              })}
            />
          </div>
        </div>
      )}
    </div>
  );
}

const virtual: Clock = { offset: 0, scale: 1, duration: Number.MAX_SAFE_INTEGER };
function makePair(
  g: SessionAnalytics,
  ref: LapData,
  target: LapData,
  a?: Clock,
  b?: Clock,
  targetTrim = 0,
): Pair {
  const live = !!a && !!b;
  const targetClock = live && b ? { ...b, offset: b.offset + targetTrim } : virtual;
  return {
    live,
    ref: videoTiming(g.alignedPoints, 'ref', ref, live ? a : virtual),
    target: videoTiming(g.alignedPoints, 'target', target, targetClock),
  };
}

export function DistanceComparison({
  session: g,
  files,
  region,
  editing: controlledEditing,
  onEdit,
  onRef,
  onTarget,
}: Props) {
  const laps = videoLaps(g.laps);
  const ref = laps.find((l) => l.lapNumber === g.referenceLapNumber);
  const target = laps.find((l) => l.lapNumber === g.targetLapNumber) ?? laps[0];
  const [localEditing, setLocalEditing] = useState<Side>();
  const editing = onEdit ? controlledEditing : localEditing;
  const edit = onEdit ?? setLocalEditing;
  const [range, choose] = useState<Region | undefined>(region);
  const [targetTrim, setTargetTrim] = useState(0);
  const a = files.ref.clip,
    b = files.split ? files.target.clip : a;
  const pair = useMemo(
    () => (ref && ref !== target ? makePair(g, ref, target, a?.clock, b?.clock, targetTrim) : null),
    [g, ref, target, a, b, targetTrim],
  );
  const syncTools: SyncTools | undefined =
    a?.clock && b?.clock
      ? {
          globalOffset: a.clock.offset,
          scale: a.clock.scale,
          targetTrim,
          nudgeGlobal: (dt: number) => {
            if (a.clock) {
              files.ref.set({
                ...a,
                clock: { ...a.clock, offset: a.clock.offset + dt },
                first: a.first ? { ...a.first, media: a.first.media + dt } : undefined,
                second: a.second ? { ...a.second, media: a.second.media + dt } : undefined,
              });
            }
            if (files.split && files.target.clip?.clock) {
              const tc = files.target.clip;
              files.target.set({
                ...tc,
                clock: { ...tc.clock!, offset: tc.clock!.offset + dt },
                first: tc.first ? { ...tc.first, media: tc.first.media + dt } : undefined,
                second: tc.second ? { ...tc.second, media: tc.second.media + dt } : undefined,
              });
            }
          },
          nudgeTarget: (dt: number) => setTargetTrim((v) => +(v + dt).toFixed(4)),
          resetTargetTrim: () => setTargetTrim(0),
          lockUnityScale: (currentSessionTime: number) => {
            if (!a.clock) return;
            const currentMedia = a.clock.offset + currentSessionTime * a.clock.scale;
            const fixedOffset = currentMedia - currentSessionTime;
            files.ref.set({
              ...a,
              second: undefined,
              first: { session: currentSessionTime, media: currentMedia },
              clock: { ...a.clock, scale: 1, offset: fixedOffset },
            });
          },
        }
      : undefined;
  const lapEnd = g.alignedPoints.at(-1)!.s;
  const current = range ?? { start: 0, end: lapEnd, name: '全圈' };
  const span = pair && overlap(current, pair.ref, pair.target);
  const worst = g.review.turns.filter((t) => t.delta > 0.0005).sort((a, b) => b.delta - a.delta)[0];
  const canSelect = laps.length > 1;
  const load = (side: Side, file: File) => {
    files[side].set({ file, url: URL.createObjectURL(file), name: file.name });
    edit(side);
  };

  const turnBar = (
    <div className="duel-row">
      <button aria-pressed={!range} onClick={() => choose(undefined)}>
        全圈
      </button>
      {g.review.turns.map((t) => (
        <button
          key={t.id}
          aria-pressed={range?.start === t.start && range?.end === t.end}
          onClick={() => choose({ ...t, name: t.id })}
        >
          {t.id}
        </button>
      ))}
      {worst && (
        <button onClick={() => choose({ ...worst, name: worst.id })} title={`损失最大 ${worst.id}`}>
          最慢 {worst.id}
        </button>
      )}
      {region && region.name.includes('–') && (
        <button aria-pressed={range === region} onClick={() => choose(region)}>
          {region.name}
        </button>
      )}
    </div>
  );

  const fileTools = (
    <>
      <select
        aria-label="录像来源"
        value={+files.split}
        disabled={!!editing}
        onChange={(e) => files.setSplit(!!+e.target.value)}
      >
        <option value={0}>整场录像</option>
        <option value={1}>两段录像</option>
      </select>
      <select
        aria-label="步进帧率"
        value={files.fps}
        onChange={(e) => files.setFps(+e.target.value)}
      >
        {[24, 25, 29.97, 30, 50, 59.94, 60, 120].map((n) => (
          <option key={n} value={n}>
            {n}fps
          </option>
        ))}
      </select>
      {sides
        .filter((side) => files.split || side === 'ref')
        .map((side) => {
          const file = files[side].clip;
          if (!file) return null;
          const label = files.split ? labels[side] : '录像';
          return (
            <div key={side} className="duel-row min-w-0">
              <button title={file.name} onClick={() => edit(side)}>
                {file.clock ? (file.second ? '双点校准' : '单点校准') : '去校准'}
              </button>
              <ImportClip
                label={'更换' + label}
                load={(f) => load(side, f)}
              />
            </div>
          );
        })}
      {(a || b) && <button onClick={files.clear}>清除录像</button>}
    </>
  );

  if (!canSelect || !ref || !pair) {
    return (
      <div className="race duel duel-cockpit">
        <section className="race-panel space-y-2">
          <div className="duel-row">
            {sides.map((side) => (
              <select
                key={side}
                aria-label={'视频' + labels[side] + '圈'}
                value={side === 'ref' ? g.referenceLapNumber : g.targetLapNumber}
                disabled={!canSelect}
                onChange={(e) => (side === 'ref' ? onRef : onTarget)(+e.target.value)}
              >
                {side === 'ref' && !ref && <option value={0}>外部 · 请选择本场圈</option>}
                {laps.map((l) => (
                  <option key={l.lapNumber} value={l.lapNumber}>
                    {labels[side]} L{l.lapNumber} · {l.lapTime.toFixed(3)} s
                  </option>
                ))}
              </select>
            ))}
          </div>
          <p className="text-xs">
            {!canSelect
              ? '本场至少需要两个有效完整圈才能双圈对比。'
              : !ref
                ? '外部参考有独立时钟，请在上方选择本场基准圈。'
                : '请选择两个不同的本场有效圈。'}
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="race duel duel-cockpit">
      {editing ? (
        <Alignment
          key={editing}
          files={files}
          side={editing}
          laps={laps}
          corners={g.corners}
          alignedPoints={g.alignedPoints}
          selected={editing === 'ref' ? g.referenceLapNumber : g.targetLapNumber}
          close={() => edit(undefined)}
        />
      ) : !span ? (
        <section className="race-panel space-y-2 text-amber-300">
          <p>录像未共同覆盖所选区间。请检查过线校准、圈号或切换分析范围。</p>
          <div className="duel-row">{turnBar}</div>
          <div className="duel-row">{fileTools}</div>
        </section>
      ) : (
        <Player
          key={[
            g.referenceLapNumber,
            g.targetLapNumber,
            a?.url,
            b?.url,
            current.start,
            current.end,
            pair.live,
          ].join('|')}
          session={g}
          laps={laps}
          files={files}
          pair={pair}
          span={span}
          title={current.name}
          onRef={onRef}
          onTarget={onTarget}
          turnBar={turnBar}
          fileTools={fileTools}
          syncTools={syncTools}
        />
      )}
    </div>
  );
}
