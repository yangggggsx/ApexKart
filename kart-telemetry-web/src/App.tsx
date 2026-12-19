import { PersonalCoach } from './components/PersonalCoach';
import { initialOptions, type Focus } from './telemetry/personalCoach';
import { History } from './history/History';
import { useArchive, type Loaded } from './history/useArchive';
import { useMemo, useState, useRef } from 'react';
import {
  Download,
  GitCompare,
  Home,
  Plus,
  X,
  SlidersHorizontal,
} from 'lucide-react';
import { ImportModal, type UnifiedUploadPayload } from './components/ImportModal';
import { Overview } from './components/Overview';
import { TelemetryDesk } from './components/TelemetryDesk';
import { SavedGates } from './components/TrackEditor';
import { RaceReview } from './components/RaceReview';
import type { TrackModel } from './telemetry/trackModel';
import { CoachingPanel } from './components/CoachingPanel';
import { DistanceComparison } from './components/DistanceComparison';
import { useRecordings } from './components/VideoCalibration';
import { VideoSyncPanel } from './components/VideoSyncPanel';

import { GateRecovery, LogQualityPanel } from './components/LogQuality';
import { NoValidLapError, runFullAnalysis } from './telemetry/analyzeSession';
import { generateSampleDragyVbo } from './telemetry/sampleSession';
import { ParseOptions, VboCoordFormat } from './telemetry/types';

type ActiveTab = 'history' | 'coach' | 'review' | 'telemetry' | 'coaching' | 'video' | 'duel';

