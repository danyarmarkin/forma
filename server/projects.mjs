import { createHash, randomUUID } from 'node:crypto';
import { constants as flags } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { changes } from './changes.mjs';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const hidden = new Set(['.git', '.hg', '.svn', '.DS_Store', 'node_modules', '.typst-studio.json']);
const manifestName = '.typst-studio.json';
const maxTextSize = 12 * 1024 * 1024;
export const stateDir = process.env.TYPST_STUDIO_STATE_DIR || path.join(os.homedir(), '.config', 'typst-studio');
const statePath = path.join(stateDir, 'recent.json');
const projects = new Map();
const idsByRoot = new Map();
const pending = new Map();
let recent;
const digest = data => createHash('sha256').update(data).digest('hex');

export async function serialize(key, operation) {
  const prior = pending.get(key) || Promise.resolve();
  const next = prior.catch(() => {}).then(operation);
  pending.set(key, next);
  try {
    return await next;
  } finally {
    if (pending.get(key) === next) pending.delete(key);
  }
}

function absolute(input) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) {
    throw new HttpError(400, 'Укажите путь к папке.');
  }
  if (input === '~') return os.homedir();
  if (input.startsWith('~/')) return path.resolve(os.homedir(), input.slice(2));
  return path.resolve(input);
}

export async function readRecent() {
  if (recent) return recent;
  try {
    const saved = JSON.parse(await fs.readFile(statePath, 'utf8'));
    recent = Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : [];
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    recent = [];
  }
  return recent;
}

async function remember(root) {
  await serialize(statePath, async () => {
    const updated = [root, ...(await readRecent()).filter(item => item !== root)];
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await atomicWrite(statePath, JSON.stringify(updated), 0o600);
    recent = updated;
  });
}

async function atomicWrite(file, data, mode) {
  const tmp = path.join(path.dirname(file), '.typst-studio-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(tmp, data, { mode, flag: 'wx' });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export function projectById(id) {
  const project = projects.get(id);
  if (!project) throw new HttpError(404, 'Сессия проекта завершена. Откройте папку ещё раз.');
  return project;
}

async function register(root) {
  const canonical = await fs.realpath(absolute(root));
  if (!(await fs.stat(canonical)).isDirectory()) throw new HttpError(400, 'Выберите папку проекта.');
  if (idsByRoot.has(canonical)) return projects.get(idsByRoot.get(canonical));
  const project = { root: canonical, id: randomUUID(), entry: null, entries: [] };
  projects.set(project.id, project);
  idsByRoot.set(canonical, project.id);
  return project;
}

export async function initialProject(example) {
  for (const root of await readRecent()) {
    try {
      return await describe(await register(root));
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  return describe(await register(example));
}

export async function openProject(input, create) {
  const target = absolute(input);
  if (create) {
    await fs.mkdir(target, { recursive: true });
    if ((await fs.readdir(target)).some(name => name !== '.DS_Store')) {
      throw new HttpError(409, 'Для нового проекта выберите пустую папку или укажите имя новой.');
    }
    await fs.writeFile(path.join(target, 'main.typ'), '= Новый документ\n\n', { flag: 'wx' });
  }
  const project = await register(target);
  const result = await describe(project);
  await remember(project.root);
  return { ...result, recent: (await readRecent()).slice(0, 12) };
}

function segments(relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || /[\\\u0000-\u001f]/u.test(relative)) {
    throw new HttpError(400, 'Недопустимый путь внутри проекта.');
  }
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || hidden.has(part) || part.startsWith('.typst-studio-'))) {
    throw new HttpError(400, 'Недопустимый путь внутри проекта.');
  }
  return parts;
}

// Check every path component, including the final one and dangling links.
export async function resolveFile(project, relative, { createParents = false, newFile = false } = {}) {
  const parts = segments(relative);
  let current = project.root;
  if (await fs.realpath(current) !== current) throw new HttpError(409, 'Папка проекта была перемещена.');
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const last = index === parts.length - 1;
    let entry;
    try {
      entry = await fs.lstat(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (last && newFile) return current;
      if (last || !createParents) throw error;
      await fs.mkdir(current);
      continue;
    }
    if (entry.isSymbolicLink()) throw new HttpError(403, 'Символьные ссылки недоступны для редактирования.');
    if (!last && !entry.isDirectory()) throw new HttpError(400, 'Часть пути не является папкой.');
  }
  return current;
}

