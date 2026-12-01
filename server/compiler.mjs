import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { cacheCover } from './gallery.mjs';
import { HttpError, resolveFile, uniqueFile, uploadName } from './projects.mjs';

export const studioRoot = fileURLToPath(new URL('../', import.meta.url));
const buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'typst-studio-'));
const snapshots = new Map();
const history = new Map();
process.on('exit', () => { try { rmSync(buildDir, { recursive: true, force: true }); } catch { /* OS temp cleanup */ } });

async function executable(name) {
  const override = process.env[name.toUpperCase() + '_BIN'];
  if (override) return override;
  const local = path.join(studioRoot, 'tools', 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
  try {
    await fs.access(local);
    return local;
  } catch {
    return name;
  }
}

function run(binary, args, { cwd, input, signal, timeout = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { cwd, signal, timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr: stderr.trim() });
      if (error.code === 'ENOENT') return reject(new HttpError(503, 'Инструмент ' + path.basename(binary) + ' не найден. Запустите установку инструментов проекта.'));
      if (error.killed || error.name === 'AbortError') return reject(new HttpError(408, signal?.aborted ? 'Операция отменена.' : 'Истекло время ожидания инструмента.'));
      reject(new HttpError(422, stderr.trim() || error.message));
    });
    child.stdin.on('error', () => {}); // The process may exit before reading stdin.
    child.stdin.end(input);
  });
}

export async function chooseFolder(create) {
  if (process.platform !== 'darwin') throw new HttpError(400, 'Введите путь к папке проекта.');
  const prompt = create ? 'Выберите пустую папку для нового проекта' : 'Откройте папку проекта';
  try {
    const result = await run('/usr/bin/osascript', ['-e', 'POSIX path of (choose folder with prompt "' + prompt + '")'], { timeout: 300000 });
    return result.stdout.trimEnd();
  } catch (error) {
    if (error.message.includes('(-128)')) throw new HttpError(409, 'Выбор папки отменён.', 'cancelled');
    throw error;
  }
}

async function compile(project, output, signal) {
  if (!project.entry) throw new HttpError(422, 'В проекте ещё нет файла .typ. Создайте или импортируйте документ.');
  const input = await resolveFile(project, project.entry);
  const args = ['compile', '--diagnostic-format', 'short', '--root', project.root];
  // Project-local fonts work in projects shared between computers.
  try {
    const fonts = await resolveFile(project, 'fonts');
    if ((await fs.stat(fonts)).isDirectory()) args.push('--font-path', fonts);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.status !== 403) throw error;
  }
  args.push(input, output);
  return run(await executable('typst'), args, { cwd: project.root, signal });
}

export async function preview(project, signal) {
  const start = performance.now();
  const id = randomUUID();
  const dir = path.join(buildDir, id);
  await fs.mkdir(dir);
  try {
    const { stderr } = await compile(project, path.join(dir, 'page-{p}.svg'), signal);
    const pages = (await fs.readdir(dir)).filter(file => /^page-\d+\.svg$/.test(file))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!pages.length) throw new HttpError(422, 'Сборка не создала ни одной страницы.');
    await cacheCover(project.root, path.join(dir, pages[0]));
    snapshots.set(id, new Set(pages));
    const previous = history.get(project.id) || [];
    previous.push(id);
    history.set(project.id, previous);
    while (previous.length > 6) {
      const oldest = previous.shift();
      snapshots.delete(oldest);
      await fs.rm(path.join(buildDir, oldest), { recursive: true, force: true });
    }
    return { pages: pages.map(file => '/api/pages/' + id + '/' + file), ms: Math.round(performance.now() - start), warnings: stderr };
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export function previewFile(id, page) {
  if (!snapshots.get(id)?.has(page)) throw new HttpError(404, 'Эта версия предпросмотра устарела.');
  return path.join(buildDir, id, page);
}

export async function pdf(project, signal) {
  const file = path.join(buildDir, randomUUID() + '.pdf');
  try {
    await compile(project, file, signal);
    return await fs.readFile(file);
  } finally {
    await fs.rm(file, { force: true });
  }
}

export async function importDocument(project, { name, text }, signal) {
  const file = uploadName(name);
  if (typeof text !== 'string' || Buffer.byteLength(text) > 12 * 1024 * 1024) throw new HttpError(400, 'Для импорта нужен текст размером до 12 МБ.');
  const { name: stem, ext } = path.parse(file);
  const formats = { '.md': 'markdown', '.markdown': 'markdown', '.mdown': 'markdown', '.tex': 'latex', '.latex': 'latex', '.ltx': 'latex' };
  const input = formats[ext.toLowerCase()];
  if (!input) throw new HttpError(415, 'Поддерживаются файлы Markdown (.md) и LaTeX (.tex).');
  const args = ['--sandbox', '--from', input, '--to', 'typst', '--standalone', '--wrap=none'];
  const { stdout, stderr } = await run(await executable('pandoc'), args, { cwd: project.root, input: text, signal });
  return { ...await uniqueFile(project, stem + '.typ', stdout), warnings: stderr };
}
