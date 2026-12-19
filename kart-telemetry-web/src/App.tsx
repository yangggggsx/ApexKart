import { PersonalCoach } from './components/PersonalCoach';
import { initialOptions, type Focus } from './telemetry/personalCoach';
import { History } from './history/History';
import { reopen, useArchive, type Loaded } from './history/useArchive';
import { chronological } from './history/model';
import { useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  Download,
  Film,
  FolderOpen,
  SlidersHorizontal,
  Upload,
  User,
  X,
} from 'lucide-react';
import { ImportModal, type UnifiedUploadPayload } from './components/ImportModal';
import { Overview } from './components/Overview';
import { TelemetryDesk } from './components/TelemetryDesk';
import { SavedGates } from './components/TrackEditor';
import { RaceReview } from './components/RaceReview';
import type { TrackModel } from './telemetry/trackModel';
import { VideoStudio } from './components/VideoStudio';
import { useRecordings } from './components/VideoCalibration';

import { GateRecovery, LogQualityPanel } from './components/LogQuality';
import { NoValidLapError, runFullAnalysis } from './telemetry/analyzeSession';
import { generateSampleDragyVbo } from './telemetry/sampleSession';
import { ParseOptions, VboCoordFormat } from './telemetry/types';

type ActiveTab = 'history' | 'telemetry' | 'review' | 'coach' | 'video';

