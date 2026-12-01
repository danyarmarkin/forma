import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from './test-support/server.mjs';

test(
  'Галерея открывает и создаёт проекты, ищет по пути и сохраняет обложки после перезапуска',
  { timeout: 60000 },
  async (t) => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-gallery-'));
    let server = await startServer(temp);
    let browser;
    t.after(async () => {
      await browser?.close();
      await server?.stop();
      await fs.rm(temp, { recursive: true, force: true });
    });
    const dirA = path.join(temp, 'Альбом');
    const dirB = path.join(temp, 'Расчёты');
    await fs.mkdir(dirA);
    await fs.writeFile(path.join(dirA, 'main.typ'), '= Исследование');
    await fetch(server.base + '/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dirA }),
    });
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const tab = await browser.newPage({ viewport: { width: 1250, height: 800 } });
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));

    await tab.goto(server.base);
    await tab.locator('.sheet').first().waitFor();
    await tab.locator('.workspace-nav [data-screen="projects"]').click();
    const album = tab.getByRole('button', { name: 'Открыть проект Альбом' });
    await album.waitFor();
    await album.locator('img').evaluate((img) => img.decode());
    assert.equal(await tab.locator('.project-card').count(), 2);
    await tab.getByRole('button', { name: 'Новый проект', exact: true }).click();
    await tab.locator('#dialog-input').fill(dirB);
    await tab.getByRole('button', { name: 'Создать проект', exact: true }).click();
    await tab.waitForFunction(
      () =>
        document.querySelector('#project-name').textContent === 'Расчёты' &&
        !document.querySelector('.panes').hidden,
    );
    await tab.locator('.workspace-nav [data-screen="projects"]').click();
    await tab.getByRole('button', { name: 'Открыть проект Расчёты' }).waitFor();
    const search = tab.getByRole('searchbox', { name: 'Поиск проектов' });
    await search.fill('альбом');
    assert.equal(await tab.locator('.project-card').count(), 1);
    await album.click();
    await tab.waitForFunction(
      () =>
        document.querySelector('#project-name').textContent === 'Альбом' &&
        !document.querySelector('.panes').hidden,
    );
    await tab.locator('.sheet').first().waitFor();

    await server.stop();
    server = await startServer(temp);
    await tab.goto(server.base + '/#projects');
    await album.waitFor();
    await album.locator('img').evaluate((img) => img.decode());
    await tab.getByRole('button', { name: 'Открыть проект Расчёты' }).waitFor();
    await tab.setViewportSize({ width: 390, height: 844 });
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await album.click();
    await tab.locator('.cm-content').waitFor();
    assert.deepEqual(errors, []);
  },
);
