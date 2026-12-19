import { useEffect, useRef, useState } from 'react';
import { Download, Clapperboard } from 'lucide-react';
import type { Movie } from '../export/encodeMovie';
import { presets, type Sound } from '../export/timeline';

type Props = {
  dual?: boolean;
  create: (sound: Sound) => Movie;
  pause: () => void;
  duration: (sound: Sound) => number;
};

export function MovieExport({ dual = false, create, pause, duration }: Props) {
  const [presetId, setPreset] = useState(0);
  const [sound, setSound] = useState<Sound>('ref');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const controller = useRef<AbortController | null>(null);
  const busy = progress !== null;
  const seconds = duration(sound);
  const preset = presets[presetId];
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );
  async function start() {
    if (controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setError('');
    setDone('');
    setProgress(0);
    try {
      pause();
      const movie = create(sound);
      const { encodeMovie } = await import('../export/encodeMovie');
      const blob = await encodeMovie({
        ...movie,
        preset,
        sound,
        signal: current.signal,
        progress: setProgress,
      });
      current.signal.throwIfAborted();
      const link = document.createElement('a');
      link.download = movie.name + '-' + preset.height + 'p' + preset.fps + '-' + sound + '.mp4';
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      setDone('已生成 ' + link.download + ' · ' + (blob.size / 1e6).toFixed(1) + ' MB');
    } catch (err) {
      if (!current.signal.aborted)
        setError(err instanceof Error ? err.message : '编码失败，请检查录像格式。');
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setProgress(null);
        if (current.signal.aborted) setDone('已取消，未生成文件。');
      }
    }
  }
  return (
    <section className="race race-panel space-y-3">
      <div className="race-head">
        <h3>
          <Clapperboard size={16} />
          {dual ? '双圈合成导出' : '单圈视频导出'}
        </h3>
        <span className="text-xs text-slate-400">
          MP4 · H.264 {sound !== 'mute' && ' + AAC'} · {seconds.toFixed(2)} s
        </span>
      </div>
      <div className="duel-row">
        <select
          aria-label="输出规格"
          value={presetId}
          disabled={busy}
          onChange={(e) => {
            setPreset(+e.target.value);
            setDone('');
            setError('');
          }}
        >
          {presets.map((p, i) => (
            <option key={i} value={i}>
              {p.width} × {p.height} · {p.fps} fps
            </option>
          ))}
        </select>
        <select
          aria-label="导出音轨"
          value={sound}
          disabled={busy}
          onChange={(e) => {
            setSound(e.target.value as Sound);
            setDone('');
            setError('');
          }}
        >
          <option value="ref">{dual ? '基准圈原声' : '保留原声'}</option>
          {dual && <option value="target">目标圈原声</option>}
          <option value="mute">静音</option>
        </select>
        {busy ? (
          <button onClick={() => controller.current?.abort()}>取消导出</button>
        ) : (
          <button className="race-primary" disabled={!(seconds >= 0.1)} onClick={start}>
            <Download size={15} />
            {dual ? '导出双圈 MP4' : '导出片段 MP4'}
          </button>
        )}
      </div>
      {busy && (
        <div className="duel-row" role="status">
          <progress max={100} value={progress} className="flex-1 accent-amber-400" />
          {progress === 0 ? '正在准备音视频…' : '正在合成 ' + progress + '%'}
        </div>
      )}
      {error && (
        <div role="alert" className="break-words text-sm text-rose-300">
          {error}
        </div>
      )}
      {done && (
        <div role="status" className="break-words text-xs text-sky-300">
          {done}
        </div>
      )}
      <p>
        {dual
          ? '导出当前区间一次。所选原声保持原速，另一侧按距离同步。静音时按基准圈计时。'
          : '按入点和出点导出，跟随上方 HUD 开关。'}{' '}
        视频仅在本机合成，请保持当前页面打开。{seconds < 0.1 && ' 请选取至少 0.1 秒的区间。'}
      </p>
    </section>
  );
}
