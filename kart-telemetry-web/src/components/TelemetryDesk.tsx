import { useState } from 'react';
import { Flag, ChevronDown, Crosshair, Maximize2, Minimize2 } from 'lucide-react';
import { GGDiagram } from './GGDiagram';
import { TelemetryCharts } from './TelemetryCharts';
import { TrackMapCanvas, type TrackColorMode } from './TrackMapCanvas';
import type { SessionAnalytics } from '../telemetry/types';
import type { AnalysisConfig } from '../telemetry/analyzeSession';

type Props = {
  session: SessionAnalytics;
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
const modes = { pedal: '推算驾驶状态', speed: '速度热力', delta: '局部快慢', latg: '横向 G' };
const signed = (n: number, precision = 3) => (n > 0 ? '+' : '') + n.toFixed(precision);
const label = (n: number) => (n ? 'L' + n : '外部PB');
const colors = {
  throttle: '#59bd96',
  braking: '#e56864',
  coasting: '#a598d1',
  scrub: '#e6ad64',
  cruise: '#94a3b8',
};
function Legend({ mode }: { mode: TrackColorMode }) {
  if (mode === 'speed' || mode === 'latg')
    return (
      <div className="map-key">
        {mode === 'speed' ? '低速' : '低 G'} <span className={'heat ' + mode} />{' '}
        {mode === 'speed' ? '高速' : '高 G'}
      </div>
    );
  const key =
    mode === 'pedal'
      ? [
          ['加速', colors.throttle],
          ['制动', colors.braking],
          ['滑行', colors.coasting],
          ['弯中减速', colors.scrub],
          ['巡航', colors.cruise],
        ]
      : [
          ['更快', colors.throttle],
          ['更慢', colors.braking],
          ['接近', colors.scrub],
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
  const [mode, setMode] = useState<TrackColorMode>('pedal');
  const [ideal, setIdeal] = useState(true);
  const [expanded, expand] = useState(false);
  const maxDelta = Math.max(0.01, ...s.corners.map((c) => Math.abs(c.deltaSeconds)));
  const target = s.laps.find((l) => l.lapNumber === s.targetLapNumber)!;
  const local = s.laps.filter((l) => l.sessionTag === 'current');
  const turn = s.corners.find((c) => c.id === focus);
  const point =
    s.alignedPoints.find((p) => p.s >= (activeS ?? turn?.apexS ?? 0)) ?? s.alignedPoints.at(-1)!;
  const cursor = activeS ?? turn?.apexS ?? null;
  const flag = gateMode ? '取消画线' : s.trackResidualM !== null ? '解除模板' : '重设起终点线';
  return (
    <div className={'desk' + (expanded ? ' is-wide' : '')}>
      <section className="instrument circuit">
        <div className="instrument-head">
          <h2>赛道走线</h2>
          <div className="flex items-center gap-2">
            <label className="mode-select">
              <select
                aria-label="赛道着色"
                value={mode}
                onChange={(e) => setMode(e.target.value as TrackColorMode)}
              >
                {Object.entries(modes).map(([key, text]) => (
                  <option value={key} key={key}>
                    {text}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} />
            </label>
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
            colorMode={mode}
            activeS={cursor}
            focusedCornerId={focus}
            isSettingGate={gateMode}
            onSelectCorner={setFocus}
            onHoverS={hover}
            onCustomGateSet={(p1, p2) => setGate({ p1, p2 })}
          />
          {focus && (
            <button className="exit-focus" onClick={() => setFocus(null)}>
              退出 {focus} 放大模式
            </button>
          )}
        </div>
        <Legend mode={mode} />
      </section>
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
              {s.laps.map((l) => {
                const ref = l.lapNumber === s.referenceLapNumber,
                  selected = l.lapNumber === s.targetLapNumber;
                const external = l.sessionTag === 'external_ref',
                  pb = l.lapNumber === s.bestLapNumber;
                return (
                  <tr
                    key={l.lapNumber}
                    className={selected ? 'selected-row' : ref ? 'reference-row' : ''}
                    onClick={() => {
                      if (!external && l.isValidFlyingLap) onTarget(l.lapNumber);
                    }}
                  >
                    <td>
                      {label(l.lapNumber)} {pb && <span className="pb">PB</span>}
                      {!l.isValidFlyingLap && <small>异常</small>}
                    </td>
                    <td>{l.lapTime.toFixed(3)}</td>
                    <td>{l.maxSpeedKmh.toFixed(1)}</td>
                    <td>{l.coastingSeconds.toFixed(2)}</td>
                    <td>
                      <button
                        className="sky"
                        aria-label={label(l.lapNumber) + ' 设为基准'}
                        disabled={!l.isValidFlyingLap}
                        aria-pressed={ref}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRef(l.lapNumber);
                        }}
                      >
                        基准
                      </button>
                      {!external && l.isValidFlyingLap && (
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
      <section className="instrument scope">
        <div className="instrument-head">
          <h2>遥测曲线</h2>
          <div className="trace-key">
            <span className="sky">
              <i />
              {label(s.referenceLapNumber)} 基准
            </span>
            <span className="amber">
              <i />
              {label(s.targetLapNumber)} 分析
            </span>
            <label title="显示模拟速度线">
              <input type="checkbox" checked={ideal} onChange={(e) => setIdeal(e.target.checked)} />
              模拟速度
            </label>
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
        <div className="sector-switch" aria-label="弯道放大">
          <button aria-pressed={!focus} onClick={() => setFocus(null)}>
            全圈
          </button>
          {s.corners.map((c) => (
            <button
              key={c.id}
              title={
                c.name +
                ' · 横向比 ' +
                c.gripUtilizationPct +
                '% · 模拟差 ' +
                c.physicsPotentialSec.toFixed(2) +
                ' s'
              }
              aria-pressed={focus === c.id}
              onClick={() => setFocus(focus === c.id ? null : c.id)}
            >
              {c.id}
            </button>
          ))}
          {turn && (
            <small>
              {turn.name} · 横向比 {turn.gripUtilizationPct}% · 模拟差{' '}
              {turn.physicsPotentialSec.toFixed(2)} s
            </small>
          )}
        </div>
        <div className="chart-area">
          <TelemetryCharts
            alignedPoints={s.alignedPoints}
            corners={s.corners}
            activeS={cursor}
            focusedCornerId={focus}
            referenceLapNumber={s.referenceLapNumber}
            targetLapNumber={s.targetLapNumber}
            showIdealSpeed={ideal}
            onHoverS={hover}
          />
        </div>
        <div className="scope-foot">
          <Crosshair size={15} />
          {cursor === null ? (
            <span>在曲线上移动或轻触，查看对应位置的遥测数据</span>
          ) : (
            <>
              <b>{point.s.toFixed(1)} m</b>
              <span className="sky">基准 {point.refSpeedKmh.toFixed(1)}</span>
              <span className="amber">分析 {point.targetSpeedKmh.toFixed(1)}</span>
              {ideal && <span className="mint">模拟 {point.idealSpeedKmh.toFixed(1)}</span>}
              <span>Δ {signed(point.deltaT)} s</span>
              <span>
                偏移 {point.lateralOffsetM >= 0 ? '左' : '右'}{' '}
                {Math.abs(point.lateralOffsetM).toFixed(2)} m
              </span>
            </>
          )}
        </div>
      </section>
      <section className="instrument forces">
        <div className="instrument-head">
          <h2>G-G 图</h2>
          <span>模拟支持度 · {s.evidence.level}</span>
        </div>
        <div className="grip-row">
          <GGDiagram alignedPoints={s.alignedPoints} activeS={cursor} />
          <dl>
            <dt>横向参数 · {s.gripSource}</dt>
            <dd>{s.sessionGripLimitG.toFixed(2)} g</dd>
            <dt>制动参数 · {s.brakeSource}</dt>
            <dd>{s.sessionBrakeLimitG.toFixed(2)} g</dd>
            <dt>分析圈推算滑行</dt>
            <dd>
              {target.coastingSeconds.toFixed(2)} s{' '}
              <small>{(target.coastingRatio * 100).toFixed(1)}%</small>
            </dd>
          </dl>
        </div>
      </section>
      <section className="instrument corner-summary">
        <div className="instrument-head">
          <h2>弯道时间差</h2>
          <span>分析圈 − 基准圈 · 秒</span>
        </div>
        {s.corners.length ? (
          <div className="sector-scroll">
            <div className="sector-table">
              <div className="sector-labels">
                <span>弯号</span>
                <span>时间差 (s)</span>
                <span>横向比</span>
                <span>模拟差 (s)</span>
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
                  <span>{c.gripUtilizationPct}%</span>
                  <span>{c.physicsPotentialSec.toFixed(2)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="p-5">尚未识别弯道，可到专业分析编辑赛道模板。</p>
        )}
      </section>
    </div>
  );
}
