import { startServer } from './test-support/server.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const main = '#set text(lang: "ru")\n#include "chapters/один.typ"\n#pagebreak()\nВторая страница\n';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwaPgPAALDAcBv0mA2AAAAAElFTkSuQmCC', 'base64');

async function createFixture() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'forma-test-'));
  const project = path.join(temp, 'Работа с пробелами');
  await fs.mkdir(path.join(project, 'chapters'), { recursive: true });
  await fs.writeFile(path.join(project, 'main.typ'), main);
  await fs.writeFile(path.join(project, 'chapters', 'один.typ'), '= Оптика\n');
  await fs.writeFile(path.join(temp, 'outside.txt'), 'outside');
  return { temp, project };
}


test('Локальные проекты Typst', { timeout: 90000 }, async t => {
  const { temp, project } = await createFixture();
  let server;
  t.after(async () => {
    try {
      await server?.stop();
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });
  server = await startServer(temp);

  async function request(url, options = {}, expected = 200) {
    const response = await fetch(new URL(url, server.base), { ...options, signal: AbortSignal.timeout(30000) });
    if (response.status !== expected) {
      assert.fail(`${options.method || 'GET'} ${url}: HTTP ${response.status}, ожидался ${expected}. ${await response.text()}`);
    }
    return response;
  }

  let id;
  async function post(route, data = {}, status = 200) {
    return (await request('/api/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...data })
    }, status)).json();
  }
  function urlFor(route, file) {
    const params = new URLSearchParams({ id });
    if (file) params.set('path', file);
    return '/api/' + route + '?' + params;
  }
  async function fileRead(file) {
    return (await request(urlFor('file', file))).json();
  }
  async function save(file, text) {
    const { revision } = await fileRead(file);
    return post('save', { path: file, text, revision });
  }

  const opened = await post('open', { path: project });
  id = opened.id;
  assert.ok(id);
  assert.equal(opened.entry, 'main.typ');
  assert.ok(opened.files.some(f => f.path === 'chapters/один.typ'));
  await t.test('Многофайловый документ собирается в две страницы SVG и PDF', async () => {
    const { pages } = await post('preview');
    assert.equal(pages.length, 2);
    for (const page of pages) {
      const response = await request(page);
      assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
      assert.match(await response.text(), /<svg[\s>]/);
    }
    const pdf = await request(urlFor('pdf'));
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition'), /attachment/);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  });

  await t.test('Создание файла и папки, выбор главного файла и конфликт версий', async () => {
    await post('create', { path: 'раздел', type: 'directory' });
    const nested = 'раздел/вложенный.typ';
    const tree = await post('create', { path: nested, type: 'file' });
    assert.ok(tree.files.some(f => f.path === nested));
    const { revision } = await save(nested, '= Утро\n');
    const changed = await post('entry', { path: nested });
    assert.equal(changed.entry, nested);
    assert.equal((await post('open', { path: project })).entry, nested);
    const externalChange = '= Изменение в другом редакторе\n';
    await fs.writeFile(path.join(project, nested), externalChange);
    const err = await post('save', { path: nested, text: '= Устаревший текст', revision }, 409);
    assert.equal(err.code, 'conflict');
    assert.equal((await fileRead(nested)).text, externalChange);
    await post('entry', { path: 'main.typ' });
  });

  await t.test('Перенос папки обновляет путь главного файла и сохраняет существующие файлы', async () => {
    await post('create', { type: 'directory', path: 'черновик' });
    await post('create', { type: 'file', path: 'черновик/report.typ' });
    await save('черновик/report.typ', '= Черновик');
    await post('entry', { path: 'черновик/report.typ' });
    const moved = await post('rename', { path: 'черновик', to: 'рукопись' });
    assert.equal(moved.entry, 'рукопись/report.typ');
    assert.ok(moved.files.some(f => f.path === moved.entry));
    assert.ok(!moved.files.some(f => f.path.startsWith('черновик/')));
    assert.equal((await post('open', { path: project })).entry, moved.entry);
    assert.ok((await post('preview')).pages.length);
    await post('rename', { path: moved.entry, to: 'main.typ' }, 409);
    assert.equal((await fileRead('main.typ')).text, main);
    assert.equal((await fileRead(moved.entry)).text, '= Черновик');
    await post('entry', { path: 'main.typ' });
  });

  await t.test('Правка вложенного файла на диске видна через наблюдатель', async () => {
    const nested = 'chapters/один.typ';
    const url = urlFor('changes');
    const before = await (await request(url)).json();
    assert.equal(before.watching, true);
    assert.equal(before.changed, false);
    const original = (await fileRead(nested)).text;
    await fs.writeFile(path.join(project, nested), original + 'Сохранено вне редактора.\n');
    const deadline = Date.now() + 4000;
    let change;
    do {
      await delay(50);
      change = await (await request(url + '&since=' + before.generation)).json();
    } while (!change.paths.includes(nested) && Date.now() < deadline);
    assert.ok(change.generation > before.generation);
    assert.equal(change.changed, true);
    assert.ok(change.paths.includes(nested), JSON.stringify(change));
    await fs.writeFile(path.join(project, nested), original);
  });

  await t.test('Диагностика во вложенном файле и повторная сборка после исправления', async () => {
    const nested = 'chapters/один.typ';
    const original = (await fileRead(nested)).text;
    await save(nested, '= Глава\n#missing-function()');
    const failed = await post('preview', {}, 422);
    assert.match(failed.error, /один\.typ:2:\d+/);
    await save(nested, original);
    assert.equal((await post('preview')).pages.length, 2);
  });

  await t.test('Импорт Markdown и LaTeX создаёт самостоятельные документы', async () => {
    const examples = [
      ['источник.md', '# Оптика\n\n| X | Y |\n|---|---|\n| 1 | 2 |\n'],
      ['источник.tex', String.raw`\documentclass{article}\begin{document}\section{Оптика} $x=\frac12$\end{document}`]
    ];
    const paths = new Set();
    for (const [name, text] of examples) {
      const imported = await post('import', { name, text });
      assert.match(imported.path, /\.typ$/);
      assert.match((await fileRead(imported.path)).text, /Оптика/);
      paths.add(imported.path);
      await post('entry', { path: imported.path });
      assert.ok((await post('preview')).pages.length > 0);
    }
    assert.equal(paths.size, 2, 'Импорт не должен перезаписать другой документ с тем же именем.');
    await post('entry', { path: 'main.typ' });
  });

  await t.test('Вставка изображения из вложенного файла и повторная загрузка', async () => {
    const payload = { name: 'образец.png', data: png.toString('base64') };
    const first = await post('image', payload);
    assert.equal(first.path, 'assets/образец.png');
    const response = await request(urlFor('asset', first.path));
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    const second = await post('image', payload);
    assert.notEqual(first.path, second.path);
    await save('chapters/один.typ', `#image("/${first.path}", width: 10mm)`);
    const { pages } = await post('preview');
    assert.match(await (await request(pages[0])).text(), /<image[\s>]/);
  });

  await t.test('Файловые операции ограничены папкой проекта', async () => {
    await request(urlFor('file', '../outside.txt'), {}, 400);
    await post('create', { type: 'file', path: '../untouched.typ' }, 400);
    await assert.rejects(fs.stat(path.join(temp, 'untouched.typ')), { code: 'ENOENT' });
    const link = path.join(project, 'link-outside');
    await fs.symlink(temp, link, process.platform === 'win32' ? 'junction' : 'dir');
    await request(urlFor('file', 'link-outside/outside.txt'), {}, 403);
    assert.equal(await fs.readFile(path.join(temp, 'outside.txt'), 'utf8'), 'outside');
  });

  await t.test('Новый проект открывается повторно после перезапуска', async () => {
    const fresh = await post('create-project', { path: path.join(temp, 'новый проект') });
    assert.equal(fresh.entry, 'main.typ');
    await post('create-project', { path: fresh.root }, 409);
    const next = await startServer(temp);
    try {
      const response = await fetch(new URL('/api/project', next.base));
      assert.equal(response.status, 200);
      const restored = await response.json();
      assert.equal(restored.root, fresh.root);
      assert.equal(restored.entry, 'main.typ');
    } finally {
      await next.stop();
    }
  });

  await t.test('Главные файлы независимы в параллельных сборках и переносятся вместе с папкой', async () => {
    const root = path.join(temp, 'Несколько документов');
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    await fs.writeFile(path.join(root, 'docs', 'book.typ'), '= Book\n#pagebreak()\nPart two');
    await fs.writeFile(path.join(root, 'docs', 'letter.typ'), '= Letter');
    await fs.writeFile(path.join(root, 'chapter.typ'), '= A chapter');
    await fs.writeFile(path.join(root, '.typst-studio.json'), JSON.stringify({ entry: 'docs/book.typ' }));
    const legacy = await post('open', { path: root });
    id = legacy.id;
    assert.deepEqual(legacy.entries, ['docs/book.typ']);
    const added = await post('entry', { path: 'docs/letter.typ', action: 'add' });
    assert.deepEqual(added.entries, ['docs/book.typ', 'docs/letter.typ']);
    assert.equal(added.entry, 'docs/book.typ');
    const builds = await Promise.all(added.entries.map(entry => post('preview', { entry })));
    assert.deepEqual(builds.map(result => result.pages.length), [2, 1]);
    const pdfs = await Promise.all(added.entries.map(entry => request(urlFor('pdf') + '&entry=' + encodeURIComponent(entry))));
    for (const [i, response] of pdfs.entries()) {
      assert.match(response.headers.get('content-disposition'), new RegExp(i ? 'letter\\.pdf' : 'book\\.pdf'));
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString('ascii', 0, 5), '%PDF-');
      assert.equal(bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, i ? 1 : 2);
    }
    assert.equal((await post('preview')).pages.length, 2);
    await post('preview', { entry: 'chapter.typ' }, 409);
    const moved = await post('rename', { path: 'docs', to: 'papers' });
    assert.deepEqual(moved.entries, ['papers/book.typ', 'papers/letter.typ']);
    assert.deepEqual((await post('open', { path: root })).entries, moved.entries);
    for (const entry of moved.entries) await post('entry', { path: entry, action: 'remove' });
    const empty = await post('open', { path: root });
    assert.deepEqual(empty.entries, []);
    assert.equal(empty.entry, null);
    await post('preview', {}, 422);
  });
});
