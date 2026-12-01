import http from 'node:http';
import { listGallery, coverPath } from './gallery.mjs';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  HttpError, buildTarget, createFile, describe, initialProject, openProject, projectById,
  readText, renameFile, resolveFile, saveText, serialize, setEntry, uniqueFile, uploadName,
} from './projects.mjs';
import { chooseFolder, importDocument, pdf, preview, previewFile, studioRoot } from './compiler.mjs';
import { changes } from './changes.mjs';

const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const contentTypes = { ...imageTypes, '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const dist = path.join(studioRoot, 'dist');
const example = path.join(studioRoot, 'examples', 'field-notes');
const unsafeDocument = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const errorNames = {
  ENOENT: [404, 'Файл или папка не найдены.'], ENOTDIR: [400, 'Указанный путь не является папкой.'],
  EEXIST: [409, 'Файл или папка с таким именем уже существуют.'],
  EACCES: [403, 'Для этой папки недостаточно прав доступа.'], EPERM: [403, 'Операция запрещена системой.'],
  ENOSPC: [507, 'На диске недостаточно места.'], EROFS: [403, 'Файловая система доступна только для чтения.'],
  EXDEV: [409, 'Перенос между разными файловыми системами недоступен.'],
  EINVAL: [400, 'Невозможно выполнить операцию с этим путём.'],
};

function checkOrigin(req, isApi) {
  const host = req.headers.host || '';
  if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) throw new HttpError(403, 'Редактор доступен только на localhost.');
  if (!isApi) return;
  if (req.headers.origin && req.headers.origin !== 'http://' + host) throw new HttpError(403, 'Запрос с другого сайта запрещён.');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Запрос с другого сайта запрещён.');
}

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new HttpError(415, 'Ожидается application/json.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 34 * 1024 * 1024) throw new HttpError(413, 'Слишком большой файл.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'Некорректный JSON.');
  }
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function sendFile(res, file, type) {
  const info = await fs.stat(file);
  if (!info.isFile()) throw new HttpError(404, 'Файл не найден.');
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', info.size);
  await pipeline(createReadStream(file), res);
}

async function storeImage(project, { name, data }) {
  const filename = uploadName(name);
  if (!imageTypes[path.extname(filename).toLowerCase()]) throw new HttpError(415, 'Выберите PNG, JPEG, SVG, GIF или WebP.');
  if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !/^[a-z\d+/]+={0,2}$/i.test(data)) {
    throw new HttpError(400, 'Не удалось прочитать изображение.');
  }
  return uniqueFile(project, 'assets/' + filename, Buffer.from(data, 'base64'));
}

async function api(req, res, url) {
  const route = url.pathname;
  const stop = new AbortController();
  res.once('close', () => { if (!res.writableFinished) stop.abort(); });
  if (req.method === 'GET') {
    const id = url.searchParams.get('id');
    if (route === '/api/project') return json(res, id ? await describe(projectById(id)) : await initialProject(example));
    if (route === '/api/gallery') return json(res, await listGallery(example));
    const cover = route.match(/^\/api\/covers\/([a-f0-9]{64})\.svg$/);
    if (cover) {
      res.setHeader('Content-Security-Policy', unsafeDocument);
      return sendFile(res, coverPath(cover[1]), 'image/svg+xml');
    }
    const page = route.match(/^\/api\/pages\/([\w-]+)\/(page-\d+\.svg)$/);
    if (page) {
      res.setHeader('Content-Security-Policy', unsafeDocument);
      res.setHeader('Cache-Control', 'private, max-age=3600, immutable');
      return sendFile(res, previewFile(page[1], page[2]), 'image/svg+xml');
    }
    const project = projectById(id);
    if (route === '/api/changes') return json(res, changes(project, url.searchParams.get('since')));
    const relative = url.searchParams.get('path');
    if (route === '/api/file') return json(res, await readText(project, relative));
    if (route === '/api/asset') {
      const file = await resolveFile(project, relative);
      const type = imageTypes[path.extname(file).toLowerCase()];
      if (!type) throw new HttpError(415, 'Это не поддерживаемое изображение.');
      res.setHeader('Content-Security-Policy', unsafeDocument);
      return sendFile(res, file, type);
    }
    if (route === '/api/pdf') {
      const selected = buildTarget(project, url.searchParams.get('entry'));
      const data = await pdf(selected, stop.signal);
      const name = path.parse(selected.entry).name + '.pdf';
      res.writeHead(200, {
        'Content-Type': 'application/pdf', 'Content-Length': data.length,
        'Content-Disposition': "attachment; filename=document.pdf; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
      });
      return res.end(data);
    }
  } else if (req.method === 'POST') {
    const body = await jsonBody(req);
    if (route === '/api/open' || route === '/api/create-project') {
      const create = route === '/api/create-project';
      const target = body.path || await chooseFolder(create);
      return json(res, await openProject(target, create));
    }
    const project = projectById(body.id);
    if (route === '/api/preview') return json(res, await preview(buildTarget(project, body.entry), stop.signal));
    const actions = {
      '/api/save': () => saveText(project, body), '/api/create': () => createFile(project, body),
      '/api/rename': () => renameFile(project, body),
      '/api/entry': () => setEntry(project, body.path, body.action), '/api/image': () => storeImage(project, body),
      '/api/import': () => importDocument(project, body, stop.signal),
    };
    if (actions[route]) return json(res, await serialize(project.id, actions[route]));
  }
  throw new HttpError(404, 'Операция не найдена.');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    checkOrigin(req, url.pathname.startsWith('/api/'));
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET') throw new HttpError(405, 'Метод недоступен.');
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.resolve(dist, '.' + relative);
    if (!file.startsWith(dist + path.sep)) throw new HttpError(404, 'Файл не найден.');
    if (relative.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return await sendFile(res, file, contentTypes[path.extname(file)] || 'application/octet-stream');
  } catch (error) {
    if (res.destroyed || res.headersSent) return;
    const known = errorNames[error.code];
    const status = error.status || known?.[0] || 500;
    if (status === 500) console.error(error);
    json(res, {
      error: error.status ? error.message : (known?.[1] || 'Внутренняя ошибка локального сервера.'),
      ...(error instanceof HttpError && error.code ? { code: error.code } : {}),
    }, status);
  }
});

const portArg = process.argv.indexOf('--port');
const port = Number(portArg > -1 ? process.argv[portArg + 1] : process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Некорректный порт.');
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'Порт ' + port + ' уже занят. Выберите другой через --port.' : error.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log('Typst Studio · http://127.0.0.1:' + server.address().port);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
