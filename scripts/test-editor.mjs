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
