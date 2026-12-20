import { PersonalCoach, type CoachSubView } from './components/PersonalCoach';
import { initialOptions, type Focus } from './telemetry/personalCoach';
import { History } from './history/History';
import { reopen, useArchive, type Loaded } from './history/useArchive';
import { remove as removeArchivedEntry } from './history/storage';
import { chronological } from './history/model';
import { useEffect, useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  Film,
  Upload,
  User,
  X,
} from 'lucide-react';
import { ImportModal, type UnifiedUploadPayload } from './components/ImportModal';
import { Overview } from './components/Overview';
import { TelemetryDesk } from './components/TelemetryDesk';
import { SavedGates } from './components/TrackEditor';
import type { TrackModel } from './telemetry/trackModel';
import { VideoStudio } from './components/VideoStudio';
import { useRecordings } from './components/VideoCalibration';

import { GateRecovery, LogQualityPanel } from './components/LogQuality';
import { NoValidLapError, runFullAnalysis } from './telemetry/analyzeSession';
import { generateSampleDragyVbo } from './telemetry/sampleSession';
import { ParseOptions } from './telemetry/types';

type ActiveTab = 'history' | 'telemetry' | 'coach' | 'video';

const tabs = [
  { id: 'telemetry', short: '遥测', label: '遥测工作台' },
  { id: 'coach', short: '教练', label: 'AI 赛车教练' },
  { id: 'video', short: '视频', label: '视频复盘' },
] as const;
const SAMPLE_FILE_NAMES = new Set([
  'dragy-pro-4stroke-outdoor-10hz-sample.vbo',
  'sample-dragy-pro-10hz-karting.vbo',
]);
const isSampleFileName = (name: string) => SAMPLE_FILE_NAMES.has(name);

