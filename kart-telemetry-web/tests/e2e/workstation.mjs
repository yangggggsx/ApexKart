import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const path = 'node_modules/.cache/apex-ui/';
mkdirSync(path, { recursive: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
page.setDefaultTimeout(6000);
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const check = async (name, width, height = 850) => {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(160);
  const result = await page.evaluate(() => {
    const items = [
      ...document.querySelectorAll(
        'main,header,nav,header button,section,.instrument-head,.scope-foot,.timing,.estimates,.top-actions,.race-panel,.duel-lane,.map-area,.chart-area',
      ),
    ]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.className, e.scrollWidth - e.clientWidth]);
    return [document.body.scrollWidth, items];
  });
  if (result[0] > width || result[1].length) console.log(name, width, result);
  if (result[0] > width) errors.push('overflow ' + name + ' ' + width);
  if (width === 390 || width === 1280)
    await page.screenshot({ path: path + name + width + '.png' });
};
try {
  await page.goto(process.env.APP_URL || 'http://localhost:5173/');
  await page.locator('.scope').waitFor();
  await click('导入设置');
  await page.getByRole('dialog').waitFor();
  await click('完成');
  await page.locator('.log-health summary').click();
  await page.locator('.quality-content').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.quality-content').waitFor({ state: 'hidden' });
  await click('L2 设为基准');
  await click('L5 设为对比');
  assert.match(await page.locator('.overview').innerText(), /基准圈 \(L2\)/);
  assert.match(await page.locator('.overview').innerText(), /分析圈 \(L5\)/);
  await click('L3 设为基准');
  await click('L4 设为对比');
  await click('T1');
  await page.getByText('退出 T1 放大模式').waitFor();
  await page.locator('.chart-area canvas').hover();
  assert.match(await page.locator('.scope-foot').innerText(), /偏移/);
  await click('全圈');
  await click('查看T3弯道');
  await page.getByText('退出 T3 放大模式').waitFor();
  await click('全圈');
  await click('展开波形');
  await page.waitForTimeout(180);
  assert.ok((await page.locator('.chart-area canvas').boundingBox()).width > 1180);
  await click('恢复布局');
  await page.getByLabel('赛道着色').selectOption('latg');
  await page.getByText('低 G').waitFor();
  await page.getByLabel('赛道着色').selectOption('pedal');
  const pages = [
    '遥测工作台',
    '专业分析',
    'AI 赛车教练',
    '弯段复盘',
    '双圈视频',
    'Osmo Nano 视频对齐与剪辑',
    '训练历史',
  ];
  for (const [idx, name] of pages.entries()) {
    await click(name);
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const width of [1280, 1101, 1024, 768, 390, 360]) await check('tab' + idx + '-', width);
    if (!idx) {
      for (const c of ['.chart-area canvas', '.map-area canvas']) {
        const box = await page.locator(c).boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 360);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log('Chrome responsive workspace PASS');
} finally {
  await browser.close();
}
