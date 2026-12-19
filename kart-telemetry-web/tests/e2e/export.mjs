import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const dir = 'node_modules/.cache/duel-export';
mkdirSync(dir, { recursive: true });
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
const marker = g.alignedPoints.find((p) => p.s === 185);
const first = g.alignedPoints.find((p) => p.s === 144);
const end = g.alignedPoints.find((p) => p.s === 251.5);
const ffmpeg = (args) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: 16e6 });
const file = (side) => dir + '/' + side + '.mp4';
// Two independently timed visual flashes at one station. Each camera has
// a different test tone, gated on at the same station as its flash.
for (const [side, hz, fps] of [
  ['ref', 440, 30],
  ['target', 880, 60],
]) {
  const t = marker[side + 'Time'].toFixed(6);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=' +
      (side === 'ref' ? 'navy' : 'maroon') +
      ':size=320x180:rate=' +
      fps +
      ':duration=52',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=' + hz + ':sample_rate=48000:duration=52',
    '-vf',
    "drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t," +
      t +
      ',' +
      (+t + 0.35) +
      ")'",
    '-af',
    "volume=0:enable='lt(t," + t + ")'",
    '-ac',
    side === 'ref' ? '2' : '1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-g',
    String(fps),
    '-c:a',
    'aac',
    '-pix_fmt',
    'yuv420p',
    '-y',
    file(side),
  ]);
}
ffmpeg(['-i', file('ref'), '-an', '-c:v', 'copy', '-y', file('silent')]);
const fullFile = file('session');
const late = g.alignedPoints.find((p) => p.s === 750);
const lapOffset = g.laps[3].startTime - g.laps[2].startTime;
const leftMark = marker.refTime,
  rightMark = lapOffset + marker.targetTime;
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=320x180:rate=30:duration=101',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:sample_rate=48000:duration=101',
  '-vf',
  "drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='" +
    [leftMark, rightMark, late.refTime, lapOffset + late.targetTime]
      .map((t) => 'between(t,' + t + ',' + (t + 0.35) + ')')
      .join('+') +
    "'",
  '-af',
  "volume=0:enable='lt(t," + leftMark + ')+gte(t,' + late.refTime + ")'",
  '-ac',
  '2',
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-g',
  '30',
  '-c:a',
  'aac',
  '-pix_fmt',
  'yuv420p',
  '-y',
  fullFile,
]);
function verify(path, side, fps, width, duration, single = false, whole = false) {
  const streams = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', path]),
  ).streams;
  const v = streams.find((t) => t.codec_type === 'video'),
    a = streams.find((t) => t.codec_type === 'audio');
  console.log(
    path,
    v.codec_name,
    v.width,
    v.height,
    v.avg_frame_rate,
    v.nb_read_frames,
    v.duration,
    a?.codec_name,
    a?.duration,
  );
  assert.equal(v.codec_name, 'h264');
  assert.equal(v.width, width);
  assert.equal(v.height, (width * 9) / 16);
  assert.equal(v.avg_frame_rate, fps + '/1');
  assert.equal(Number(v.nb_read_frames), Math.ceil(duration * fps - 1e-7));
  assert.ok(Math.abs(+v.duration - duration) < 1 / fps + 0.0001);
  const pts = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=pts_time',
      '-of',
      'json',
      path,
    ]),
  )
    .packets.map((p) => +p.pts_time)
    .sort((a, b) => a - b);
  assert.equal(pts.length, Number(v.nb_read_frames));
  assert.ok(
    pts.every((time, i) => Math.abs(time - i / fps) < 0.0001),
    'Non-uniform presentation timestamps',
  );
  if (side === 'mute') {
    assert.ok(!a);
    return;
  }
  assert.equal(a.codec_name, 'aac');
  assert.equal(a.channels, side === 'ref' ? 2 : 1);
  assert.ok(Math.abs(+a.duration - +v.duration) < 0.075);
  const pcm = ffmpeg(['-i', path, '-vn', '-ar', '48000', '-ac', '1', '-f', 'f32le', '-']);
  const floats = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
  const onset = floats.findIndex((v) => Math.abs(v) > 0.01) / 48000;
  const expected = marker[side + 'Time'] - (whole ? 0 : single ? 8 : first[side + 'Time']);
  const tone = floats.slice(
    Math.round((expected + 0.2) * 48000),
    Math.round((expected + 0.7) * 48000),
  );
  let crosses = 0;
  for (let i = 1; i < tone.length; i++) if (tone[i - 1] < 0 && tone[i] >= 0) crosses++;
  console.log({ expected, onset, hz: crosses * 2 });
  assert.ok(Math.abs(crosses * 2 - (side === 'ref' ? 440 : 880)) < 6);
  assert.ok(Math.abs(onset - expected) < 0.07);
  if (!single) {
    const pixels = ffmpeg([
      '-i',
      path,
      '-an',
      '-vf',
      'crop=iw:ih/4:0:ih/3,scale=2:1:flags=area,format=gray',
      '-f',
      'rawvideo',
      '-',
    ]);
    const flashes = [0, 1].map((lane) => pixels.findIndex((v, i) => i % 2 === lane && v > 185));
    assert.ok(flashes.every((i) => i >= 0));
    const times = flashes.map((i) => Math.floor(i / 2) / fps);
    console.log('flashes', times);
    if (whole) {
      const stop = floats.findLastIndex((v) => Math.abs(v) > 0.01) / 48000;
      const last = [0, 1].map(
        (lane) =>
          Math.floor(
            pixels.findIndex(
              (v, i) => i % 2 === lane && i > fps * 2 * (late.refTime - 1) && v > 185,
            ) / 2,
          ) / fps,
      );
      console.log('750m', { expected: late.refTime, stop, last });
      assert.ok(last.every((t) => Math.abs(t - late.refTime) < 0.07 && Math.abs(t - stop) < 0.07));
    }
    assert.ok(times.every((t) => Math.abs(t - expected) < 0.07 && Math.abs(t - onset) < 0.07));
  }
}
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
const errors = [];
let downloads = 0;
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.log(e.message);
});
page.on('console', (m) => {
  if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('404'))
    console.log(m.text().slice(0, 300));
});
page.on('download', () => downloads++);
page.setDefaultTimeout(10000);
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const label = (name) => page.getByLabel(name, { exact: true });
const upload = async (side, name) => {
  await label(name).setInputFiles(file(side));
  await page.waitForFunction(
    () => document.querySelector('video[aria-label="校准画面"]')?.readyState >= 2,
  );
  await click('片头');
  await click('锁定当前帧');
  await click('应用校准');
};
const render = async (side, preset = 0, single = false, whole = false) => {
  await label('导出音轨').selectOption(side);
  await label('输出规格').selectOption(String(preset));
  const path = dir + '/' + (whole ? 'whole' : single ? 'single' : 'dual') + '-' + side + '.mp4';
  const result = Promise.race([
    page.waitForEvent('download', { timeout: 240000 }),
    page
      .getByRole('alert')
      .waitFor({ timeout: 240000 })
      .then(async () => {
        throw new Error(await page.getByRole('alert').innerText());
      }),
  ]);
  await click(single ? '导出片段 MP4' : '导出双圈 MP4');
  const dl = await result;
  await dl.saveAs(path);
  const time = side === 'target' ? 'targetTime' : 'refTime';
  verify(
    path,
    side,
    preset === 0 ? 60 : 30,
    preset === 2 ? 1280 : 1920,
    whole ? lapOffset : single ? 2.5 : end[time] - first[time],
    single,
    whole,
  );
};
try {
  await page.goto((process.env.APP_URL || 'http://127.0.0.1:5173/') + '#duel');
  await label('录像来源').selectOption('1');
  await upload('ref', '导入基准录像');
  await upload('target', '导入目标录像');
  await click('T1');
  await render('ref');
  await render('target');
  await click('导出双圈 MP4');
  await click('取消导出');
  await page.getByText('已取消，未生成文件。').waitFor();
  assert.equal(downloads, 2);
  await upload('silent', '更换基准录像');
  await click('导出双圈 MP4');
  await page.getByText(/所选录像没有音轨/).waitFor();
  await render('mute', 2);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page.setViewportSize({ width: 1400, height: 960 });
  await click('清除录像');
  await click('全圈');
  await upload('session', '导入整场录像');
  await render('ref', 0, false, true);
  await click('Osmo Nano 视频对齐与剪辑');
  await page.locator('input[accept="video/*"]').setInputFiles(file('ref'));
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  await page.getByRole('spinbutton').nth(0).fill('8');
  await page.getByRole('spinbutton').nth(1).fill('10.5');
  await render('ref', 0, true);
  assert.deepEqual(errors, []);
  assert.equal(downloads, 5);
  console.log('Chrome MP4 PASS');
} catch (e) {
  console.log((await page.locator('body').innerText()).slice(-560));
  await page.screenshot({ path: dir + '/failure.png', fullPage: true });
  throw e;
} finally {
  await browser.close();
}
