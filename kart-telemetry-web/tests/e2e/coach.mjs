import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const dir = 'node_modules/.cache/coach';
mkdirSync(dir, { recursive: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(5500);
const button = (name) => page.getByRole('button', { name, exact: true });
const click = async (name) => button(name).click();
const label = (name) => page.getByLabel(name, { exact: true });
const visible = (text) => page.getByText(text).first().waitFor();
const shot = (name) => page.screenshot({ path: dir + '/' + name + '.png', fullPage: true });
try {
  await page.goto((process.env.APP_URL || 'http://localhost:5173/') + '#coach');
  await visible('下一组 · T1 专项训练');
  await visible('近邻模型支持');
  await shot('default');
  await click('改善出弯');
  await visible('下一组 · T3 专项训练');
  await click('稳定圈速');
  await visible('整弯用时四分位距');
  await click('提升节奏');
  await label('练习圈数').selectOption('12');
  const wait = page.waitForEvent('download');
  await click('下载训练单');
  const dl = await wait;
  await dl.saveAs(dir + '/practice.txt');
  const report = readFileSync(dir + '/practice.txt', 'utf8');
  assert.match(report, /12 个有效圈/);
  assert.match(report, /L5 与 L4/);
  await click('双圈视频复盘');
  await visible('T1 · 含入口前段');
  assert.equal(await label('视频基准圈').inputValue(), '5');
  assert.equal(await label('视频目标圈').inputValue(), '4');
  assert.equal(await label('赛道距离').getAttribute('min'), '114');
  await click('AI 赛车教练');
  assert.equal(await label('练习圈数').inputValue(), '12');
  await click('查看两圈波形');
  await visible('退出 T1 放大模式');
  await click('AI 赛车教练');
  await click('教练圈 L2');
  await visible('4 个基线圈');
  await click('教练圈 L4');
  await click('教练圈 L5');
  await visible('需要至少 3 个基线圈');
  assert.equal(await button('下载训练单').count(), 0);
  await click('恢复全部');
  await label('留出复测圈').selectOption('2');
  await visible('留出复测 · L4、L5');
  await visible('变化小于筛选门槛');
  assert.ok(!(await page.locator('.coach').innerText()).includes('-0.000 s'));
  await page.locator('.coach summary').click();
  await visible('至少需要 5 个基线圈');
  await page.setViewportSize({ width: 390, height: 850 });
  await shot('mobile');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page
    .locator('input[type=file][accept*=".vbo"]')
    .last()
    .setInputFiles('tests/fixtures/road-america.vbo');
  await visible(/本场有效圈 2\/2/);
  await click('AI 赛车教练');
  await visible('需要至少 3 个基线圈');
  assert.equal(await label('留出复测圈').inputValue(), '0');
  assert.deepEqual(errors, []);
  console.log('Chrome coach PASS');
} catch (e) {
  await shot('failure');
  console.log(errors, (await page.locator('body').innerText()).slice(-690));
  throw e;
} finally {
  await browser.close();
}
