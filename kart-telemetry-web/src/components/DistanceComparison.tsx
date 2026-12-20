import { MovieExport } from './MovieExport';
import { dualTimeline } from '../export/timeline';
import { duelOverlay } from '../export/duelOverlay';
import { useMemo, useState } from 'react';
import { Columns2, Pause, Play, Repeat2, StepBack, StepForward } from 'lucide-react';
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
            (48 - (42 * (p[`${side}SpeedKmh`] - lo)) / range).toFixed(2),
        )
        .join(' '),
    );
  }, [grid, span.start, span.end]);
  const cursor = ((s - span.start) * 1000) / Math.max(0.001, span.end - span.start);
  const pct = Math.max(0, Math.min(100, (cursor / 1000) * 100));
  return (
    <div className="duel-plot" title="按住或点击速度曲线任意位置拖动双圈同步进度">
      <svg
        viewBox="0 0 1000 54"
        preserveAspectRatio="none"
        className="h-12 w-full block"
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
          d={'M' + cursor + ' 0v54'}
          stroke="white"
          strokeWidth="1.6"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {/* Crisp progress rail + handle along bottom edge of speed curve */}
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
  files,
  pair,
  span,
  title,
  syncTools,
}: {
  session: SessionAnalytics;
  files: Recordings;
  pair: Pair;
  span: Span;
  title: string;
  syncTools?: SyncTools;
}) {
  const { ref, target, live } = pair;
  const player = useDistancePlayer(ref, target, span, live);
  const { s, seek } = player;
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
  const currentRefSessionTime = (refLapObj?.startTime ?? 0) + frame.ref.time;
  const hasScaleDrift = !!syncTools && Math.abs(syncTools.scale - 1) > 0.001;
  const driftMsPerLap = syncTools ? Math.round((syncTools.scale - 1) * (refLapObj?.lapTime ?? 48) * 1000) : 0;
  return (
    <div className="duel-player-shell">
      <div className="duel-lanes-grid">
        {sides.map((side) => {
          const lane = frame[side],
            map = maps[side];
          const clip = files.split ? files[side].clip : files.ref.clip;
          const isRef = side === 'ref';
          const lap = isRef ? g.referenceLapNumber : g.targetLapNumber;
          const lapData = g.laps.find((l) => l.lapNumber === lap);
          return (
            <section className="duel-lane" key={side} style={{ color: colors[side] }}>
              <div className="race-head px-3 py-1.5 text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span>
                    {labels[side]} · L{lap}
                    {g.bestLapNumber === lap ? ' PB' : ''}
                  </span>
                  {lapData && (
                    <span className="font-mono text-neutral-200">
                      {lapData.lapTime.toFixed(3)}s
                    </span>
                  )}
                </span>
                <span className="font-mono text-neutral-300">{lane.time.toFixed(3)} s</span>
              </div>
              <div className="duel-screen">
                {live && (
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
                )}
                <svg
                  className={live ? 'duel-mini' : 'duel-map'}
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
                <div className="duel-badge">
                  {live ? '视频 ' + pair[side].timeAt(s).toFixed(3) + ' s' : '遥测预览'}
                </div>
                <div className="duel-hud">
                  <b>{lane.speed.toFixed(1)}</b> km/h
                </div>
              </div>
              <div className="duel-data">
                <div className="grid gap-0.5">
                  <span>油门 {Math.round(lane.throttle)}%</span>
                  <meter min="0" max="100" value={lane.throttle} />
                </div>
                <div className="grid gap-0.5">
                  <span>制动 {Math.round(lane.brake)}%</span>
                  <meter min="0" max="100" value={lane.brake} />
                </div>
                <svg width="34" height="34" viewBox="-21 -21 42 42" aria-label="横纵向加速度">
                  <circle r="19" stroke="#677a98" fill="#071020" />
                  <path d="M-19 0H19 M0 -19V19" stroke="#374961" />
                  <circle
                    r="3.3"
                    fill="white"
                    cx={-Math.max(-16, Math.min(16, lane.lat * 10))}
                    cy={-Math.max(-16, Math.min(16, lane.long * 10))}
                  />
                </svg>
                <span>
                  横 {signed(lane.lat, 2)} g<br />纵 {signed(lane.long, 2)} g
                </span>
              </div>
            </section>
          );
        })}
      </div>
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
            {selected && (
              <div className="hidden lg:inline-flex items-center gap-1 ml-1">
                {(
                  [
                    ['入弯', selected.entryS],
                    ['弯心', selected.apexS],
                    ['出弯', selected.exitS],
                  ] as const
                ).map(([name, x]) => (
                  <button
                    key={name}
                    aria-label={'定位' + name}
                    disabled={x < span.start || x > span.end}
                    onClick={() => seek(x)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="duel-row font-mono text-xs">
            <strong className="text-sm text-white">
              {turn?.id ?? '直道'} · {s.toFixed(1)} m
            </strong>
            <span className={frame.delta > 0 ? 'text-rose-300' : 'text-emerald-300'}>
              全圈 Δ {signed(frame.delta)} s
            </span>
            <span>区间 Δ {signed(loss)} s</span>
            <span>速度差 {signed(frame.speedDiff, 1)} km/h</span>
          </div>
        </div>
        <SpeedPlot grid={g.alignedPoints} span={span} s={s} seek={seek} />
        <div className="race-head text-[11px] text-neutral-400">
          <button onClick={() => seek(span.start)}>{span.start.toFixed(0)} m</button>
          <span>
            {title} · 拖动曲线/进度条同步定位 · <span className="text-sky-400">基准</span> /{' '}
            <span className="text-amber-400">目标</span>
            {live && player.playing
              ? ` · 偏差 ${Math.round(Math.abs(player.skew) * 1000)} ms`
              : ''}
          </span>
          <button onClick={() => seek(span.end)}>{span.end.toFixed(0)} m</button>
        </div>
        {player.error && (
          <div role="alert" className="text-xs text-rose-300">
            {player.error}
          </div>
        )}
        {live && syncTools && (
          <div className="sync-nudge-bar">
            {hasScaleDrift && (
              <div className="sync-drift-warn">
                <span>
                  检测到双点时钟比例偏差（{syncTools.scale.toFixed(4)}×，每圈约{' '}
                  {driftMsPerLap >= 0 ? '+' : ''}
                  {driftMsPerLap} ms），连续录像易导致圈间错位
                </span>
                <button
                  type="button"
                  className="race-primary"
                  onClick={() => syncTools.lockUnityScale(currentRefSessionTime)}
                >
                  锁定 1.000× 消除漂移
                </button>
              </div>
            )}
            <div className="sync-nudge-row">
              <div
                className="sync-nudge-group"
                title="同时平移左右两侧录像与遥测时钟的整体偏移"
              >
                <span className="sync-nudge-label">整体画面微调</span>
                <button type="button" onClick={() => syncTools.nudgeGlobal(-0.5)}>
                  -0.5s
                </button>
                <button type="button" onClick={() => syncTools.nudgeGlobal(-0.1)}>
                  -0.1s
                </button>
                <button type="button" onClick={() => syncTools.nudgeGlobal(-frameStep)}>
                  -1帧
                </button>
                <button type="button" onClick={() => syncTools.nudgeGlobal(frameStep)}>
                  +1帧
                </button>
                <button type="button" onClick={() => syncTools.nudgeGlobal(0.1)}>
                  +0.1s
                </button>
                <button type="button" onClick={() => syncTools.nudgeGlobal(0.5)}>
                  +0.5s
                </button>
              </div>
              <div
                className="sync-nudge-group"
                title="左侧基准视频不动，仅单独微调右侧目标视频画面以精确对齐同一位置"
              >
                <span className="sync-nudge-label text-amber-400">
                  仅右侧微调（{signed(syncTools.targetTrim, 2)}s）
                </span>
                <button type="button" onClick={() => syncTools.nudgeTarget(-0.2)}>
                  -0.2s
                </button>
                <button type="button" onClick={() => syncTools.nudgeTarget(-0.05)}>
                  -0.05s
                </button>
                <button type="button" onClick={() => syncTools.nudgeTarget(-frameStep)}>
                  -1帧
                </button>
                <button type="button" onClick={() => syncTools.nudgeTarget(frameStep)}>
                  +1帧
                </button>
                <button type="button" onClick={() => syncTools.nudgeTarget(0.05)}>
                  +0.05s
                </button>
                <button type="button" onClick={() => syncTools.nudgeTarget(0.2)}>
                  +0.2s
                </button>
                {Math.abs(syncTools.targetTrim) > 0.001 && (
                  <button type="button" onClick={syncTools.resetTargetTrim}>
                    归零
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {live && (
        <details className="duel-export-drawer">
          <summary>导出双圈对比视频（MP4）</summary>
          <div className="pt-2">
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
        </details>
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

export function DistanceComparison({ session: g, files, region, onRef, onTarget }: Props) {
  const laps = videoLaps(g.laps);
  const ref = laps.find((l) => l.lapNumber === g.referenceLapNumber);
  const target = laps.find((l) => l.lapNumber === g.targetLapNumber) ?? laps[0];
  const [editing, edit] = useState<Side>();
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
  return (
    <div className="race duel duel-cockpit">
      <section className="race-panel duel-topbar">
        <div className="race-head">
          <div className="duel-row">
            <h3 className="hidden xl:inline-flex">
              <Columns2 size={15} />
              双圈同步
            </h3>
            {sides.map((side) => (
              <select
                key={side}
                aria-label={'视频' + labels[side] + '圈'}
                value={side === 'ref' ? g.referenceLapNumber : g.targetLapNumber}
                disabled={!canSelect || !!editing}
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
            {pair && !editing && (
              <>
                {sides
                  .filter((side) => files.split || side === 'ref')
                  .map((side) => {
                    const file = files[side].clip;
                    const label = files.split ? labels[side] : '整场';
                    return (
                      <div key={side} className="duel-row min-w-0">
                        <ImportClip
                          label={(file ? '更换' : '导入') + label + '录像'}
                          load={(f) => load(side, f)}
                        />
                        {file && (
                          <button title={file.name} onClick={() => edit(side)}>
                            <span className="max-w-28 truncate">{file.name}</span>
                            {file.clock ? (file.second ? '双点校准' : '单点校准') : '待校准'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                {(a || b) && <button onClick={files.clear}>清除录像</button>}
              </>
            )}
          </div>
          <div className="duel-row">
            <select
              aria-label="录像来源"
              value={+files.split}
              disabled={!!editing}
              onChange={(e) => files.setSplit(!!+e.target.value)}
            >
              <option value={0}>一段整场录像</option>
              <option value={1}>两段独立录像</option>
            </select>
            <select
              aria-label="步进帧率"
              value={files.fps}
              onChange={(e) => files.setFps(+e.target.value)}
            >
              {[24, 25, 29.97, 30, 50, 59.94, 60, 120].map((n) => (
                <option key={n} value={n}>
                  {n} fps
                </option>
              ))}
            </select>
          </div>
        </div>
        {!canSelect ? (
          <p className="mt-1.5 text-xs">本场至少需要两个有效完整圈才能双圈对比。</p>
        ) : !ref ? (
          <p className="mt-1.5 text-xs">外部参考有独立时钟，请在上方选择本场基准圈。</p>
        ) : !pair ? (
          <p className="mt-1.5 text-xs">请选择两个不同的本场有效圈。</p>
        ) : null}
      </section>
      {pair && editing ? (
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
      ) : (
        pair && (
          <>
            <div className="duel-turn-bar">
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
                  <button onClick={() => choose({ ...worst, name: worst.id })}>
                    损失最大 · {worst.id} +{worst.delta.toFixed(3)} s
                  </button>
                )}
                {region && region.name.includes('–') && (
                  <button aria-pressed={range === region} onClick={() => choose(region)}>
                    {region.name}
                  </button>
                )}
              </div>
              {!pair.live && (a || b) && (
                <span className="text-xs text-amber-300">
                  请完成{!a?.clock ? (files.split ? '基准' : '整场') : '目标'}录像校准
                </span>
              )}
            </div>
            {!span ? (
              <section className="race-panel text-amber-300">
                录像未共同覆盖所选区间。请检查过线校准、圈号或切换分析范围。
              </section>
            ) : (
              <>
                {(span.start - current.start > 0.01 || current.end - span.end > 0.01) && (
                  <p className="px-2 text-xs text-amber-300">
                    录像仅部分覆盖，已限制在两圈共同可用的 {span.start.toFixed(1)}–
                    {span.end.toFixed(1)} m。
                  </p>
                )}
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
                  files={files}
                  pair={pair}
                  span={span}
                  title={current.name}
                  syncTools={syncTools}
                />
              </>
            )}
          </>
        )
      )}
    </div>
  );
}
