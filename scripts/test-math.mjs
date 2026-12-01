import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

test('Ввод формул Typst в CodeMirror', { timeout: 45000 }, async (t) => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'forma-math-'));
  const server = await createServer({ cacheDir, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  });
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const tab = await browser.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.stack || error.message));
  await tab.route('**/math-test', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<button>Символы</button><div id="editor"></div>',
    }),
  );
  await tab.goto(new URL('/math-test', server.resolvedUrls.local[0]).href);
  await tab.evaluate(async () => {
    const { createEditor } = await import('/src/editor.js');
    window.editor = createEditor(document.querySelector('#editor'), {
      onCursor: (location) => {
        window.cursor = location;
      },
    });
  });

  // A single marker specifies the cursor both in fixtures and in expectations.
  async function open(marked, file = 'main.typ') {
    await tab.evaluate(
      ([marked, file]) => {
        const [before, after] = marked.split('|');
        const lines = before.split('\n');
        editor.reset();
        editor.open(file, before + after);
        editor.goTo(lines.length, lines.at(-1).length + 1);
      },
      [marked, file],
    );
  }
  async function expect(marked) {
    const actual = await tab.evaluate(() => {
      const lines = editor.getValue().split('\n');
      const line = lines[cursor.line - 1];
      lines[cursor.line - 1] = line.slice(0, cursor.column - 1) + '|' + line.slice(cursor.column - 1);
      return lines.join('\n');
    });
    assert.equal(actual, marked);
  }
  const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
  await open('Формула |.');
  await tab.keyboard.type('$');
  await expect('Формула $|$.');
  await tab.keyboard.type('x+1$');
  await expect('Формула $x+1$|.');

  await open('    |');
  await tab.keyboard.type('$');
  await tab.keyboard.press('Enter');
  await expect('    $\n    \t|\n    $');
  const beforeCursor = await tab.evaluate(() =>
    editor
      .getValue()
      .split('\n')[1]
      .slice(0, cursor.column - 1),
  );
  assert.deepEqual([...Buffer.from(beforeCursor)], [32, 32, 32, 32, 9]);
  await tab.keyboard.press(undo);
  await expect('    $|$');
  await tab.keyboard.press(undo);
  await expect('    |');

  await open('|');
  await tab.keyboard.type('$$');
  await expect('$$|');
  await open('$|$');
  await tab.keyboard.press('Backspace');
  await expect('|');
  await open('$x|');
  await tab.keyboard.type('$');
  await expect('$x$|');
  await open('\\\\|');
  await tab.keyboard.type('$');
  await expect('\\\\$|$');

  for (const [marked, file] of [
    ['\\|'],
    ['// comment |'],
    ['/* comment | */'],
    ['`raw |`'],
    ['```typ\n|\n```'],
    ['#let s = "cost |"'],
    ['пример |', 'notes.md'],
  ]) {
    await open(marked, file);
    await tab.keyboard.type('$');
    await expect(marked.replace('|', '$|'));
  }
  for (const [marked, result] of [
    ['Текст |.', 'Текст #sym.alpha|.'],
    ['$|$', '$#sym.alpha|$'],
    ['#let a = |', '#let a = sym.alpha|'],
    ['#foo(|)', '#foo(sym.alpha|)'],
    ['#foo[|]', '#foo[#sym.alpha|]'],
    ['#|', '#sym.alpha|'],
    ['до|слова', 'до#(sym.alpha)|слова'],
  ]) {
    await open(marked);
    await tab.getByRole('button', { name: 'Символы' }).click();
    await tab.evaluate(() => editor.insertSymbol('sym.alpha'));
    await expect(result);
  }
  await open('До |abc.');
  for (let i = 0; i < 3; i++) await tab.keyboard.press('Shift+ArrowRight');
  await tab.getByRole('button', { name: 'Символы' }).click();
  await tab.evaluate(() => editor.insertSymbol('#emoji.face'));
  await expect('До #emoji.face|.');
  assert.equal(await tab.locator('.cm-content').evaluate((node) => document.activeElement === node), true);
  // Switch to a plain-text file while the editor still has a scheduled
  // completion query. Its timer must not access the new file's state.
  await open('#im|');
  await tab.evaluate(async () => {
    editor.complete();
    editor.open('notes.md', 'Текст');
    await new Promise(resolve => setTimeout(resolve, 150));
  });
  assert.deepEqual(errors, []);
});