async function scan(dir, prefix, files) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'ru', { numeric: true }));
  for (const entry of entries) {
    if (hidden.has(entry.name) || entry.name.startsWith('.typst-studio-')) continue;
    if (!entry.isFile() && !entry.isDirectory()) continue;
    const relative = prefix + entry.name;
    files.push({ path: relative, type: entry.isDirectory() ? 'directory' : 'file' });
    if (entry.isDirectory()) {
      try {
        await scan(path.join(dir, entry.name), relative + '/', files);
      } catch (error) {
        if (!['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) throw error;
      }
    }
  }
}

async function metadataText(file) {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size > 256 * 1024) return '';
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

async function readManifest(project) {
  try {
    const saved = JSON.parse(await metadataText(path.join(project.root, manifestName)) || '{}');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {};
  }
}

async function chooseEntries(project, files) {
  const typFiles = files.filter(item => item.type === 'file' && item.path.toLowerCase().endsWith('.typ')).map(item => item.path);
  if (!typFiles.length) return [];
  const saved = await readManifest(project);
  if (Array.isArray(saved?.entries)) return [...new Set(saved.entries.filter(file => typFiles.includes(file)))];
  if (typFiles.includes(saved?.entry)) return [saved.entry];
  if (typFiles.includes('main.typ')) return ['main.typ'];
  const toml = await metadataText(path.join(project.root, 'typst.toml'));
  const section = toml.split(/^\s*\[package\]\s*(?:#.*)?$/m)[1]?.split(/^\s*\[/m)[0] || '';
  const declared = section.match(/^\s*entrypoint\s*=\s*["']([^"'\n]+)["']/m)?.[1]?.replace(/^\.\//, '');
  return [typFiles.includes(declared) ? declared : (typFiles.find(name => !name.includes('/')) || typFiles[0])];
}

export async function describe(project) {
  if (await fs.realpath(project.root) !== project.root) throw new HttpError(409, 'Папка проекта была перемещена.');
  const { generation } = changes(project);
  const files = [];
  await scan(project.root, '', files);
  project.entries = await chooseEntries(project, files);
  project.entry = project.entries[0] ?? null;
  return { ...project, generation, name: path.basename(project.root) || project.root, files, recent: (await readRecent()).slice(0, 12) };
}

async function writeEntries(project, entries) {
  const manifest = { ...await readManifest(project), entry: entries[0] ?? null, entries };
  return atomicWrite(path.join(project.root, manifestName), JSON.stringify(manifest, null, 2) + '\n', 0o644);
}

export async function setEntry(project, relative, action) {
  const file = await resolveFile(project, relative);
  if (path.extname(file).toLowerCase() !== '.typ' || !(await fs.stat(file)).isFile()) {
    throw new HttpError(400, 'Главным может быть только файл .typ.');
  }
  const { entries } = await describe(project);
  const others = entries.filter(entry => entry !== relative);
  let updated;
  if (action === 'remove') updated = others;
  else if (action === 'add') updated = entries.includes(relative) ? entries : [...entries, relative];
  else if (action === undefined) updated = [relative, ...others]; // Older clients set the project default.
  else throw new HttpError(400, 'Неизвестное действие со списком главных файлов.');
  await writeEntries(project, updated);
  return describe(project);
}

export function buildTarget(project, requested) {
  const entry = requested ?? project.entry;
  if (!entry) throw new HttpError(422, 'Добавьте файл .typ в главные файлы проекта.');
  if (!project.entries.includes(entry)) throw new HttpError(409, 'Файл больше не входит в список главных. Обновите проект.');
  return { ...project, entry };
}

async function readTextFile(file) {
  const handle = await fs.open(file, flags.O_RDONLY | (flags.O_NOFOLLOW || 0) | (flags.O_NONBLOCK || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new HttpError(400, 'Выберите обычный файл.');
    if (info.size > maxTextSize) throw new HttpError(413, 'Текстовый файл превышает 12 МБ.');
    const data = await handle.readFile();
    if (data.includes(0)) throw new HttpError(415, 'Этот двоичный файл нельзя открыть как текст.');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      throw new HttpError(415, 'Редактор поддерживает текст в кодировке UTF-8.');
    }
    return { text, revision: digest(data), mode: info.mode };
  } finally {
    await handle.close();
  }
}

export async function readText(project, relative) {
  const { text, revision } = await readTextFile(await resolveFile(project, relative));
  return { text, revision };
}

export async function saveText(project, { path: relative, text, revision }) {
  if (typeof text !== 'string') throw new HttpError(400, 'Нужен текст файла.');
  if (Buffer.byteLength(text) > maxTextSize) throw new HttpError(413, 'Текстовый файл превышает 12 МБ.');
  const file = await resolveFile(project, relative);
  const current = await readTextFile(file);
  if (current.text === text) return { revision: current.revision };
  if (revision !== undefined && current.revision !== revision) {
    throw new HttpError(409, 'Файл изменился на диске. Откройте его заново перед сохранением.', 'conflict');
  }
  await fs.access(file, flags.W_OK);
  await atomicWrite(file, text, current.mode);
  return { revision: digest(text) };
}

export async function createFile(project, { path: relative, type }) {
  if (!['file', 'directory'].includes(type)) throw new HttpError(400, 'Укажите тип файла или папки.');
  const file = await resolveFile(project, relative, { createParents: true, newFile: true });
  if (type === 'file') await fs.writeFile(file, '', { flag: 'wx' });
  else await fs.mkdir(file);
  return describe(project);
}

async function moveWithoutReplacement(source, destination, info) {
  let existing;
  try {
    existing = await fs.lstat(destination);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing) {
    // On a case-insensitive volume a spelling change can address the same file.
    if (existing.ino === info.ino && existing.dev === info.dev &&
        path.dirname(source) === path.dirname(destination) &&
        !(await fs.readdir(path.dirname(destination))).includes(path.basename(destination))) {
      return fs.rename(source, destination);
    }
    throw new HttpError(409, 'Файл или папка с таким именем уже существуют.');
  }
  // Windows itself refuses to replace an existing directory. On POSIX an
  // exclusive empty reservation also protects a concurrently created target.
  const directory = info.isDirectory();
  if (directory && process.platform === 'win32') return fs.rename(source, destination);
  if (directory) await fs.mkdir(destination);
  else await fs.writeFile(destination, '', { flag: 'wx' });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (directory) await fs.rmdir(destination);
    else await fs.unlink(destination);
    throw error;
  }
}

export async function renameFile(project, { path: from, to }) {
  const source = await resolveFile(project, from);
  const destination = await resolveFile(project, to, { newFile: true });
  if (source === destination) return describe(project);
  const info = await fs.lstat(source);
  if (!info.isDirectory() && !info.isFile()) throw new HttpError(400, 'Выберите обычный файл или папку.');
  if (info.isDirectory() && destination.startsWith(source + path.sep)) {
    throw new HttpError(400, 'Нельзя переместить папку внутрь неё самой.');
  }
  const { entries } = await describe(project);
  const moved = entry => entry === from || entry.startsWith(from + '/');
  await moveWithoutReplacement(source, destination, info);
  if (entries.some(moved)) {
    const updated = entries.map(entry => moved(entry) ? to + entry.slice(from.length) : entry)
      .filter(entry => entry.toLowerCase().endsWith('.typ'));
    try {
      await writeEntries(project, updated);
    } catch (error) {
      await moveWithoutReplacement(destination, source, info);
      throw error;
    }
  }
  return describe(project);
}

export function uploadName(name) {
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Укажите имя файла.');
  const clean = path.posix.basename(name.replaceAll('\\', '/')).trim();
  segments(clean);
  if (clean.startsWith('.')) throw new HttpError(400, 'Укажите имя файла без начальной точки.');
  return clean;
}

export async function uniqueFile(project, relative, data) {
  const { dir, name, ext } = path.posix.parse(relative);
  for (let i = 0; ; i++) {
    const candidate = path.posix.join(dir, name + (i ? '-' + i : '') + ext);
    const file = await resolveFile(project, candidate, { createParents: true, newFile: true });
    try {
      await fs.writeFile(file, data, { flag: 'wx' });
      return { path: candidate, project: await describe(project) };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}
