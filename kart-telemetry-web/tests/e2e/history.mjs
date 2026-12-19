import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const dir = 'node_modules/.cache/history';
mkdirSync(dir, { recursive: true });
const bundle = buildSync({
  entryPoints: ['tests/helpers.ts'],
  platform: 'node',
  bundle: true,
  format: 'esm',
  write: false,
});
const { run, csv } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const g = run();
const day = (k, name) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(
    'time,lat,lon,speed\n' +
      g.allSamples.map((p) => [p.time / k, p.lat, p.lon, p.velocityKmh * k].join(',')).join('\n'),
  ),
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(6000);
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
const base = process.env.APP_URL || 'http://localhost:5173/';
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const visible = (text) => page.getByText(text).first().waitFor();
const field = (name) => page.getByLabel(name, { exact: true });
const shot = (name) => page.screenshot({ path: dir + '/' + name + '.png', fullPage: true });
const upload = async (file, message = '已保存到本地历史') => {
  await page.locator('input[type=file][accept*=".vbo"]').last().setInputFiles(file);
  await visible(message);
};
const restore = async (data, msg) => {
  await field('选择历史备份').setInputFiles({
    name: 'test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await visible(msg);
};
try {
  await page.goto(base + '#history');
  await visible('从第一场训练开始');
  await shot('empty');
  await click('预览三场示例');
  await visible('只读示例');
  await visible('圈速趋势');
  assert.equal(await page.getByRole('button', { name: '删除本场' }).count(), 0);
  await click('退出示例');
  await visible('0 场训练');
  const straight = csv(201, (i) => [i / 10, i, 0, 36]);
  await upload(
    { name: 'straight.csv', mimeType: 'text/csv', buffer: Buffer.from(straight.fileText) },
    '未找到有效完整圈',
  );
  await click('训练历史');
  await visible('0 场训练');
  await upload(day(1, '2026-09-12.csv'));
  await click('训练历史');
  await visible('1 条赛道 · 1 场训练');
  await field('训练日期').fill('2026-09-10');
  await field('训练备注').fill('车 7 · 干地');
  await field('赛道名称（该布局所有场次）').fill('训练赛道');
  await click('保存资料');
  await visible('资料已更新');
  await upload(day(1, 'renamed.csv'), '已读取历史记录');
  await visible('2026-09-10 · 训练赛道');
  await click('训练历史');
  await visible('1 条赛道 · 1 场训练');
  await upload(day(1.01, '2026-09-16.csv'));
  await click('训练历史');
  await visible('1 条赛道 · 2 场训练');
  await upload(day(1.025, '2026-09-20.csv'));
  await click('AI 赛车教练');
  await visible('教练记忆');
  await visible('此前 2 场');
  await click('改善出弯');
  await visible('本场基线出弯区间用时第 75 百分位');
  await click('稳定圈速');
  await visible('本场基线整弯用时四分位距');
  await click('训练历史');
  await page.reload();
  await visible('1 条赛道 · 3 场训练');
  await visible('2026-09-20 · 最快');
  await shot('desktop');
  await field('趋势区间').selectOption('T1');
  await visible('T1 · 过弯用时');
  await field('基准场 A').selectOption({ index: 0 });
  await visible('A 备注 · 车 7');
  await page.setViewportSize({ width: 390, height: 850 });
  await page.locator('.trend').scrollIntoViewIfNeeded();
  assert.ok(
    await page
      .locator('.trend-grid span')
      .first()
      .evaluate((el) => el.clientHeight < 18 && el.clientWidth > 20),
  );
  await page.screenshot({ path: dir + '/mobile.png' });
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page.setViewportSize({ width: 1440, height: 960 });
  await click('叠加两场最快圈');
  await visible('外部PB');
  await click('训练历史');
  await field('分析场 B').selectOption({ index: 0 });
  await click('打开本场 B');
  await click('AI 赛车教练');
  assert.equal(await page.getByText('教练记忆').count(), 0);
  await click('训练历史');
  await upload('tests/fixtures/road-america.vbo');
  await click('训练历史');
  await visible('2 条赛道 · 4 场训练');
  assert.equal(await field('分析场 B').locator('option').count(), 1);
  const got = page.waitForEvent('download');
  await click('导出备份');
  const file = await got;
  const data = JSON.parse(readFileSync(await file.path(), 'utf8'));
  assert.equal(data.logs.length, 4);
  assert.equal(data.courses.length, 2);
  await click('删除本场');
  await click('确认删除本场');
  await visible('1 条赛道 · 3 场训练');
  const broken = structuredClone(data);
  broken.logs.sort(
    (a, b) => Number(!a.fileName.includes('road')) - Number(!b.fileName.includes('road')),
  );
  broken.logs.at(-1).fileText = 'damaged';
  await restore(broken, '操作未完成');
  await page.reload();
  await visible('1 条赛道 · 3 场训练');
  await restore(data, '新增 1 场');
  await visible('2 条赛道 · 4 场训练');
  await restore(data, '新增 0 场');
  assert.deepEqual(errors, []);
  console.log('Chrome history PASS');
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(0, 780));
  await shot('failure');
  throw e;
} finally {
  await browser.close();
}
