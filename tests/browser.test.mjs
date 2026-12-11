import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {openProof, startChromium} from './chromium.mjs';

test('Chromium 审改、键盘切组、实测、下载与复开', async () => {
  const runtime = await startChromium();
  try {
    const {page} = await openProof(runtime.browser, runtime.url, {acceptDownloads: true});
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    await page.getByRole('textbox', {name: 'S01 拟改值'}).fill('32.18');
    await page.getByRole('textbox', {name: 'S01 拟改值'}).press('Tab');
    await page.getByLabel('S01 拟改单元', {exact: true}).press('Alt+ArrowDown');
    await page.getByRole('heading', {name: '流速校样'}).waitFor();
    const browser = await page.context().newCDPSession(page);
    const nodes = (await browser.send('Accessibility.getFullAXTree')).nodes;
    assert.ok(nodes.some(node => node.name?.value === 'T01 拟改值' && !node.ignored));
    await page.getByRole('button', {name: '打开浏览器实验台'}).click();
    await page.getByRole('button', {name: '录下一组'}).click();
    const samples = page.locator('[data-lab-report="runs"] tbody tr');
    await samples.first().waitFor();
    assert.match(await samples.first().innerText(), /沉积/);
    assert.match(await samples.first().innerText(), /\d\.\d ms/);
    assert.match(await page.locator('[data-lab-report="layout"]').innerText(), /DOM 控件/);
    await page.getByRole('button', {name: '核定切组预算'}).click();
    await page.getByRole('button', {name: '盐度', exact: true}).click();

    // 并看原文：原稿只读、可选取复制，键入原稿不会污染工作栏
    await page.getByRole('button', {name: '并看原文'}).click();
    const originalValue = page.locator('[data-reference-field="value"]').first();
    await originalValue.waitFor();
    assert.equal(await originalValue.textContent(), '29.00');
    assert.equal(await page.getByRole('textbox', {name: 'S01 原值'}).count(), 0);
    const card = page.locator('[data-proof-card="S01"]');
    assert.equal(await card.locator('input, textarea, select').count(),
      (await card.locator('[data-editor-field]').count()));
    const referenceText = await card.locator('[data-reference-field="unit"]').evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const pick = window.getSelection();
      pick.removeAllRanges();
      pick.addRange(range);
      return {
        selected: pick.toString(),
        userSelect: getComputedStyle(node).userSelect
      };
    });
    assert.equal(referenceText.selected, 'PSU');
    assert.notEqual(referenceText.userSelect, 'none');
    await page.getByRole('button', {name: '退出原文对照'}).click();

    // 主审字段只显示 value/note，unit 改动仍要在交接复核里交代
    await page.getByLabel('校核字段').selectOption('all');
    const s02UnitInput = page.getByLabel('S02 拟改单元', {exact: true});
    await s02UnitInput.fill('mS/cm');
    // S03 改了又恢复原样，交接改动里应当完全消失
    const s03Value = page.getByRole('textbox', {name: 'S03 拟改值'});
    await s03Value.fill('99.99');
    await s03Value.fill('31.94');
    await s03Value.press('Tab');
    await page.getByLabel('校核字段').selectOption('primary');
    await s02UnitInput.waitFor({state: 'hidden'});

    await page.getByRole('button', {name: '交接预览'}).click();
    const review = page.locator('.handoff-review');
    await review.getByText('逐字段原稿与拟改对照').waitFor();
    assert.match(await review.innerText(), /暂未显示的字段/);
    assert.match(await review.innerText(), /拟改单元[\s\S]*PSU[\s\S]*mS\/cm/);
    assert.match(await review.innerText(), /S02 改动明细/);
    assert.match(await review.innerText(), /恢复原样的改动已自动剔除/);
    assert.equal(await review.locator('caption', {hasText: 'S03 改动明细'}).count(), 0);

    const downloading = page.waitForEvent('download');
    await page.getByRole('button', {name: '下载交接'}).click();
    const downloaded = await downloading;
    const bytes = await readFile(await downloaded.path());
    const pack = JSON.parse(bytes.toString('utf8'));
    assert.equal(pack.records.length, 36);
    assert.equal(pack.records[0].fields.find(field => field.name === 'value').proposed, '32.18');
    const s01 = pack.records.find(record => record.id === 'S01');
    const s01Value = s01.fields.find(field => field.name === 'value');
    assert.equal(s01Value.original, '29.00');
    assert.equal(s01Value.changed, true);
    const s02 = pack.records.find(record => record.id === 'S02');
    const s02Unit = s02.fields.find(field => field.name === 'unit');
    assert.equal(s02Unit.original, 'PSU');
    assert.equal(s02Unit.proposed, 'mS/cm');
    assert.equal(s02Unit.changed, true);
    const s03 = pack.records.find(record => record.id === 'S03');
    assert.equal(s03.fields.some(field => field.changed), false);
    await page.getByRole('button', {name: '关闭预览'}).click();

    const receiver = await openProof(runtime.browser, runtime.url);
    await receiver.page.getByLabel('交接文件').setInputFiles({
      name: downloaded.suggestedFilename(), mimeType: 'application/json', buffer: bytes
    });
    await receiver.page.getByText('已打开 盐度 交接校样', {exact: true}).waitFor();
    assert.equal(await receiver.page.getByRole('textbox', {name: 'S01 拟改值'}).inputValue(), '32.18');
    assert.deepEqual(pageErrors, []);
    console.log('Chromium', runtime.browser.version(), 'AX 节点', nodes.length,
      '切组', (await samples.first().innerText()).replace(/\s+/g, ' '));
  } finally {
    await runtime.close();
  }
});
