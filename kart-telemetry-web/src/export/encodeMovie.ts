import {
  MP4,
  QTFF,
  WEBM,
  MATROSKA,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  canEncodeAudio,
  canEncodeVideo,
  type WrappedCanvas,
} from 'mediabunny';
import { audioWindow, schedule, type Preset, type Sound, type Timeline } from './timeline';

export type Paint = (ctx: CanvasRenderingContext2D, s: number, media: number) => void;
export type Movie = { ref: File; target?: File; timeline: Timeline; paint?: Paint; name: string };
type Job = Movie & {
  sound: Sound;
  preset: Preset;
  signal: AbortSignal;
  progress: (percent: number) => void;
};

async function sourceFrames(input: Input, times: Float64Array, width: number, height: number) {
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode()))
    throw new Error('无法解码视频。请使用本机支持的 H.264 MP4 录像。');
  const first = await track.getFirstTimestamp();
  // Edited files may lead with audio before their first picture.
  if (first > times[0]) for (let i = 0; i < times.length && times[i] < first; i++) times[i] = first;
  return new CanvasSink(track, { width, height, fit: 'contain', poolSize: 2 }).canvasesAtTimestamps(
    times,
  );
}

async function audioWriter(input: Input, start: number, duration: number, signal: AbortSignal) {
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error('所选录像没有音轨。请选择另一侧原声或静音导出。');
  if (!(await track.canDecode())) throw new Error('无法解码此音轨，请更换录像或选择静音。');
  const rate = await track.getSampleRate();
  const channels = await track.getNumberOfChannels();
  const bitrate = channels === 1 ? 96000 : 192000;
  if (
    channels > 2 ||
    !(await canEncodeAudio('aac', { sampleRate: rate, numberOfChannels: channels, bitrate }))
  )
    throw new Error('当前浏览器无法将该音轨编码为 AAC，请使用支持 AAC 的浏览器或选择静音。');
  const source = new AudioBufferSource({ codec: 'aac', bitrate });
  const packets = new AudioBufferSink(track).buffers(Math.max(0, start - 0.1), start + duration);
  let packet = await packets.next(),
    cursor = 0,
    received = false;
  const total = Math.round(duration * rate);
  return {
    source,
    close: () => packets.return(),
    async writeUntil(seconds: number) {
      const end = Math.min(total, Math.round(seconds * rate));
      if (end <= cursor) return;
      const out = new AudioBuffer({
        sampleRate: rate,
        length: end - cursor,
        numberOfChannels: channels,
      });
      while (!packet.done) {
        signal.throwIfAborted();
        const { timestamp, buffer } = packet.value;
        if (buffer.sampleRate !== rate || buffer.numberOfChannels !== channels)
          throw new Error('音轨参数中途发生变化，无法连续导出。');
        const offset = Math.round((timestamp - start) * rate);
        if (offset >= end) break;
        const cut = audioWindow(offset, buffer.length, cursor, end);
        if (cut) {
          received = true;
          for (let c = 0; c < channels; c++)
            out
              .getChannelData(c)
              .set(
                buffer.getChannelData(c).subarray(cut.source, cut.source + cut.count),
                cut.destination,
              );
        }
        if (offset + buffer.length > end) break;
        packet = await packets.next();
      }
      if (end === total && !received) throw new Error('该区间没有音频样本，请更换原声或选择静音。');
      await source.add(out);
      cursor = end;
    },
  };
}

type Reader = AsyncGenerator<WrappedCanvas | null, void, unknown>;
async function picture(reader: Reader) {
  const frame = (await reader.next()).value;
  if (!frame) throw new Error('缺少对应录像画面，请核对素材是否完整。');
  return frame.canvas;
}

// Decode and compose offline. Timestamps come only from the selected frame grid.
export async function encodeMovie(job: Job): Promise<Blob> {
  const {
    signal,
    preset: { width, height, fps, bitrate },
    timeline,
    sound,
  } = job;
  signal.throwIfAborted();
  if (!(await canEncodeVideo('avc', { width, height, frameRate: fps, bitrate })))
    throw new Error('此浏览器无法编码所选 H.264 规格，请尝试较低规格或新版 Chrome。');
  const frames = schedule(timeline, fps);
  const input = (file: File) =>
    new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new BlobSource(file) });
  const left = input(job.ref);
  const right = job.target ? input(job.target) : undefined;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new BufferTarget(),
  });
  const readers: Reader[] = [];
  let audio: Awaited<ReturnType<typeof audioWriter>> | undefined;
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('无法创建视频合成画布。');
    const video = new CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 1 });
    output.addVideoTrack(video, { frameRate: fps });
    if (sound !== 'mute') {
      audio = await audioWriter(
        sound === 'target' && right ? right : left,
        timeline.audioStart,
        timeline.duration,
        signal,
      );
      output.addAudioTrack(audio.source);
    }
    readers.push(
      await sourceFrames(left, frames.ref, right ? width / 2 : width, right ? height / 2 : height),
    );
    if (right) readers.push(await sourceFrames(right, frames.target, width / 2, height / 2));
    signal.throwIfAborted();
    await output.start();
    const batch = Math.max(1, Math.floor(fps / 4));
    for (let i = 0; i < frames.count; i++) {
      signal.throwIfAborted();
      if (audio && i % batch === 0) await audio.writeUntil((i + batch) / fps);
      const images = await Promise.all(readers.map(picture));
      if (right) {
        ctx.fillStyle = '#060e1e';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(images[0], 0, height / 6);
        ctx.drawImage(images[1], width / 2, height / 6);
      } else ctx.drawImage(images[0], 0, 0);
      ctx.save();
      ctx.scale(width / 1920, height / 1080);
      job.paint?.(ctx, frames.distance[i], frames.ref[i]);
      ctx.restore();
      await video.add(i / fps, 1 / fps);
      if (i % batch === 0) {
        job.progress(Math.floor((99 * i) / frames.count));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    return new Blob([output.target.buffer!], { type: 'video/mp4' });
  } finally {
    if (output.state === 'started') await output.cancel().catch(() => {});
    await Promise.allSettled([...readers.map((reader) => reader.return()), audio?.close()]);
    left.dispose();
    right?.dispose();
    canvas.width = canvas.height = 0;
  }
}
