import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from './test-support/server.mjs';

test('Несохранённый текст восстанавливается после удаления файла на диске', { timeout: 30000 }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-editor-'));
  const server = await startServer(temp);
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.stop();
    await fs.rm(temp, { recursive: true, force: true });
  });

  const folder = path.join(temp, 'project');
  await fs.mkdir(folder);
  const original = path.join(folder, 'main.typ');
  await fs.writeFile(original, '= Исходный текст');
  const opened = await fetch(server.base + '/api/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: folder }),
  });
  assert.equal(opened.status, 200);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const tab = await browser.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  await tab.goto(server.base);
  await tab.locator('.sheet').first().waitFor();

  // Remove the file exactly between an edit and the corresponding disk write.
  await tab.route(
    '**/api/save',
    async (route) => {
      await fs.unlink(original);
      await route.continue();
    },
    { times: 1 },
  );
  await tab.locator('.cm-content').fill('= Восстановленный текст');
  await tab.getByRole('button', { name: 'Сохранить копию', exact: true }).click();
  await tab.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await tab.getByRole('tab', { name: /main-copy.typ/ }).waitFor();
  assert.equal(await fs.readFile(path.join(folder, 'main-copy.typ'), 'utf8'), '= Восстановленный текст');
  const downloaded = tab.waitForEvent('download');
  await tab.getByRole('button', { name: 'Экспорт PDF' }).click();
  const download = await downloaded;
  assert.equal(download.suggestedFilename(), 'main-copy.pdf');
  const pdf = await fs.readFile(await download.path());
  assert.equal(pdf.toString('ascii', 0, 5), '%PDF-');
  assert.deepEqual(errors, []);
});

test('Две вкладки независимо собирают выбранные главные файлы в Live и PDF', { timeout: 45000 }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-mains-'));
  const server = await startServer(temp);
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.stop();
    await fs.rm(temp, { recursive: true, force: true });
  });
  const folder = path.join(temp, 'project');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'main.typ'), '= Book\n#include "chapter.typ"\n#pagebreak()\nPage two');
  await fs.writeFile(path.join(folder, 'letter.typ'), '= Letter\n#include "chapter.typ"');
  await fs.writeFile(path.join(folder, 'chapter.typ'), 'Shared chapter');
  const opened = await fetch(server.base + '/api/open', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: folder }),
  });
  assert.equal(opened.status, 200);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext();
  const book = await context.newPage();
  const letter = await context.newPage();
  const errors = [];
  for (const page of [book, letter]) page.on('pageerror', error => errors.push(error.message));
  const rendered = (page, count) => page.waitForFunction(count =>
    document.querySelectorAll('.sheet').length === count && document.querySelector('#build-state').classList.contains('ok'), count);
  const openFile = (page, name) => page.locator('.tree-row').getByText(name, { exact: true }).click();
  await Promise.all([book.goto(server.base), letter.goto(server.base)]);
  await Promise.all([rendered(book, 2), rendered(letter, 2)]);

  await openFile(letter, 'letter.typ');
  await letter.locator('[data-action="source-menu"]').click();
  await letter.getByRole('button', { name: 'Добавить в главные', exact: true }).click();
  await rendered(letter, 1);
  await openFile(letter, 'chapter.typ');
  assert.equal(await letter.locator('.main-file-label').textContent(), 'letter.typ');
  await book.locator('[data-action="refresh"]').click();
  await book.locator('.main-file-label').waitFor({ state: 'visible' });
  assert.equal(await book.locator('.main-file-label').textContent(), 'main.typ');
  assert.equal(await book.locator('.tree-row .entry-dot').count(), 2);

  for (const [page, name, pageCount] of [[letter, 'letter.pdf', 1], [book, 'main.pdf', 2]]) {
    const downloaded = page.waitForEvent('download');
    await page.locator('[data-action="pdf"]').click();
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), name);
    const data = await fs.readFile(await download.path());
    assert.equal(data.toString('ascii', 0, 5), '%PDF-');
    assert.equal(data.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, pageCount);
  }

  await letter.reload();
  await rendered(letter, 1);
  assert.equal(await letter.getByRole('tab', { selected: true }).getAttribute('title'), 'letter.typ');
  await openFile(letter, 'chapter.typ');
  await fs.appendFile(path.join(folder, 'letter.typ'), '\n#pagebreak()\nAdditional page');
  await letter.locator('[data-action="refresh"]').click();
  await rendered(letter, 2);
  assert.equal(await letter.locator('.main-file-label').textContent(), 'letter.typ');

  await openFile(letter, 'letter.typ');
  await letter.locator('[data-action="source-menu"]').click();
  await letter.getByRole('button', { name: 'Убрать из главных', exact: true }).click();
  await letter.waitForFunction(() => document.querySelector('[data-action="pdf"]').title === 'Экспорт PDF · main.typ');
  assert.equal(await letter.locator('.tree-row .entry-dot').count(), 1);
  await letter.locator('#import-input').setInputFiles({
    name: 'review.md', mimeType: 'text/markdown', buffer: Buffer.from('# Review'),
  });
  await letter.getByRole('dialog').getByRole('button', { name: 'Добавить в главные' }).click();
  await rendered(letter, 1);
  await openFile(letter, 'chapter.typ');
  await letter.locator('.tree-row').getByText('review.typ', { exact: true }).click({ button: 'right' });
  await letter.getByRole('button', { name: 'Переименовать', exact: true }).click();
  await letter.locator('#dialog-input').fill('note.typ');
  await letter.getByRole('dialog').getByRole('button', { name: 'Переименовать' }).click();
  await letter.waitForFunction(() => document.querySelector('.main-file-label').textContent === 'note.typ');
  assert.equal(await letter.getByRole('tab', { selected: true }).getAttribute('title'), 'chapter.typ');
  await rendered(letter, 1);
  assert.deepEqual(errors, []);
});
