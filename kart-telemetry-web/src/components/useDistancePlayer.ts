import { useEffect, useRef, useState } from 'react';
import { follow, type Span, type VideoTiming } from '../telemetry/distanceVideo';

// The reference decoder drives playback. Manual seeks and pauses always
// position both players from the same station, including the exact finish.
export function useDistancePlayer(
  ref: VideoTiming,
  target: VideoTiming,
  span: Span,
  live: boolean,
) {
  const left = useRef<HTMLVideoElement>(null),
    right = useRef<HTMLVideoElement>(null);
  const [s, setS] = useState(span.start);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [skew, setSkew] = useState(0);
  const pos = useRef(span.start);
  const controls = useRef({ speed, loop });
  controls.current = { speed, loop };

  function position(value: number) {
    pos.current = Math.min(span.end, Math.max(span.start, value));
    setS(pos.current);
  }
  function align() {
    const a = left.current,
      b = right.current;
    if (a && a.readyState >= 1) a.currentTime = Math.max(0, ref.timeAt(pos.current));
    if (b && b.readyState >= 1) b.currentTime = Math.max(0, target.timeAt(pos.current));
    setSkew(0);
  }
  useEffect(() => {
    if (!playing && live) align();
  }, [ref, target, live, playing]);
  function seek(value: number) {
    setPlaying(false);
    left.current?.pause();
    right.current?.pause();
    position(value);
    align();
  }
  function toggle() {
    if (playing) {
      seek(pos.current);
      return;
    }
    if (pos.current >= span.end - 0.001) seek(span.start);
    setError('');
    setPlaying(true);
  }
  function fail() {
    setPlaying(false);
    setError('播放失败，请检查视频编码或重新导入文件。');
  }
  useEffect(() => {
    if (!playing) return;
    const a = left.current,
      b = right.current;
    let request = 0,
      closed = false;
    let last = performance.now();
    const play = (v: HTMLVideoElement) => {
      if (v.paused && !v.ended)
        v.play().catch((e) => {
          if (!closed && e.name !== 'AbortError') fail();
        });
    };
    const tick = (now: number) => {
      const { speed, loop } = controls.current;
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      request = requestAnimationFrame(tick);
      const rate = speed * ref.scale;
      if (!live) {
        position(ref.positionAt(ref.timeAt(pos.current) + dt * rate));
      } else if (a && b) {
        if (a.error || b.error) {
          fail();
          return;
        }
        if (
          a.seeking ||
          b.seeking ||
          (!a.ended && a.readyState < 2) ||
          (!b.ended && b.readyState < 2)
        ) {
          a.pause();
          b.pause();
          return;
        }
        const sync = follow(ref, target, a.currentTime, b.currentTime, rate);
        position(sync.s);
        setSkew(sync.error);
        if (a.ended || b.ended || a.currentTime >= ref.timeAt(span.end) - 0.001) {
          position(span.end);
        } else if (sync.seek) {
          a.pause();
          b.pause();
          b.currentTime = sync.desired;
          return;
        } else {
          if (a.playbackRate !== rate) a.playbackRate = rate;
          if (Math.abs(b.playbackRate - sync.speed) > 0.015) b.playbackRate = sync.speed;
          play(a);
          play(b);
        }
      }
      if (pos.current >= span.end - 0.00001) {
        if (!loop) {
          seek(span.end);
          return;
        }
        a?.pause();
        b?.pause();
        position(span.start);
        align();
      }
    };
    // Background tabs throttle animation callbacks independently of media.
    const visibility = () => {
      if (document.hidden) seek(pos.current);
    };
    document.addEventListener('visibilitychange', visibility);
    request = requestAnimationFrame(tick);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      closed = true;
      cancelAnimationFrame(request);
      a?.pause();
      b?.pause();
    };
  }, [playing, ref, target, span.start, span.end, live]);
  return {
    s,
    left,
    right,
    playing,
    speed,
    setSpeed,
    loop,
    setLoop,
    skew,
    seek,
    toggle,
    error,
    fail,
    align,
  };
}
