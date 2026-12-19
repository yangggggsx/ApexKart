import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Flag, Crosshair, Globe, Maximize2, Minimize2 } from 'lucide-react';
import { TelemetryCharts, type TelemetryChannel } from './TelemetryCharts';
import { TrackMapCanvas } from './TrackMapCanvas';
import { loadSatelliteProvider, type SatelliteProvider } from '../telemetry/satelliteTiles';
import { SIM_LAP_NUMBER, type SessionAnalytics } from '../telemetry/types';
import type { AnalysisConfig } from '../telemetry/analyzeSession';

type Props = {
  session: SessionAnalytics;
  header?: ReactNode;
  overview?: ReactNode;
  activeS: number | null;
  focus: string | null;
  setFocus: (id: string | null) => void;
  hover: (v: number | null) => void;
  onRef: (v: number) => void;
  onTarget: (v: number) => void;
  gateMode: boolean;
  toggleGate: () => void;
  setGate: (gate: NonNullable<AnalysisConfig['customGatePoints']>) => void;
};
const channelOptions: { id: TelemetryChannel; label: string }[] = [
  { id: 'speed', label: '速度' },
  { id: 'delta', label: '时间差' },
  { id: 'pedal', label: '踏板' },
  { id: 'forces', label: '加速度' },
];
const defaultChannels: TelemetryChannel[] = ['speed', 'delta', 'pedal', 'forces'];
const signed = (n: number, precision = 3) => (n > 0 ? '+' : '') + n.toFixed(precision);
const label = (n: number) => (n === SIM_LAP_NUMBER ? '模拟圈' : n ? 'L' + n : '外部PB');
const colors = {
  throttle: '#59bd96',
  braking: '#e56864',
  coasting: '#a598d1',
  scrub: '#e6ad64',
};
function Legend() {
  const key = [
    ['加速', colors.throttle],
    ['制动', colors.braking],
    ['滑行', colors.coasting],
    ['弯中减速', colors.scrub],
  ];
  return (
    <div className="map-key">
      {key.map(([name, color]) => (
        <span key={name}>
          <i style={{ background: color }} />
          {name}
        </span>
      ))}
    </div>
  );
}

