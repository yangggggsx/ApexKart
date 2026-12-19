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

  return (
    <div className="space-y-3">
      <div className="studio-switcher">
        <div className="segmented-tabs" role="tablist" aria-label="视频模式">
          <button
            role="tab"
            aria-selected={mode === 'duel'}
            aria-pressed={mode === 'duel'}
            onClick={() => setMode('duel')}
          >
            <Columns2 size={15} />
            双圈同步对比
          </button>
          <button
            role="tab"
            aria-selected={mode === 'single'}
            aria-pressed={mode === 'single'}
            onClick={() => setMode('single')}
          >
            <Film size={15} />
            单圈 HUD 剪辑
          </button>
        </div>
        <span className="text-xs text-slate-400">
          {files.ref.clip
            ? `共享录像：${files.ref.clip.name}${files.ref.clip.clock ? ' · 已校准' : ' · 待以第 1 圈校准'}`
            : '两种模式共享同一份录像与对齐时钟，无需重复导入'}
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