export default function App() {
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
  const [coachSubView] = useState<CoachSubView>(() =>
    window.location.hash === '#review' ? 'matrix' : 'line',
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    window.location.hash === '#history' || window.location.hash === '#profile'
      ? 'history'
      : window.location.hash === '#coach' || window.location.hash === '#review'
        ? 'coach'
        : window.location.hash === '#duel' || window.location.hash === '#video'
          ? 'video'
          : 'telemetry',
  );
  const [activeS, setActiveS] = useState<number | null>(null);
  const [focusedCornerId, setFocusedCornerId] = useState<string | null>(null);
  const [isSettingGate, setIsSettingGate] = useState<boolean>(false);
  const [hydrated, setHydrated] = useState<boolean>(false);

  const { analytics, parseError } = useMemo(() => {
    if (!hydrated) return { analytics: null, parseError: null };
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
    hydrated,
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
    if (next) {
      void library.persistTrackForVenue(next);
    }
  };
  const library = useArchive(analytics, parseOptions, track, customGatePoints, {
    fileName,
    fileText,
  });
  const request = useRef(0);
  const autoRestoredRef = useRef(false);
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
    keepCurrentTab = false,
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
    if (!keepCurrentTab) toggleHistory(false);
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
  // Once any real VBO has been imported, auto-restore the latest real session on startup
  // and purge any archived sample VBO so the sample track never reappears.
  useEffect(() => {
    if (!library.ready || autoRestoredRef.current) return;
    autoRestoredRef.current = true;
    const allSorted = library.data.entries.slice().sort(chronological).reverse();
    const realEntries = allSorted.filter((e) => !isSampleFileName(e.fileName));
    if (realEntries.length === 0) {
      setHydrated(true);
      return;
    }
    const staleSamples = allSorted.filter((e) => isSampleFileName(e.fileName));
    void (async () => {
      try {
        const loaded = await reopen(library.data, realEntries[0]);
        loadSession(loaded, undefined, true);
        if (staleSamples.length > 0) {
          for (const s of staleSamples) {
            await removeArchivedEntry(s.id).catch(() => {});
          }
          await library.refresh().catch(() => {});
        }
      } catch {
        // Fallback cleanly if storage read fails
      } finally {
        setHydrated(true);
      }
    })();
  }, [library.ready, library.data]);
  const handleFileUpload = async (file: File, videos?: { ref?: File; target?: File }, note?: string) => {
    if (file.type?.startsWith('video/') || /\.(mov|m4v|mp4|webm|avi|mkv|json)$/i.test(file.name))
      return;
    const id = ++request.current;
    const loaded = await library.prepare(file, await file.text());
    if (note) loaded.note = note;
    if (id === request.current) {
      loadSession(loaded, videos);
      // If user uploaded a real VBO, purge any previously archived sample entries/tracks
      if (!isSampleFileName(file.name)) {
        const staleSamples = library.data.entries.filter((e) => isSampleFileName(e.fileName));
        if (staleSamples.length > 0) {
          void (async () => {
            for (const s of staleSamples) {
              await removeArchivedEntry(s.id).catch(() => {});
            }
            await library.refresh().catch(() => {});
          })();
        }
      }
    }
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
  const savedEntries = useMemo(() => {
    const sorted = library.data.entries.slice().sort(chronological).reverse();
    const real = sorted.filter((e) => !isSampleFileName(e.fileName));
    return real.length > 0 ? real : sorted;
  }, [library.data.entries]);
  const hasRealSessions = useMemo(
    () => library.data.entries.some((e) => !isSampleFileName(e.fileName)),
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

  const inlineDeskSession = activeTab === 'telemetry' && !!analytics && !parseError;
  const hideTopSession =
    inlineDeskSession || ((activeTab === 'coach' || activeTab === 'video') && !!analytics && !parseError);
  const sessionBar = (
    <div className={'session-row' + (inlineDeskSession ? ' is-sidebar' : '')}>
      <div className="log-name">
        <strong title={primaryTitle}>{primaryTitle}</strong>
        {savedEntries.length > 0 ? (
          <select
            aria-label="切换历史场次"
            className="vbo-inline-select"
            value={library.current?.id ?? ''}
            onChange={(e) => {
              if (e.target.value) void switchSavedEntry(e.target.value);
            }}
            title={fileName}
          >
            {!library.current && <option value="">{fileName}</option>}
            {savedEntries.map((e) => {
              const courseName =
                library.data.courses.find((c) => c.id === e.trackId)?.model.name ?? '';
              const cleanCourse =
                courseName &&
                courseName !== '本场赛道' &&
                !/^赛道\s+\d+\s*m\s*·\s*[a-f0-9]+$/i.test(courseName)
                  ? `${courseName} · `
                  : '';
              return (
                <option key={e.id} value={e.id}>
                  {e.id === library.current?.id
                    ? fileName
                    : `${cleanCourse}${e.day} · ${e.fileName}`}
                </option>
              );
            })}
          </select>
        ) : (
          showSubFileName && (
            <span className="max-w-[200px] truncate text-xs text-neutral-500" title={fileName}>
              {fileName}
            </span>
          )
        )}
      </div>
      <div className="session-tools">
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
  );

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
              type="button"
              className="solid upload-action"
              title="上传 VBO 日志或车载视频"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={15} />
              上传 VBO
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
        {!hydrated ? (
          <div className="flex min-h-[60vh] items-center justify-center text-xs text-neutral-500">
            正在载入你的训练记录…
          </div>
        ) : (
          <>
        {activeTab !== 'history' && !hideTopSession && sessionBar}
        {activeTab === 'history' ? (
          <History
            unavailable={library.unavailable}
            current={library.current}
            data={library.data}
            refresh={library.refresh}
            load={loadSession}
            onUpload={() => setUploadOpen(true)}
            parseOptions={parseOptions}
            onChangeParseOptions={(next) => {
              resetPractice();
              setParseOptions(next);
            }}
            detectedCoordFormat={analytics?.detectedCoordFormat}
            onDownloadSampleVbo={hasRealSessions ? undefined : handleDownloadSampleVbo}
            track={analytics?.track}
            applyTrack={applyTrack}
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
                setActiveTab('telemetry');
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
            {activeTab === 'coach' && (
              <PersonalCoach
                key={coachSubView}
                past={library.past}
                session={analytics}
                options={practice}
                update={setPractice}
                selected={coachTurn}
                choose={setCoachTurn}
                inspect={inspectPractice}
                initialSubView={coachSubView}
                onCompareInDesk={(refLap, targetLap, cornerId) => {
                  setReferenceLapNumber(refLap);
                  setTargetLapNumber(targetLap);
                  setActiveS(null);
                  setFocusedCornerId(cornerId);
                  setActiveTab('telemetry');
                }}
                onCompareInVideo={(refLap, targetLap, startS, endS, name) => {
                  setReferenceLapNumber(refLap);
                  setTargetLapNumber(targetLap);
                  setRegion({ start: startS, end: endS, name });
                  setActiveTab('video');
                }}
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
            {activeTab === 'telemetry' && (
              <TelemetryDesk
                session={analytics}
                header={sessionBar}
                overview={
                  <Overview
                    compact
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
                }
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
          </>
        )}
      </main>
    </div>
  );
}
