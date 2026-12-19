import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const dir = 'node_modules/.cache/duel';
mkdirSync(dir, { recursive: true });
for (const [name, filter, fps, duration] of [
  ['session', 'testsrc2', 30, 310],
  ['lap', 'testsrc', 60, 52],
]) {
  const file = dir + '/' + name + '.mp4';
  if (!existsSync(file))
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      filter + '=size=256x144:rate=' + fps + ':duration=' + duration,
      '-c:v',
      'libx264',
      '-g',
      String(fps / 2),
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '30',
      '-preset',
      'ultrafast',
      '-n',
      file,
    ]);
}
const bundle = buildSync({
  entryPoints: ['tests/helpers.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
});
const { run } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const g = run();
const start = g.laps[2].startTime;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 970 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(7000);
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const label = (name) => page.getByLabel(name, { exact: true });
const expectText = (text) => page.getByText(text).first().waitFor();
const snap = (name) => page.screenshot({ path: dir + '/' + name + '.png', fullPage: true });
const videos = () =>
  page.locator('.duel-lane video').evaluateAll((vs) => vs.map((v) => v.currentTime));
const waitReady = async () =>
  page.waitForFunction(() => {
    const vs = Array.from(document.querySelectorAll('.duel-lane video'));
    return vs.length === 2 && vs.every((v) => v.readyState >= 2 && !v.seeking);
  });
const check = async (s, split = false) => {
  await waitReady();
  const actual = await videos();
  const p = g.alignedPoints.find((p) => p.s >= s);
  const expected = [start + p.refTime, (split ? 0 : g.laps[3].startTime) + p.targetTime];
  console.log({ s, actual, expected });
  assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) < 0.004));
};
const upload = async (labelText, file = 'session', second = false) => {
  await label(labelText).setInputFiles(dir + '/' + file + '.mp4');
  await page.waitForFunction(() => {
    const v = document.querySelector('video[aria-label="校准画面"]');
    return v && v.readyState >= 2 && !v.seeking;
  });
  if (file === 'session') {
    await label('校准画面').evaluate((v, t) => {
      v.currentTime = t;
    }, start);
    await page.waitForFunction(() => !document.querySelector('video').seeking);
  }
  await click('锁定当前帧');
  if (second) {
    await label('过线类型').selectOption('1');
    await label('校准画面').evaluate((v, t) => {
      v.currentTime = t;
    }, g.laps[2].endTime);
    await page.waitForFunction(() => !document.querySelector('video').seeking);
    await click('添加第二点');
    await expectText('点 2 ·');
  }
  await click('应用校准');
};
const play = async () => {
  await click('同步播放');
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.duel-lane video')).every((v) => !v.paused),
  );
  const times = await videos();
  await page.waitForFunction(
    (t) => document.querySelector('.duel-lane video').currentTime > t + 0.5,
    times[0],
  );
  await click('暂停');
  await waitReady();
  const paused = await videos();
  assert.ok(paused.every((v, i) => v > times[i] + 0.2));
  const point = g.alignedPoints.find((p) => p.refTime >= paused[0] - start);
  assert.ok(
    Math.abs(point.targetTime - (paused[1] - (times[1] > 100 ? g.laps[3].startTime : 0))) < 0.06,
  );
};
try {
  await page.goto((process.env.APP_URL || 'http://127.0.0.1:5173/') + '#duel');
  await expectText('双圈视频 · 按距离同步');
  await snap('preview');
  await click('同步播放');
  await page.waitForFunction(() => Number(document.querySelector('.duel-plot input').value) > 3);
  await click('暂停');
  await upload('导入整场录像', 'session', true);
  await check(0);
  await click('T1');
  await check(144);
  await click('定位弯心');
  await check(g.corners[0].apexS);
  await click('定位出口');
  await check(g.corners[0].exitS);
  await click('定位入口');
  await check(144);
  await click('下一帧');
  await waitReady();
  assert.ok(Math.abs((await videos())[0] - start - g.alignedPoints[288].refTime - 1 / 30) < 0.003);
  await click('上一帧');
  await check(144);
  await label('播放速度').selectOption('0.5');
  await play();
  await snap('running');
  await label('播放速度').selectOption('2');
  await click('循环');
  await click('251.5 m');
  await click('上一帧');
  await click('同步播放');
  await page.waitForFunction(() => Number(document.querySelector('.duel-plot input').value) < 200);
  await click('暂停');
  await click('循环');
  await click('251.5 m');
  await check(251.5);
  await click('专业分析');
  await label('结束弯').selectOption('2');
  await click('对比视频');
  await check(144);
  await expectText('T1 – T3 · 拖动');
  await label('录像来源').selectOption('1');
  await upload('导入目标录像', 'lap');
  await check(144, true);
  await play();
  await click('全圈');
  await label('赛道距离').evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '300');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await check(300, true);
  // Independently measure both media clocks under continuous playback.
  await click('同步播放');
  const samples = await page.evaluate(async () => {
    const [a, b] = document.querySelectorAll('.duel-lane video');
    const times = [];
    const end = performance.now() + 4200;
    while (performance.now() < end) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      times.push([a.currentTime, b.currentTime]);
    }
    return times;
  });
  await click('暂停');
  assert.ok(samples.at(-1)[0] - samples[0][0] > 3);
  const offsets = samples
    .map(([left, right]) => {
      const x = left - start;
      const k = g.alignedPoints.findIndex((p) => p.refTime >= x);
      const prev = g.alignedPoints[k - 1],
        next = g.alignedPoints[k];
      const u = (x - prev.refTime) / (next.refTime - prev.refTime);
      return Math.abs(prev.targetTime + (next.targetTime - prev.targetTime) * u - right);
    })
    .sort((a, b) => a - b);
  const p95 = offsets[Math.floor(offsets.length * 0.95)];
  console.log(
    'media clock samples',
    offsets.length,
    'P95 ms',
    p95 * 1000,
    'max ms',
    offsets.at(-1) * 1000,
  );
  assert.ok(p95 < 0.085);
  await checkAfterSeek();
  async function checkAfterSeek() {
    await label('赛道距离').evaluate((el) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '300');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await check(300, true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await snap('mobile');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await label('视频目标圈').selectOption('5');
  await expectText('录像仅部分覆盖');
  await click('T1');
  await expectText('录像未共同覆盖');
  await click('全圈');
  await label('视频目标圈').selectOption('3');
  await expectText('请选择两个不同');
  await label('视频目标圈').selectOption('4');
  await check(0, true);
  await click('清除录像');
  await expectText('导入整场录像');
  assert.deepEqual(errors, []);
  console.log('Distance video Chrome PASS');
} catch (e) {
  await snap('failure');
  console.log(
    errors,
    await page
      .locator('body')
      .innerText()
      .then((t) => t.slice(-550)),
  );
  throw e;
} finally {
  await browser.close();
}