const tabs = [
  { id: 'telemetry', short: '遥测', label: '遥测工作台' },
  { id: 'review', short: '分析', label: '弯道分析' },
  { id: 'coach', short: '教练', label: 'AI 赛车教练' },
  { id: 'video', short: '视频', label: '视频复盘' },
] as const;
export default function App() {
  const config = useRef<HTMLDialogElement>(null);
  const quickVboPicker = useRef<HTMLInputElement>(null);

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
    setActiveTab(video ? 'video' : 'telemetry');
  };
  const [uploadOpen, setUploadOpen] = useState(false);
  const [region, setRegion] = useState<{ start: number; end: number; name: string }>();
  const [track, setTrack] = useState<TrackModel>();
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    window.location.hash === '#history' || window.location.hash === '#profile'
      ? 'history'
      : window.location.hash === '#coach'
        ? 'coach'
        : window.location.hash === '#duel' || window.location.hash === '#video'
          ? 'video'
          : window.location.hash === '#review'
            ? 'review'
            : 'telemetry',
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
      window.location.pathname + window.location.search + (show ? '#profile' : ''),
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
  const currentCourseName = useMemo(() => {
    const raw =
      library.data.courses.find((c) => c.id === library.current?.trackId)?.model.name ??
      track?.name ??
      '';
    if (!raw || raw === '本场赛道' || /^赛道\s+\d+\s*m\s*·\s*[a-f0-9]+$/i.test(raw)) return '';
    return raw;
  }, [library.data.courses, library.current?.trackId, track?.name]);
  const primaryTitle =
    currentCourseName && library.current?.day
      ? `${currentCourseName} · ${library.current.day}`
      : library.current?.day
        ? library.current.day
        : currentCourseName
          ? currentCourseName
          : fileText === sampleVbo
            ? '示例场次'
            : fileName;
  const showSubFileName = primaryTitle !== fileName;
  const savedEntries = useMemo(
    () => library.data.entries.slice().sort(chronological).reverse(),
    [library.data.entries],
  );
  const switchSavedEntry = async (entryId: string) => {
    const entry = library.data.entries.find((e) => e.id === entryId);
    if (!entry) return;
    try {
      const loaded = await reopen(library.data, entry);
      loadSession(loaded);
    } catch {
      // Ignore if storage unavailable
    }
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
            onClick={() => toggleHistory(false)}
            title="回到工作台"
          >
            <svg width="23" height="18" viewBox="0 0 23 18" aria-hidden="true">
              <path d="M0 17 6 1h6L6 17zM10 17l6-16h6l-6 16z" fill="currentColor" />
            </svg>
            ApexKart
          </h1>
          {analytics && (
            <nav className="top-tabs" aria-label="工作台">
              {tabs.map(({ id, label, short }) => (
                <button
                  key={id}
                  data-short={short}
                  aria-label={label}
                  aria-current={activeTab === id ? 'page' : undefined}
                  onClick={() => {
                    if (activeTab === 'history') toggleHistory(false);
                    if (id === 'video') setRegion(undefined);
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
              title={activeTab === 'history' ? '返回工作台' : '个人中心'}
              aria-label={activeTab === 'history' ? '返回工作台' : '个人中心'}
              onClick={() => toggleHistory(activeTab !== 'history')}
            >
              {activeTab === 'history' ? <ArrowLeft size={16} /> : <User size={16} />}
              <span>{activeTab === 'history' ? '返回工作台' : '个人中心'}</span>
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
            <input
              ref={quickVboPicker}
              type="file"
              aria-label="快速更换 VBO 日志"
              hidden
              accept=".vbo,.csv,.gpx,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileUpload(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="solid upload-action"
              title="更换 VBO 日志或同时上传车载视频"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={15} />
              更换 VBO
            </button>
          </div>
        </div>
      </header>
      <ImportModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSubmit={handleUnifiedUpload}
      />
      <main className="workspace">
        {activeTab !== 'history' && (
          <div className="session-row">
            <div className="log-name">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <strong title={primaryTitle}>{primaryTitle}</strong>
                {showSubFileName && (
                  <span className="max-w-[260px] truncate text-xs text-slate-500" title={fileName}>
                    {fileName}
                  </span>
                )}
              </div>
            </div>
            <div className="session-tools">
              <button
                type="button"
                className="ghost"
                onClick={() => quickVboPicker.current?.click()}
                title="直接选择新的 .vbo / .csv / .gpx 文件"
              >
                <FolderOpen size={14} />
                选择 VBO 文件
              </button>
              {savedEntries.length > 0 && (
                <select
                  aria-label="切换已保存场次"
                  className="session-switcher"
                  value={library.current?.id ?? ''}
                  onChange={(e) => {
                    if (e.target.value) void switchSavedEntry(e.target.value);
                  }}
                >
                  <option value="">切换历史场次…</option>
                  {savedEntries.map((e) => {
                    const courseName =
                      library.data.courses.find((c) => c.id === e.trackId)?.model.name ?? '未命名赛道';
                    return (
                      <option key={e.id} value={e.id}>
                        {e.day} · {courseName} · {e.pb.toFixed(3)}s
                      </option>
                    );
                  })}
                </select>
              )}
              {files.ref.clip && activeTab !== 'video' && (
                <button
                  className="ghost"
                  onClick={() => setActiveTab('video')}
                  title="打开视频对齐与对比"
                >
                  <Film size={15} className="text-amber-400" />
                  <span>{files.ref.clip.clock ? '查看视频' : '校准录像'}</span>
                </button>
              )}
              {externalRefFile && (
                <button
                  className="ghost"
                  onClick={() => {
                    setExternalRefFile(null);
                    setReferenceLapNumber(null);
                  }}
                  title="移除跨场叠加基准"
                >
                  <span className="truncate max-w-[120px]">叠加：{externalRefFile.fileName}</span>
                  <X size={14} />
                </button>
              )}
              {analytics && <LogQualityPanel session={analytics} />}
            </div>
          </div>
        )}
        {activeTab === 'history' ? (
          <History
            unavailable={library.unavailable}
            current={library.current}
            data={library.data}
            refresh={library.refresh}
            load={loadSession}
            onUpload={() => setUploadOpen(true)}
          />
        ) : null}
        {activeTab !== 'history' && (library.busy || library.canUpdate) && (
          <div className="duel-row text-xs text-slate-400" role="status">
            {library.message}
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
            {activeTab === 'video' && (
              <VideoStudio
                session={analytics}
                files={files}
                region={region}
                onRef={setReferenceLapNumber}
                onTarget={setTargetLapNumber}
                onSyncS={setActiveS}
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
                  setActiveTab('video');
                }}
                onCoach={(cornerId) => {
                  setCoachTurn(cornerId);
                  setActiveTab('coach');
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
          </>
        )}
      </main>
    </div>
  );
}
