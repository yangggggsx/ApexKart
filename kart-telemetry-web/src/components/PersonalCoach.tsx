import type { Entry } from '../history/model';
import { useMemo, useState } from 'react';
import { Activity, Compass, Flame, Grid3X3, Play } from 'lucide-react';
import { note, planSession, type Options, type Focus } from '../telemetry/personalCoach';
import type { CornerSegment, SessionAnalytics } from '../telemetry/types';
import { CoachLineSimulator, type ActiveLineCompare } from './CoachLineSimulator';
import { StabilityMatrixCoach } from './StabilityMatrixCoach';

export type CoachSubView = 'line' | 'matrix';

type Props = {
  past?: Entry[];
  session: SessionAnalytics;
  options: Options;
  update: (o: Options) => void;
  selected: string;
  choose: (id: string) => void;
  inspect: (card: Focus, video: boolean) => void;
  initialSubView?: CoachSubView;
  onCompareInDesk?: (refLap: number, targetLap: number, cornerId: string) => void;
  onCompareInVideo?: (
    refLap: number,
    targetLap: number,
    startS: number,
    endS: number,
    name: string,
  ) => void;
};

function save(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

function TrackContextMiniMap({
  session,
  activeCorner,
  onSelectCorner,
}: {
  session: SessionAnalytics;
  activeCorner: CornerSegment;
  onSelectCorner: (id: string) => void;
}) {
  const pts = session.alignedPoints;
  if (pts.length < 4) return null;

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
  const W = 230;
  const H = 136;
  const pad = 16;
  const spanX = Math.max(10, maxX - minX);
  const spanY = Math.max(10, maxY - minY);
  const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const mapX = (x: number) => W * 0.5 + (x - cx) * scale;
  const mapY = (y: number) => H * 0.5 - (y - cy) * scale;

  const fullPath = pts
    .filter((_, i) => i % 2 === 0 || i === pts.length - 1)
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${mapX(p.refX).toFixed(1)},${mapY(p.refY).toFixed(1)}`)
    .join(' ');

  const cornerPts = pts.filter(
    (p) => p.s >= activeCorner.entryS - 10 && p.s <= activeCorner.exitS + 10,
  );
  const cornerPath = cornerPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${mapX(p.refX).toFixed(1)},${mapY(p.refY).toFixed(1)}`)
    .join(' ');

  const cornerDots = session.corners.map((c) => {
    const p = pts.reduce((best, cur) =>
      Math.abs(cur.s - c.apexS) < Math.abs(best.s - c.apexS) ? cur : best,
    );
    return { id: c.id, x: mapX(p.refX), y: mapY(p.refY), active: c.id === activeCorner.id };
  });

  return (
    <div className="coach-minimap">
      <div className="coach-minimap-head">
        <span>赛道定位</span>
        <b className="text-amber-400">{activeCorner.name}</b>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full block" aria-label="赛道弯道位置缩略图">
        <path
          d={fullPath}
          fill="none"
          stroke="#27272a"
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={fullPath}
          fill="none"
          stroke="#52525b"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {cornerPath && (
          <path
            d={cornerPath}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {cornerDots.map((d) => (
          <g key={d.id} style={{ cursor: 'pointer' }} onClick={() => onSelectCorner(d.id)}>
            <circle
              cx={d.x}
              cy={d.y}
              r={d.active ? 8.5 : 6.5}
              fill={d.active ? '#f59e0b' : '#18181b'}
              stroke={d.active ? '#ffffff' : '#52525b'}
              strokeWidth={d.active ? 1.5 : 1}
            />
            <text
              x={d.x}
              y={d.y + 3}
              textAnchor="middle"
              fontSize="7.5"
              fontWeight="700"
              fill={d.active ? '#000000' : '#d4d4d8'}
            >
              {d.id}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function PersonalCoach({
  session,
  options: o,
  selected,
  choose,
  inspect,
  initialSubView = 'line',
  onCompareInDesk,
  onCompareInVideo,
}: Props) {
  const [subView, setSubView] = useState<CoachSubView>(initialSubView);
  const [activeCompare, setActiveCompare] = useState<ActiveLineCompare | null>(null);
  const plan = useMemo(() => planSession(session, o), [session, o]);
  const { cards, focus } = plan;

  const sortedByPotential = useMemo(
    () =>
      [...session.corners].sort(
        (a, b) =>
          Math.max(b.physicsPotentialSec, b.deltaSeconds) -
          Math.max(a.physicsPotentialSec, a.deltaSeconds),
      ),
    [session.corners],
  );

  const c = cards.find((v) => v.turn.id === selected) ?? focus ?? cards[0];
  const activeCorner =
    session.corners.find((x) => x.id === (selected || c?.turn.id)) ?? sortedByPotential[0];

  const validCount = session.laps.filter(
    (l) => l.isValidFlyingLap && l.sessionTag !== 'simulated' && l.sessionTag !== 'external_ref',
  ).length;

  const jumpToTelemetry = () => {
    if (activeCorner && activeCompare && onCompareInDesk) {
      onCompareInDesk(activeCompare.refLapNumber, activeCompare.targetLapNumber, activeCorner.id);
      return;
    }
    if (c) inspect(c, false);
  };

  const jumpToVideo = () => {
    if (activeCorner && activeCompare && onCompareInVideo) {
      const target = activeCompare.targetLapNumber;
      let ref =
        activeCompare.mode === 'multi' &&
        activeCompare.refLapNumber > 0 &&
        activeCompare.refLapNumber !== target
          ? activeCompare.refLapNumber
          : activeCompare.fastRealLapNumber;
      if (ref === target) {
        ref =
          session.laps.find(
            (l) =>
              l.isValidFlyingLap &&
              l.sessionTag !== 'simulated' &&
              l.sessionTag !== 'external_ref' &&
              l.lapNumber !== target,
          )?.lapNumber ?? session.bestLapNumber;
      }
      onCompareInVideo(ref, target, activeCompare.startS, activeCompare.endS, activeCompare.label);
      return;
    }
    if (c) inspect(c, true);
  };

  return (
    <div className="coach-shell">
      <div className="coach-subbar">
        <div className="segmented-tabs" role="tablist" aria-label="AI 赛车教练分析维度">
          <button
            type="button"
            role="tab"
            aria-pressed={subView === 'line'}
            onClick={() => setSubView('line')}
          >
            <Compass size={13} />
            走线与动力学实验室
          </button>
          <button
            type="button"
            role="tab"
            aria-pressed={subView === 'matrix'}
            onClick={() => setSubView('matrix')}
          >
            <Grid3X3 size={13} />
            多圈稳定性 AI 诊断
          </button>
        </div>
        <div className="coach-subbar-meta">
          <span>本节 {validCount} 圈</span>
          <span>
            模拟极限 <b className="coach-num text-emerald-400">{session.physicsLimitLapTime.toFixed(2)}s</b>
          </span>
          <span>
            拼接最优 <b className="coach-num text-sky-400">{session.theoreticalBestLapTime.toFixed(2)}s</b>
          </span>
        </div>
      </div>

      {subView === 'matrix' ? (
        <StabilityMatrixCoach
          session={session}
          selectedCornerId={activeCorner?.id ?? ''}
          onSelectCorner={choose}
          onOpenLineLab={(cornerId) => {
            choose(cornerId);
            setSubView('line');
          }}
          onCompareInDesk={(refLap, targetLap, cornerId) => {
            if (onCompareInDesk) onCompareInDesk(refLap, targetLap, cornerId);
          }}
          onCompareInVideo={(refLap, targetLap, startS, endS, name) => {
            if (onCompareInVideo) onCompareInVideo(refLap, targetLap, startS, endS, name);
          }}
        />
      ) : !activeCorner ? (
        <div className="race coach">
          <section className="race-panel text-center">
            <p>当前未识别弯道，请前往右上角「个人中心 → 起终点 / 分段校准」标注赛道起终点与弯道。</p>
          </section>
        </div>
      ) : (
        <div className="coach-cockpit">
          {/* Left Rail: Real Full-Track Context + Priority Corners */}
          <aside className="coach-sidebar">
            <TrackContextMiniMap
              session={session}
              activeCorner={activeCorner}
              onSelectCorner={choose}
            />
            <div className="coach-priority-panel">
              <div className="coach-priority-head">
                <h3>
                  <Flame size={14} className="text-amber-400" />
                  提速优先级
                </h3>
                <span>{session.corners.length} 弯</span>
              </div>
              <div className="coach-priority-scroll">
                {sortedByPotential.map((turn, idx) => {
                  const active = turn.id === activeCorner.id;
                  const gain =
                    turn.physicsPotentialSec > 0.02
                      ? turn.physicsPotentialSec
                      : Math.max(0, turn.deltaSeconds);
                  return (
                    <button
                      key={turn.id}
                      className="coach-rank"
                      aria-pressed={active}
                      onClick={() => choose(turn.id)}
                    >
                      <div className="flex items-center gap-1.5 truncate">
                        <span className="coach-num text-[11px] opacity-55">0{idx + 1}</span>
                        <b>{turn.name}</b>
                        <small className="coach-rank-pb">L{turn.bestSegmentLapNumber}</small>
                      </div>
                      <span className="coach-num text-xs">
                        {gain > 0.01 ? `-${gain.toFixed(2)}s` : '近极限'}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="coach-quick-links">
                <button
                  onClick={jumpToTelemetry}
                  title="跳转到遥测工作台，并自动锁定当前正在对比的两圈"
                >
                  <Activity size={13} />
                  遥测波形
                </button>
                <button
                  onClick={jumpToVideo}
                  title="跳转到双圈视频复盘，并自动锁定当前对比弯道与圈号"
                >
                  <Play size={13} />
                  双圈视频
                </button>
              </div>
            </div>
          </aside>

          {/* Center Stage + Right AI Improvement Rail */}
          <CoachLineSimulator
            session={session}
            corner={activeCorner}
            onActiveCompareChange={setActiveCompare}
            onExportNote={
              c
                ? () => save(note(session, plan, c, o), 'ApexKart-' + c.turn.id + '-' + o.goal)
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}
