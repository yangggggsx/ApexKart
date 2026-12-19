// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/App';
import { parseGpx } from '../src/telemetry/vboParser';
import { readTracks, saveTrack, trackKey } from '../src/telemetry/trackModel';
import { run, csv } from './helpers';

it('checks GPX times before deriving GPS speed', () => {
  const track = Array.from(
    { length: 12 },
    (_, i) =>
      '<trkpt lat="38" lon="-90"><time>' +
      new Date(1700000000000 + i * 100).toISOString() +
      '</time></trkpt>',
  ).join('');
  const gpx = '<gpx><trk><trkseg>' + track + '</trkseg></trk></gpx>';
  expect(parseGpx(gpx, 'test.gpx').quality.derivedSpeedPoints).toBe(12);
  expect(() => parseGpx(gpx.replace(/<time>.*?<\/time>/, ''), 'broken.gpx')).toThrow(/时间戳/);
});

it('mounts on home hub, enters sample workspace, switches reference, opens AI coach, then recovers from an incomplete import', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const clickText = async (label: string) => {
    const btn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(label),
    )!;
    await act(async () => btn.click());
  };
  try {
    await act(async () => root.render(<App />));
    // Starts on Home Hub
    expect(el.textContent).toContain('APEXKART 训练中心');
    await clickText('体验示例场次');
    expect(el.textContent).toContain('本场有效圈 5/5');
    expect(el.textContent).toContain('PB L3');
    expect(el.textContent).toContain('模拟圈速');
    await act(async () => el.querySelectorAll('tbody tr')[1].querySelector('button')!.click());
    expect(el.textContent).toContain('基准圈 (L2)');
    expect(el.textContent).toContain('本场 PB 与拼接差 0.10s');
    await clickText('AI 赛车教练');
    expect(el.textContent).toContain('AI 走线对比演示');

    // Open unified upload modal and submit an incomplete log
    await clickText('上传新场次');
    const logInput = el.querySelector<HTMLInputElement>('dialog.upload-modal input[accept*=".vbo"]')!;
    const file = csv(201, (i) => [i / 10, i, 0, 36]);
    Object.defineProperty(logInput, 'files', {
      value: [{ name: 'straight.csv', text: async () => file.fileText }],
    });
    await act(async () => {
      logInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await clickText('开始分析');
    expect(el.textContent).toContain('未找到有效完整圈');
    expect(el.textContent).not.toContain('模拟圈速');
    expect(el.querySelector('svg[aria-label="重新设置起终点线"]')).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    context.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('reads stored geometry, protects an existing name and deletes only the chosen track', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const el = document.createElement('div');
  const root = createRoot(el);
  const click = async (name: string) => {
    const button = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === name,
    )!;
    await act(async () => button.click());
  };
  try {
    const { track } = run();
    saveTrack(track);
    saveTrack({ ...track, name: '另一条赛道' });
    expect(() => saveTrack(track)).toThrow(/同名/);
    expect(readTracks()[0]).toEqual(track);
    await act(async () => root.render(<App />));
    const sampleBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('体验示例场次'),
    )!;
    await act(async () => sampleBtn.click());
    await click('弯道分析');
    const end = el.querySelector<HTMLSelectElement>('[aria-label="结束弯"]')!;
    await act(async () => {
      end.value = '2';
      end.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(el.textContent).toContain('T1 – T3 连续弯');
    await click('多圈一致性');
    expect(el.textContent).toContain('多圈一致性热力表');
    await click('赛道模板');
    await click('删除');
    expect(readTracks()).toHaveLength(2);
    await click('确认删除');
    expect(readTracks().map((t) => t.name)).toEqual(['另一条赛道']);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(trackKey);
    context.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('refuses to overwrite corrupted browser storage', () => {
  try {
    localStorage.setItem(trackKey, 'broken');
    expect(() => saveTrack(run().track)).toThrow();
    expect(localStorage.getItem(trackKey)).toBe('broken');
  } finally {
    localStorage.removeItem(trackKey);
  }
});