export function TelemetryDesk({
  session: s,
  header,
  overview,
  activeS,
  focus,
  setFocus: select,
  hover,
  onRef,
  onTarget,
  gateMode,
  toggleGate,
  setGate,
}: Props) {
  const setFocus = (id: string | null) => {
    hover(null);
    select(id);
  };
  const [expanded, expand] = useState(false);
  const [satMap, setSatMap] = useState<SatelliteProvider>('none');
  const deskRef = useRef<HTMLDivElement | null>(null);
  const [railPct, setRailPct] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('apexkart.railPct'));
      if (Number.isFinite(v) && v >= 24 && v <= 54) return v;
    } catch {
      /* ignore */
    }
    return 34;
  });
  const [mapHeight, setMapHeight] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('apexkart.mapHeight'));
      if (Number.isFinite(v) && v >= 110 && v <= 420) return v;
    } catch {
      /* ignore */
    }
    return 190;
  });
  const [dragging, setDragging] = useState<'x' | 'y' | null>(null);

  const startDragX = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = deskRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    setDragging('x');
    let latest = railPct;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(24, Math.min(54, ((ev.clientX - rect.left) / rect.width) * 100));
      setRailPct(+latest.toFixed(2));
    };
    const onUp = () => {
      setDragging(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem('apexkart.railPct', String(+latest.toFixed(2)));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startDragY = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = mapHeight;
    setDragging('y');
    let latest = startH;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(110, Math.min(420, Math.round(startH + (ev.clientY - startY))));
      setMapHeight(latest);
    };
    const onUp = () => {
      setDragging(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem('apexkart.mapHeight', String(latest));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const [channels, setChannels] = useState<TelemetryChannel[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('apexkart.channels') ?? 'null');
      if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch {
      /* ignore */
    }
    return defaultChannels;
  });
  const toggleChannel = (id: TelemetryChannel) => {
    setChannels((prev) => {
      const has = prev.includes(id);
      if (has && prev.length <= 1) return prev;
      const next = has
        ? prev.filter((c) => c !== id)
        : defaultChannels.filter((c) => c === id || prev.includes(c));
      try {
        localStorage.setItem('apexkart.channels', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const maxDelta = Math.max(0.01, ...s.corners.map((c) => Math.abs(c.deltaSeconds)));
  const allTableLaps = [s.simulatedLap, ...s.laps];
  const local = s.laps.filter((l) => l.sessionTag === 'current');
  const turn = s.corners.find((c) => c.id === focus);
  const point =
    s.alignedPoints.find((p) => p.s >= (activeS ?? turn?.apexS ?? 0)) ?? s.alignedPoints.at(-1)!;
  const cursor = activeS ?? turn?.apexS ?? null;
  const flag = gateMode ? '取消画线' : s.trackResidualM !== null ? '解除模板' : '重设起终点线';
  const deskStyle = {
    '--rail-pct': `${railPct}%`,
    '--map-h': `${mapHeight}px`,
  } as CSSProperties;
  return (
    <div
      ref={deskRef}
      style={deskStyle}
      className={'desk' + (expanded ? ' is-wide' : '') + (dragging ? ` is-dragging-${dragging}` : '')}
    >
      <div className="desk-rail">
        {header}
        {overview}
        <section className="instrument circuit">
        <div className="instrument-head">
          <h2>赛道图</h2>
          <div className="flex items-center gap-1">
            <button
              className="icon-btn"
              aria-pressed={satMap !== 'none'}
              aria-label="切换真实卫星底图"
              title={satMap === 'none' ? '叠加真实卫星地图' : '关闭卫星底图'}
              onClick={() =>
                setSatMap((prev) => {
                  if (prev !== 'none') return 'none';
                  const saved = loadSatelliteProvider(s.originLat, s.originLon);
                  return saved === 'none' ? 'esri' : saved;
                })
              }
            >
              <Globe size={14} />
            </button>
            <button
              className="icon-btn"
              aria-pressed={gateMode}
              aria-label={flag}
              title={flag}
              onClick={toggleGate}
            >
              <Flag size={15} />
            </button>
          </div>
        </div>
        <div className="map-area">
          <TrackMapCanvas
            alignedPoints={s.alignedPoints}
            corners={s.corners}
            startFinishLine={s.startFinishLine}
            originLat={s.originLat}
            originLon={s.originLon}
            satelliteProvider={satMap}
            colorMode="pedal"
            activeS={cursor}
            focusedCornerId={focus}
            isSettingGate={gateMode}
            onSelectCorner={setFocus}
            onHoverS={hover}
            onCustomGateSet={(p1, p2) => setGate({ p1, p2 })}
          />
          {focus && (
            <button className="exit-focus" onClick={() => setFocus(null)}>
              退出 {focus} 放大
            </button>
          )}
        </div>
        <Legend />
      </section>
      <div
        className="desk-splitter-y"
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖动调整赛道图与单圈列表高度"
        title="上下拖动调整赛道图高度（双击重置）"
        onPointerDown={startDragY}
        onDoubleClick={() => {
          setMapHeight(190);
          try {
            localStorage.removeItem('apexkart.mapHeight');
          } catch {
            /* ignore */
          }
        }}
      />
      <section className="instrument laps">
        <div className="instrument-head">
          <h2>单圈列表</h2>
          <span>
            本场有效圈 {local.filter((l) => l.isValidFlyingLap).length}/{local.length}
          </span>
        </div>
        <div className="lap-scroll">
          <table>
            <thead>
              <tr>
                <th>圈号</th>
                <th>圈速 (s)</th>
                <th>
                  极速 <small>km/h</small>
                </th>
                <th>滑行 (s)</th>
                <th>基准 / 对比</th>
              </tr>
            </thead>
            <tbody>
              {allTableLaps.map((l) => {
                const isSim = l.sessionTag === 'simulated';
                const ref = l.lapNumber === s.referenceLapNumber,
                  selected = l.lapNumber === s.targetLapNumber;
                const external = l.sessionTag === 'external_ref',
                  pb = l.lapNumber === s.bestLapNumber;
                const canRef = l.isValidFlyingLap || isSim;
                const canTarget = (!external && l.isValidFlyingLap) || isSim;
                return (
                  <tr
                    key={l.lapNumber}
                    className={
                      (selected ? 'selected-row' : ref ? 'reference-row' : '') +
                      (isSim ? ' sim-lap-row' : '')
                    }
                    onClick={() => {
                      if (canTarget) onTarget(l.lapNumber);
                    }}
                  >
                    <td>
                      {label(l.lapNumber)} {pb && <span className="pb">PB</span>}
                      {isSim && <span className="sim-badge">极限</span>}
                      {!l.isValidFlyingLap && !isSim && <small>异常</small>}
                    </td>
                    <td>{l.lapTime.toFixed(3)}</td>
                    <td>{l.maxSpeedKmh.toFixed(1)}</td>
                    <td>{l.coastingSeconds.toFixed(2)}</td>
                    <td>
                      <button
                        className="sky"
                        aria-label={label(l.lapNumber) + ' 设为基准'}
                        disabled={!canRef}
                        aria-pressed={ref}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRef(l.lapNumber);
                        }}
                      >
                        基准
                      </button>
                      {canTarget && (
                        <button
                          className="amber"
                          aria-label={label(l.lapNumber) + ' 设为对比'}
                          aria-pressed={selected}
                          onClick={(e) => {
                            e.stopPropagation();
                            onTarget(l.lapNumber);
                          }}
                        >
                          对比
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      </div>
      <div
        className="desk-splitter-x"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整左右分栏宽度"
        title="左右拖动调整分栏宽度（双击重置）"
        onPointerDown={startDragX}
        onDoubleClick={() => {
          setRailPct(34);
          try {
            localStorage.removeItem('apexkart.railPct');
          } catch {
            /* ignore */
          }
        }}
      />
      <div className="desk-stage">
      <section className="instrument scope">
        <div className="instrument-head">
          <h2>遥测曲线</h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="channel-toggles" role="group" aria-label="显示图表">
              {channelOptions.map((ch) => {
                const checked = channels.includes(ch.id);
                return (
                  <label
                    key={ch.id}
                    className={'channel-toggle' + (checked ? ' is-on' : '')}
                    title={checked && channels.length === 1 ? '至少保留 1 张图表' : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={checked && channels.length === 1}
                      onChange={() => toggleChannel(ch.id)}
                    />
                    <span>{ch.label}</span>
                  </label>
                );
              })}
            </div>
            <button
              className="icon-btn"
              onClick={() => expand(!expanded)}
              title={expanded ? '恢复布局' : '展开波形'}
              aria-label={expanded ? '恢复布局' : '展开波形'}
            >
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          </div>
        </div>
        <div className="sector-switch" aria-label="弯道放大与图例">
          <button aria-pressed={!focus} onClick={() => setFocus(null)}>
            全圈
          </button>
          {s.corners.map((c) => (
            <button
              key={c.id}
              title={c.name}
              aria-pressed={focus === c.id}
              onClick={() => setFocus(focus === c.id ? null : c.id)}
            >
              {c.id}
            </button>
          ))}
          <div className="trace-key ml-auto">
            <span className="sky">
              <i />
              {label(s.referenceLapNumber)} 基准
            </span>
            <span className="amber">
              <i />
              {label(s.targetLapNumber)} 分析
            </span>
          </div>
        </div>
        <div className="chart-area">
          <TelemetryCharts
            alignedPoints={s.alignedPoints}
            corners={s.corners}
            activeS={cursor}
            focusedCornerId={focus}
            referenceLapNumber={s.referenceLapNumber}
            targetLapNumber={s.targetLapNumber}
            showIdealSpeed={false}
            channels={channels}
            onHoverS={hover}
          />
        </div>
        <div className="scope-foot" aria-live="polite">
          {cursor !== null && (
            <>
              <Crosshair size={14} />
              <span className="sky">基准 {point.refSpeedKmh.toFixed(1)} km/h</span>
              <span className="amber">分析 {point.targetSpeedKmh.toFixed(1)} km/h</span>
              <span>Δ {signed(point.deltaT)} s</span>
              <span>
                走线 {point.lateralOffsetM >= 0 ? '偏左' : '偏右'}{' '}
                {Math.abs(point.lateralOffsetM).toFixed(1)} m
              </span>
            </>
          )}
        </div>
      </section>
      <section className="instrument corner-summary">
        <div className="instrument-head">
          <h2>弯道时间差</h2>
        </div>
        {s.corners.length ? (
          <div className="sector-scroll">
            <div className="sector-table">
              <div className="sector-labels">
                <span>弯号</span>
                <span>时间差 (s)</span>
              </div>
              {s.corners.map((c) => (
                <button
                  key={c.id}
                  aria-label={'查看' + c.id + '弯道'}
                  aria-pressed={focus === c.id}
                  onClick={() => {
                    setFocus(focus === c.id ? null : c.id);
                    document.querySelector('.scope')?.scrollIntoView({ block: 'nearest' });
                  }}
                >
                  <b>{c.id}</b>
                  <span className={'delta-column ' + (c.deltaSeconds > 0 ? 'rose' : 'mint')}>
                    <i
                      style={{
                        height: (Math.abs(c.deltaSeconds) * 46) / maxDelta + '%',
                        bottom: c.deltaSeconds > 0 ? '50%' : undefined,
                        top: c.deltaSeconds <= 0 ? '50%' : undefined,
                      }}
                    />
                  </span>
                  <span className={c.deltaSeconds > 0 ? 'rose' : 'mint'}>
                    {signed(c.deltaSeconds)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="p-4 text-xs text-neutral-400">尚未识别弯道，可到弯道分析编辑赛道模板。</p>
        )}
      </section>
      </div>
    </div>
  );
}
