import { useState } from 'react';
import { Columns2, Film } from 'lucide-react';
import type { Side } from '../telemetry/distanceVideo';
import type { SessionAnalytics } from '../telemetry/types';
import { DistanceComparison } from './DistanceComparison';
import { VideoSyncPanel } from './VideoSyncPanel';
import { ImportClip, type Recordings } from './VideoCalibration';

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
  const [editingSide, setEditingSide] = useState<Side>();

  const loadSide = (side: Side, file: File) => {
    files[side].set({ file, url: URL.createObjectURL(file), name: file.name });
    setEditingSide(side);
  };

  const missingRef = !files.ref.clip;
  const missingTarget = files.split && !files.target.clip;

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

        {/* State-aware top-right slot: prominent amber Import when no video linked; quiet status once linked */}
        {mode === 'duel' && (missingRef || missingTarget) ? (
          <div className="flex items-center gap-2">
            {missingRef && (
              <ImportClip
                label={files.split ? '导入基准录像' : '导入本地录像'}
                className="is-prominent"
                load={(f) => loadSide('ref', f)}
              />
            )}
            {missingTarget && (
              <ImportClip
                label="导入目标录像"
                className="is-prominent"
                load={(f) => loadSide('target', f)}
              />
            )}
          </div>
        ) : (
          <span className="text-xs text-neutral-500 truncate max-w-[340px]">
            {files.ref.clip
              ? `${files.ref.clip.name}${files.ref.clip.clock ? ' · 已校准' : ' · 待校准'}`
              : '双圈与单圈共享同一份本地录像'}
          </span>
        )}
      </div>

      {mode === 'duel' ? (
        <DistanceComparison
          session={session}
          files={files}
          region={region}
          editing={editingSide}
          onEdit={setEditingSide}
          onRef={onRef}
          onTarget={onTarget}
        />
      ) : (
        <VideoSyncPanel analytics={session} files={files} onSyncS={onSyncS} />
      )}
    </div>
  );
}
