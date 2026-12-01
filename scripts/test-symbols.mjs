import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from './test-support/server.mjs';

const data = JSON.parse(await fs.readFile(new URL('../src/data/symbols.json', import.meta.url), 'utf8'));
const typst = fileURLToPath(
  new URL('../tools/bin/typst' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url),
);

test('Все символы и emoji совпадают с установленным компилятором', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-symbol-values-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  assert.equal(data.sym.length, 1206);
  assert.equal(data.emoji.length, 1386);
  assert.match(
    execFileSync(typst, ['--version'], { encoding: 'utf8' }),
    new RegExp('^typst ' + data.version.replaceAll('.', '\\.') + ' '),
  );
  for (const mod of ['sym', 'emoji']) {
    assert.equal(new Set(data[mod].map((x) => x.name)).size, data[mod].length);
    const input = path.join(temp, mod + '.typ');
    const expressions = data[mod].map((row) => 'str(' + mod + '.' + row.name + ')');
    await fs.writeFile(input, '#metadata((\n' + expressions.join(',\n') + ',\n)) <catalog>');
    const result = execFileSync(
      typst,
      ['query', '--diagnostic-format', 'short', input, '<catalog>', '--field', 'value'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    assert.deepEqual(
      JSON.parse(result)[0],
      data[mod].map((row) => row.glyph),
    );
  }
});

test(
  'Справочник в браузере фильтрует каталог, показывает варианты и вставляет в текст',
  { timeout: 45000 },
  async (t) => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-symbol-ui-'));
    let server, browser;
    t.after(async () => {
      await browser?.close();
      await server?.stop();
      await fs.rm(temp, { recursive: true, force: true });
    });
    const dir = path.join(temp, 'документ');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'main.typ'), 'Тест ');
    server = await startServer(temp);
    const opened = await fetch(server.base + '/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dir }),
    });
    assert.equal(opened.status, 200);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const tab = await browser.newPage({ viewport: { width: 1400, height: 880 } });
    const errors = [],
      remote = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === server.base) return route.continue();
      remote.push(route.request().url());
      return route.abort();
    });
    await tab.goto(server.base);
    await tab.locator('.sheet').first().waitFor();
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('End');
    const nav = tab.locator('.workspace-nav [data-screen="symbols"]');
    await nav.click();
    const search = tab.getByRole('searchbox', { name: 'Найти символ' });
    const categories = tab.getByRole('combobox', { name: 'Категория символов' });
    const tile = (name) => tab.locator('.wiki-grid').getByRole('button', { name, exact: true });
    await search.waitFor();
    await tab.getByRole('button', { name: 'Следующие символы' }).click();
    assert.match(await tab.locator('.wiki-counter').innerText(), /^49/);
    await categories.selectOption({ label: 'Стрелки и направления' });
    await search.fill('→');
    await tile('sym.arrow.r').click();
    await tab
      .locator('.wiki-variants')
      .getByRole('button', { name: 'sym.arrow.r.double', exact: true })
      .click();
    assert.equal(await tab.locator('.wiki-name').innerText(), 'sym.arrow.r.double');
    await tab.getByRole('button', { name: 'Вставить', exact: true }).click();
    await tab.waitForFunction(() =>
      document.querySelector('.cm-content').innerText.includes('#sym.arrow.r.double'),
    );
    await nav.click();
    await tab.getByRole('button', { name: /^Emoji/ }).click();
    await categories.selectOption({ label: 'Лица и эмоции' });
    await search.fill('U+1F600');
    await tile('emoji.face.grin').click();
    await tab.getByRole('button', { name: 'Вставить', exact: true }).click();
    await tab.waitForFunction(() =>
      document.querySelector('.cm-content').innerText.includes('#emoji.face.grin'),
    );
    await nav.click();
    await search.fill('несуществующий символ');
    assert.match(await tab.locator('.wiki-counter').innerText(), /Совпадений нет/);
    await tab.getByRole('button', { name: 'Сбросить фильтры' }).click();
    await tab.setViewportSize({ width: 390, height: 844 });
    await search.fill('😀');
    await tile('emoji.face.grin').click();
    assert.ok(await tab.getByRole('button', { name: 'Вставить', exact: true }).isVisible());
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await tab.getByRole('button', { name: 'Закрыть карточку' }).click();
    assert.deepEqual(errors, []);
    assert.deepEqual(remote, []);
  },
);
