import { useState } from 'react';
import { Columns2, Film } from 'lucide-react';
import type { SessionAnalytics } from '../telemetry/types';
import { DistanceComparison } from './DistanceComparison';
import { VideoSyncPanel } from './VideoSyncPanel';
import type { Recordings } from './VideoCalibration';

type Props = {
  session: SessionAnalytics;
  files: Recordings;
  region?: { start: number; end: number; name: string };
  initialMode?: 'duel' | 'single';
  onRef: (v: number) => void;
  onTarget: (v: number) => void;
  onSyncS: (s: number | null) => void;
};

export function VideoStudio({
  session,
  files,
  region,
  initialMode = 'duel',
  onRef,
  onTarget,
  onSyncS,
}: Props) {
  const [mode, setMode] = useState<'duel' | 'single'>(region ? 'duel' : initialMode);
  const refLap = session.laps.find((l) => l.lapNumber === session.referenceLapNumber);
  const targetLap = session.laps.find((l) => l.lapNumber === session.targetLapNumber);
  const lapDelta = refLap && targetLap ? targetLap.lapTime - refLap.lapTime : null;

  return (
    <div className={mode === 'duel' ? 'video-studio-shell' : 'space-y-3'}>
      <div className="studio-switcher is-compact">
        <div className="segmented-tabs" role="tablist" aria-label="视频模式">
          <button
            role="tab"
            aria-selected={mode === 'duel'}
            aria-pressed={mode === 'duel'}
            onClick={() => setMode('duel')}
          >
            <Columns2 size={14} />
            双圈同步对比
          </button>
          <button
            role="tab"
            aria-selected={mode === 'single'}
            aria-pressed={mode === 'single'}
            onClick={() => setMode('single')}
          >
            <Film size={14} />
            单圈 HUD 剪辑
          </button>
        </div>

        {mode === 'duel' && refLap && targetLap && (
          <div className="studio-lap-summary" aria-label="当前对比圈速">
            <span className="text-sky-300">
              基准 <b>L{refLap.lapNumber}</b>
              {session.bestLapNumber === refLap.lapNumber && <small> PB</small>} ·{' '}
              <b>{refLap.lapTime.toFixed(3)}s</b>
            </span>
            <span className="text-neutral-600">vs</span>
            <span className="text-amber-300">
              目标 <b>L{targetLap.lapNumber}</b>
              {session.bestLapNumber === targetLap.lapNumber && <small> PB</small>} ·{' '}
              <b>{targetLap.lapTime.toFixed(3)}s</b>
            </span>
            {lapDelta !== null && (
              <span className={lapDelta >= 0 ? 'text-rose-400' : 'text-emerald-400'}>
                Δ {lapDelta >= 0 ? '+' : ''}
                {lapDelta.toFixed(3)}s
              </span>
            )}
          </div>
        )}

        <span className="text-xs text-neutral-500 truncate max-w-[300px]">
          {files.ref.clip
            ? `${files.ref.clip.name}${files.ref.clip.clock ? ' · 已校准' : ' · 待校准'}`
            : '双圈与单圈共享同一份录像'}
        </span>
      </div>

      {mode === 'duel' ? (
        <DistanceComparison
          session={session}
          files={files}
          region={region}
          onRef={onRef}
          onTarget={onTarget}
        />
      ) : (
        <VideoSyncPanel analytics={session} files={files} onSyncS={onSyncS} />
      )}
    </div>
  );
}
