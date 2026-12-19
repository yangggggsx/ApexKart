import { useEffect, useRef, useState } from 'react';
import { FileCode2, Film, Play, Sparkles, Upload, X } from 'lucide-react';

export type UnifiedUploadPayload = {
  logFile: File;
  videoFile?: File;
  secondVideoFile?: File;
  note?: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: UnifiedUploadPayload) => Promise<void>;
  onTrySample: () => void;
};

const isVideoFile = (f: File) =>
  f.type?.startsWith('video/') || /\.(mov|m4v|mp4|webm|avi|mkv)$/i.test(f.name);
const isLogFile = (f: File) => /\.(vbo|csv|gpx|txt)$/i.test(f.name);

export function ImportModal({ open, onClose, onSubmit, onTrySample }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [logFile, setLogFile] = useState<File | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [secondVideoFile, setSecondVideoFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      setError('');
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    } else if (!open && el.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
  }, [open]);

  const reset = () => {
    setLogFile(null);
    setVideoFile(null);
    setSecondVideoFile(null);
    setNote('');
    setError('');
  };

  const acceptFiles = (list: FileList | File[]) => {
    setError('');
    for (const f of Array.from(list)) {
      if (isLogFile(f)) {
        setLogFile(f);
      } else if (isVideoFile(f)) {
        if (!videoFile) setVideoFile(f);
        else setSecondVideoFile(f);
      } else {
        setError(`不支持的文件类型：${f.name}（请上传 .vbo/.csv/.gpx 或 .mp4/.mov）`);
      }
    }
  };

  const handleConfirm = async () => {
    if (!logFile || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit({
        logFile,
        videoFile: videoFile ?? undefined,
        secondVideoFile: secondVideoFile ?? undefined,
        note: note.trim() || undefined,
      });
      reset();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败，请检查文件格式。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="upload-modal"
      aria-label="上传新场次数据"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="upload-modal-body">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-white">上传新场次</h2>
            <p className="text-xs text-slate-400">
              一次性导入遥测日志与车载录像，自动归档并进入分析
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭上传窗口"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        {/* Unified drop zone */}
        <div
          className={'upload-dropzone' + (dragging ? ' is-dragging' : '')}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files?.length) acceptFiles(e.dataTransfer.files);
          }}
        >
          <Upload size={22} className="text-amber-400" />
          <p className="text-sm font-medium text-slate-200">
            将 VBO / CSV / GPX 和 MP4 / MOV 一起拖到这里
          </p>
          <span className="text-xs text-slate-400">支持同时拖入日志文件与车载视频，本地离线处理</span>
        </div>

        {/* Two clean file pickers */}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={'upload-slot' + (logFile ? ' is-filled' : '')}>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <FileCode2 size={15} className="text-sky-400" />
              <span>遥测日志（必选）</span>
            </div>
            <div className="truncate text-xs text-slate-400">
              {logFile ? logFile.name : '点击选择 .vbo / .csv / .gpx'}
            </div>
            <input
              type="file"
              className="sr-only"
              accept=".vbo,.csv,.gpx,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setLogFile(f);
              }}
            />
          </label>

          <label className={'upload-slot' + (videoFile ? ' is-filled' : '')}>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Film size={15} className="text-amber-400" />
              <span>车载录像（可选）</span>
            </div>
            <div className="truncate text-xs text-slate-400">
              {videoFile
                ? secondVideoFile
                  ? `${videoFile.name} + 1 段`
                  : videoFile.name
                : '点击选择 .mp4 / .mov（支持多选）'}
            </div>
            <input
              type="file"
              multiple
              className="sr-only"
              accept="video/*,.mp4,.mov"
              onChange={(e) => {
                if (e.target.files?.length) acceptFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {videoFile && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
            <span className="truncate">
              已选视频：{videoFile.name}
              {secondVideoFile ? ` / ${secondVideoFile.name}` : '（整场录像）'}
            </span>
            <button
              type="button"
              className="text-slate-400 hover:text-white"
              onClick={() => {
                setVideoFile(null);
                setSecondVideoFile(null);
              }}
            >
              清除视频
            </button>
          </div>
        )}

        <label className="grid gap-1.5 text-xs text-slate-300">
          <span>场次备注（可选）</span>
          <input
            type="text"
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：8号车 · 热胎 · 晴天 · 重点练 T4 出弯"
            className="rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-400"
          />
        </label>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => {
              onClose();
              onTrySample();
            }}
          >
            <Sparkles size={14} className="text-amber-400" />
            先体验示例场次
          </button>
          <div className="flex items-center gap-2">
            <button type="button" className="ghost" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="solid"
              disabled={!logFile || busy}
              onClick={handleConfirm}
            >
              <Play size={14} />
              {busy ? '正在解析…' : '开始分析'}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