const tabs = [
  { id: 'telemetry', short: '遥测', label: '遥测工作台' },
  { id: 'review', short: '分析', label: '专业分析' },
  { id: 'coach', short: '教练', label: 'AI 赛车教练' },
  { id: 'coaching', short: '复盘', label: '弯段复盘' },
  { id: 'duel', short: '双圈', label: '双圈视频' },
  { id: 'video', short: '剪辑', label: '视频剪辑' },
] as const;
export default function App() {
  const config = useRef<HTMLDialogElement>(null);
  const refPicker = useRef<HTMLInputElement>(null);

  const sampleVbo = useMemo(() => generateSampleDragyVbo(), []);

  const [fileName, setFileName] = useState<string>('dragy-pro-4stroke-outdoor-10hz-sample.vbo');
  const [fileText, setFileText] = useState<string>(sampleVbo);
  const [externalRefFile, setExternalRefFile] = useState<{
    fileName: string;
    fileText: string;
    parseOptions?: ParseOptions;
  } | null>(null);
  const [parseOptions, setParseOptions] = useState<ParseOptions>({
    coordFormat: 'auto',
    invertLongitude: true,
  });
  const [customGatePoints, setCustomGatePoints] = useState<{
    p1: { x: number; y: number };
    p2: { x: number; y: number };
  } | null>(null);
  const [referenceLapNumber, setReferenceLapNumber] = useState<number | null>(null);
  const [targetLapNumber, setTargetLapNumber] = useState<number | null>(null);

  const files = useRecordings();
  const [practice, setPractice] = useState(initialOptions);
  const [coachTurn, setCoachTurn] = useState('');
  const resetPractice = () => {
    setPractice((prev) => ({ ...initialOptions, goal: prev.goal, budget: prev.budget }));
    setCoachTurn('');
  };
  const inspectPractice = (card: Focus, video: boolean) => {
    setReferenceLapNumber(card.fast.lapNumber);
    setTargetLapNumber(card.slow.lapNumber);
    setActiveS(null);
    setFocusedCornerId(card.turn.id);
    if (video) {
      const entry = card.concern === '入口前已有速度差';
      setRegion({
        start: entry ? Math.max(0, card.turn.start - 30) : card.turn.start,
        end: practice.goal === 'exit' ? card.turn.followEnd : card.turn.end,
        name:
          card.turn.id +
          (entry ? ' · 含入口前段' : practice.goal === 'exit' ? ' · 含出口后段' : ''),
      });
    }
    setActiveTab(video ? 'duel' : 'telemetry');
  };
  const [uploadOpen, setUploadOpen] = useState(false);
  const [region, setRegion] = useState<{ start: number; end: number; name: string }>();
  const [track, setTrack] = useState<TrackModel>();
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    window.location.hash === '#telemetry'
      ? 'telemetry'
      : window.location.hash === '#coach'
        ? 'coach'
        : window.location.hash === '#duel'
          ? 'duel'
          : window.location.hash === '#review'
            ? 'review'
            : window.location.hash === '#video'
              ? 'video'
              : 'history',
  );
  const [activeS, setActiveS] = useState<number | null>(null);
  const [focusedCornerId, setFocusedCornerId] = useState<string | null>(null);
  const [isSettingGate, setIsSettingGate] = useState<boolean>(false);

  const { analytics, parseError } = useMemo(() => {
    try {
      const analytics = runFullAnalysis({
        track,
        fileName,
        fileText,
        parseOptions,
        externalRefFile,
        customGatePoints,
        referenceLapNumber,
        targetLapNumber,
      });
      return { analytics, parseError: null };
    } catch (err) {
      return {
        analytics: null,
        parseError: err instanceof Error ? err : new Error('解析文件失败，请检查文件格式。'),
      };
    }
  }, [
    track,
    fileName,
    fileText,
    externalRefFile,
    parseOptions,
    customGatePoints,
    referenceLapNumber,
    targetLapNumber,
  ]);

  const applyTrack = (next?: TrackModel) => {
    resetPractice();
    setTrack(next);
    setCustomGatePoints(null);
    setFocusedCornerId(null);
    setIsSettingGate(false);
    setActiveS(null);
    if (!next || next.gate !== analytics?.startFinishLine) {
      setReferenceLapNumber(null);
      setTargetLapNumber(null);
    }
  };
  const library = useArchive(analytics, parseOptions, track, customGatePoints, {
    fileName,
    fileText,
  });
  const request = useRef(0);
  const toggleHistory = (show: boolean) => {
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search + (show ? '#history' : ''),
    );
    setActiveTab(show ? 'history' : 'telemetry');
    if (window.scrollY) window.scrollTo(0, 0);
  };
  const loadSession = (
    file: Loaded,
    videos?: { ref?: File; target?: File },
  ) => {
    request.current++;
    library.activate(file);
    resetPractice();
    files.clear();
    if (videos?.ref) {
      files.ref.set({
        file: videos.ref,
        url: URL.createObjectURL(videos.ref),
        name: videos.ref.name,
      });
      if (videos.target) {
        files.setSplit(true);
        files.target.set({
          file: videos.target,
          url: URL.createObjectURL(videos.target),
          name: videos.target.name,
        });
      }
    }
    setRegion(undefined);
    setExternalRefFile(file.ref ?? null);
    toggleHistory(false);
    setIsSettingGate(false);
    setTrack(file.track);
    setParseOptions(file.parseOptions);
    setFileName(file.fileName);
    setFileText(file.fileText);
    setCustomGatePoints(null);
    setReferenceLapNumber(file.ref ? 0 : null);
    setTargetLapNumber(null);
    setFocusedCornerId(null);
    setActiveS(null);
  };
  const handleFileUpload = async (file: File, videos?: { ref?: File; target?: File }, note?: string) => {
    if (file.type?.startsWith('video/') || /\.(mov|m4v|mp4|webm|avi|mkv|json)$/i.test(file.name))
      return;
    const id = ++request.current;
    const loaded = await library.prepare(file, await file.text());
    if (note) loaded.note = note;
    if (id === request.current) loadSession(loaded, videos);
  };
  const handleUnifiedUpload = async ({
    logFile,
    videoFile,
    secondVideoFile,
    note,
  }: UnifiedUploadPayload) => {
    await handleFileUpload(
      logFile,
      videoFile ? { ref: videoFile, target: secondVideoFile } : undefined,
      note,
    );
  };
  const openSampleSession = () => {
    setFileName('dragy-pro-4stroke-outdoor-10hz-sample.vbo');
    setFileText(sampleVbo);
    setExternalRefFile(null);
    setTrack(undefined);
    setCustomGatePoints(null);
    setReferenceLapNumber(null);
    setTargetLapNumber(null);
    setFocusedCornerId(null);
    setActiveS(null);
    resetPractice();
    toggleHistory(false);
  };
  const handleExternalRefUpload = async (file: File) => {
    const id = request.current;
    const text = await file.text();
    if (id !== request.current) return;
    setExternalRefFile({ fileName: file.name, fileText: text });
    setReferenceLapNumber(0);
  };

  const handleDownloadSampleVbo = () => {
    const blob = new Blob([sampleVbo], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample-dragy-pro-10hz-karting.vbo';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleSelectCornerFromCoaching = (cornerId: string | null) => {
    setFocusedCornerId(cornerId);
    if (cornerId && activeTab !== 'telemetry') {
      setActiveTab('telemetry');
    }
  };

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files ?? []);
        const log = dropped.find((f) => /\.(vbo|csv|gpx|txt)$/i.test(f.name));
        const vids = dropped.filter(
          (f) => f.type?.startsWith('video/') || /\.(mov|m4v|mp4|webm|avi|mkv)$/i.test(f.name),
        );
        if (log) {
          void handleFileUpload(
            log,
            vids.length ? { ref: vids[0], target: vids[1] } : undefined,
          );
        }
      }}
      className="apex min-h-screen"
    >
      <header className="topline">
        <div className="mast">
          <h1
            className="wordmark"
            aria-label="ApexKart 遥测工作台"
            onClick={() => toggleHistory(true)}
            title="返回训练中心首页"
          >
            <svg width="23" height="18" viewBox="0 0 23 18" aria-hidden="true">
              <path d="M0 17 6 1h6L6 17zM10 17l6-16h6l-6 16z" fill="currentColor" />
            </svg>
            ApexKart
          </h1>
          {analytics && activeTab !== 'history' && (
            <nav className="top-tabs" aria-label="工作台">
              {tabs.map(({ id, label, short }) => (
                <button
                  key={id}
                  data-short={short}
                  aria-label={id === 'video' ? 'Osmo Nano 视频对齐与剪辑' : label}
                  aria-current={activeTab === id ? 'page' : undefined}
                  onClick={() => {
                    if (id === 'duel') setRegion(undefined);
                    setActiveTab(id);
                  }}
                >
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          )}
          <div className="top-actions">
            <button
              className="top-action"
              title={activeTab === 'history' ? '进入当前分析' : '返回首页'}
              aria-label={activeTab === 'history' ? '进入当前分析' : '返回首页'}
              onClick={() => toggleHistory(activeTab !== 'history')}
            >
              <Home size={16} />
              <span>{activeTab === 'history' ? '当前工作台' : '首页'}</span>
            </button>
            <button
              className="top-action"
              title="导入设置"
              aria-label="导入设置"
              onClick={() => config.current?.showModal()}
            >
              <SlidersHorizontal size={17} />
            </button>
            <dialog
              className="log-options"
              ref={config}
              aria-label="导入设置"
              onClick={(e) => {
                if (e.target === e.currentTarget) config.current?.close();
              }}
            >
              <div>
                <div className="flex items-center justify-between">
                  <h2>导入设置</h2>
                  <button aria-label="关闭" onClick={() => config.current?.close()}>
                    <X size={18} />
                  </button>
                </div>
                <p>VBO 坐标编码</p>
                <select
                  value={parseOptions.coordFormat}
                  onChange={(e) => {
                    resetPractice();
                    setParseOptions((prev) => ({
                      ...prev,
                      coordFormat: e.target.value as VboCoordFormat,
                    }));
                  }}
                  title="VBO 坐标编码格式"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="auto">VBO 坐标：自动识别</option>
                  <option value="racelogic_minutes">Racelogic 总分制 (÷60)</option>
                  <option value="ddmm">度分格式 (DDMM.MMMM)</option>
                  <option value="decimal_deg">纯十进制度</option>
                </select>
                <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={parseOptions.invertLongitude}
                    onChange={(e) => {
                      resetPractice();
                      setParseOptions((prev) => ({
                        ...prev,
                        invertLongitude: e.target.checked,
                      }));
                    }}
                    className="accent-amber-500"
                  />
                  东经取反(VBO标准)
                </label>

                {analytics && <p>当前坐标识别 · {analytics.detectedCoordFormat}</p>}
                <button className="sample-save" onClick={handleDownloadSampleVbo}>
                  <Download size={16} />
                  导出示例 .vbo
                </button>
                <button className="solid" onClick={() => config.current?.close()}>
                  完成
                </button>
              </div>
            </dialog>
            {activeTab !== 'history' && (
              <input
                ref={refPicker}
                type="file"
                aria-label="加载外部基准"
                hidden
                accept=".vbo,.csv,.gpx,.txt"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleExternalRefUpload(f);
                  e.target.value = '';
                }}
              />
            )}
            <button
              type="button"
              className="solid upload-action"
              title="上传 VBO/CSV/GPX 日志与车载视频"
              onClick={() => setUploadOpen(true)}
            >
              <Plus size={16} />
              上传新场次
            </button>
          </div>
        </div>
      </header>
      <ImportModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSubmit={handleUnifiedUpload}
        onTrySample={openSampleSession}
      />
      <main className="workspace">
        {activeTab !== 'history' && (
          <div className="session-row">
            <div className="log-name">
              <strong title={fileName}>{fileName}</strong>
              {fileText === sampleVbo && <small>示例</small>}
            </div>
            {analytics && (
              <div className="file-meta">
                <span>{analytics.sampleRateHz} Hz</span>
                <span>{Math.round(analytics.track.centerline.at(-1)!.s)} m</span>
                <span>{analytics.corners.length} 个弯道</span>
              </div>
            )}
            <div className="session-tools">
              {analytics && <LogQualityPanel session={analytics} />}
              {externalRefFile ? (
                <button
                  className="ghost"
                  onClick={() => {
                    setExternalRefFile(null);
                    setReferenceLapNumber(null);
                  }}
                  title="移除外部基准场次"
                >
                  <GitCompare size={15} />
                  <span className="truncate max-w-[140px]">{externalRefFile.fileName}</span>
                  <X size={15} />
                </button>
              ) : (
                <button
                  className="ghost"
                  onClick={() => refPicker.current?.click()}
                  title="加载外部基准场次"
                >
                  <GitCompare size={15} />
                  外部基准
                </button>
              )}
            </div>
          </div>
        )}
        {activeTab !== 'history' &&
          analytics?.quality.warnings.map((w) => (
            <p key={w} className="text-xs text-amber-200">
              {w}
            </p>
          ))}
        {activeTab === 'history' ? (
          <History
            unavailable={library.unavailable}
            current={library.current}
            data={library.data}
            refresh={library.refresh}
            load={loadSession}
            onUpload={() => setUploadOpen(true)}
            onTrySample={openSampleSession}
          />
        ) : null}
        {activeTab !== 'history' && library.message && (
          <div className="duel-row text-xs text-slate-400" role="status">
            {library.message}
            {library.current && (
              <span>
                {library.current.day} ·{' '}
                {library.data.courses.find((c) => c.id === library.current?.trackId)?.model.name}
              </span>
            )}
            {library.canUpdate && (
              <button className="underline text-amber-300" onClick={library.archive}>
                按当前设置保存本场
              </button>
            )}
          </div>
        )}
        {activeTab !== 'history' && parseError && (
          <div className="rounded-lg border border-red-500/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">
            {parseError.message}
            {track && (
              <button className="ml-2 underline" onClick={() => applyTrack()}>
                恢复自动识别
              </button>
            )}
            {customGatePoints && (
              <button className="ml-2 underline" onClick={() => setCustomGatePoints(null)}>
                恢复自动起终点
              </button>
            )}
          </div>
        )}

        {activeTab !== 'history' && parseError instanceof NoValidLapError && (
          <>
            <SavedGates
              apply={(t) => {
                applyTrack(t);
                setActiveTab('review');
              }}
            />
            <GateRecovery
              key={fileName}
              samples={parseError.samples}
              onGate={(gate) => {
                setReferenceLapNumber(null);
                setTargetLapNumber(null);
                setFocusedCornerId(null);
                resetPractice();
                setCustomGatePoints(gate);
              }}
            />
          </>
        )}
        {activeTab !== 'history' && analytics && (
          <>
            <Overview
              s={analytics}
              onFocusCorner={(id) => {
                setFocusedCornerId(id);
                setActiveTab('telemetry');
              }}
              onOpenCoach={(id) => {
                if (id) setCoachTurn(id);
                setActiveTab('coach');
              }}
            />
            {activeTab === 'coach' && (
              <PersonalCoach
                past={library.past}
                session={analytics}
                options={practice}
                update={setPractice}
                selected={coachTurn}
                choose={setCoachTurn}
                inspect={inspectPractice}
              />
            )}
            {activeTab === 'duel' && (
              <DistanceComparison
                session={analytics}
                files={files}
                region={region}
                onRef={setReferenceLapNumber}
                onTarget={setTargetLapNumber}
              />
            )}
            {activeTab === 'review' && (
              <RaceReview
                key={analytics.corners.length}
                session={analytics}
                onRef={setReferenceLapNumber}
                onTarget={setTargetLapNumber}
                onCompare={(range) => {
                  setRegion(range);
                  setActiveTab('duel');
                }}
                apply={applyTrack}
                onFocus={handleSelectCornerFromCoaching}
              />
            )}
            {activeTab === 'telemetry' && (
              <TelemetryDesk
                session={analytics}
                activeS={activeS}
                hover={setActiveS}
                focus={focusedCornerId}
                setFocus={setFocusedCornerId}
                onRef={setReferenceLapNumber}
                onTarget={setTargetLapNumber}
                gateMode={isSettingGate}
                toggleGate={() => (track ? applyTrack() : setIsSettingGate((v) => !v))}
                setGate={(gate) => {
                  setFocusedCornerId(null);
                  setActiveS(null);
                  resetPractice();
                  setCustomGatePoints(gate);
                  setIsSettingGate(false);
                  setReferenceLapNumber(null);
                  setTargetLapNumber(null);
                }}
              />
            )}
            {activeTab === 'coaching' && (
              <CoachingPanel
                corners={analytics.corners}
                insights={analytics.insights}
                focusedCornerId={focusedCornerId}
                onSelectCorner={handleSelectCornerFromCoaching}
              />
            )}

            {activeTab === 'video' && <VideoSyncPanel analytics={analytics} onSyncS={setActiveS} />}
          </>
        )}
        {activeTab !== 'history' && analytics && (
          <footer>
            <span>{track ? '模板 · ' + track.name : '本场 PB 距离轴'} · GPS 推算踏板状态</span>
          </footer>
        )}
      </main>
    </div>
  );
}
