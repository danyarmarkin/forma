import './app.css';
import { createGallery } from './gallery.js';
import { createEditor } from './editor.js';
import { createPreview } from './preview.js';
import {
  $,
  api,
  base,
  button,
  closeModal,
  el,
  form,
  guard,
  icon,
  initIcons,
  modal,
  popup,
  toast,
} from './ui.js';

initIcons();
let project,
  active = '',
  lastMain = '',
  selectedFolder = '',
  requestNumber = 0;
let files = new Map(),
  expanded = new Set(),
  diagnostics = [];
let changeCursor,
  polling = false;
let saveTimer,
  pendingSave = Promise.resolve(),
  changingProject = false,
  uploads = 0;
const isImage = (path) => /\.(?:png|jpe?g|gif|webp|svg)$/i.test(path);
const isTyp = (path) => /\.typ$/i.test(path);
const dirty = (doc) => doc?.kind === 'text' && doc.text !== doc.saved;
const unsaved = () => [...files.values()].filter(dirty);
const current = () => files.get(active);
const targetLabel = el('span', 'main-file-label');
$('.preview .pane-title').append(targetLabel);
function buildEntry() {
  const entries = project?.entries || [];
  if (entries.includes(active)) return active;
  return entries.includes(lastMain) ? lastMain : project?.entry;
}
function rememberMain(path) {
  lastMain = path || '';
  sessionStorage.setItem('forma.main:' + project.root, lastMain);
}
const source = createEditor($('#editor'), {
  onChange(path, text) {
    const doc = files.get(path);
    if (!doc || doc.kind !== 'text') return;
    doc.text = text;
    ++doc.generation;
    showSaved();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => guard(flush), 160);
    preview.schedule();
  },
  onCursor({ line, column }) {
    $('#cursor').textContent = 'Стр ' + line + ', кол ' + column;
  },
  onImages(images, path) {
    guard(() => addImages(images, path));
  },
  onSave() {
    guard(() => preview.build());
  },
  getPaths() {
    return project?.files.filter((f) => f.type === 'file').map((f) => f.path) || [];
  },
  getSymbols() {
    const names = new Set();
    for (const [path, doc] of files) {
      if (!isTyp(path) || doc.kind !== 'text') continue;
      for (const match of doc.text.matchAll(/#let\s+([\p{L}_][\p{L}\p{N}_-]*)/gu)) names.add(match[1]);
    }
    return [...names];
  },
});
const preview = createPreview({
  getProject: () => project,
  getEntry: buildEntry,
  flush,
  onDiagnostics(items) {
    diagnostics = items;
    applyDiagnostics();
  },
  async openLocation(path, line, column) {
    await openFile(path);
    source.goTo(line, column);
  },
});

function applyDiagnostics() {
  if (current()?.kind === 'text') source.setDiagnostics(diagnostics.filter((x) => x.path === active));
}
function showSaved() {
  const hasChanges = unsaved().length > 0;
  $('#save-state').textContent = hasChanges ? 'Есть изменения' : 'Сохранено';
  for (const tab of $('#tabs').children) {
    const doc = files.get(tab.dataset.path);
    tab.classList.toggle('dirty', Boolean(doc && dirty(doc)));
  }
}
function normalize(text) {
  return text.replace(/\r\n?/g, '\n');
}
function assignDisk(doc, disk) {
  doc.eol = disk.text.includes('\r\n') ? '\r\n' : '\n';
  doc.saved = doc.text = normalize(disk.text);
  doc.revision = disk.revision;
  doc.conflict = false;
}
function flush() {
  clearTimeout(saveTimer);
  const scope = files,
    id = project?.id;
  pendingSave = pendingSave
    .catch(() => {})
    .then(async () => {
      for (const [path, doc] of scope) {
        if (!dirty(doc)) continue;
        if (doc.conflict) throw new Error('Разрешите конфликт в файле ' + path + ' перед сохранением.');
        const text = doc.text;
        try {
          const { revision } = await api('save', {
            id,
            path,
            text: doc.eol === '\n' ? text : text.replaceAll('\n', doc.eol),
            revision: doc.revision,
          });
          doc.revision = revision;
          doc.saved = text;
        } catch (error) {
          if ((error.code === 'conflict' || error.status === 404) && scope === files) {
            doc.conflict = error.status === 404 ? 'missing' : 'modified';
            conflictDialog(path, doc);
          }
          throw error;
        }
      }
      if (files === scope) showSaved();
    });
  return pendingSave;
}
function conflictDialog(path, doc) {
  const missing = doc.conflict === 'missing';
  const box = modal(missing ? 'Файл удалён или перемещён' : 'Файл изменился на диске');
  box.append(
    el(
      'p',
      'hint',
      missing
        ? 'Файл ' +
            path +
            ' исчез с диска. Ваш текст остаётся во вкладке, его можно сохранить под новым именем.'
        : 'В ' +
            path +
            ' есть изменения из другой программы. Можно сохранить свой текст в соседнем файле или открыть версию с диска.',
    ),
  );
  const actions = el('div', 'button-row');
  actions.append(
    button('Сохранить копию', 'primary-btn', async () => {
      const captured = doc.text;
      const split = path.lastIndexOf('.');
      const suggestion =
        split > path.lastIndexOf('/') ? path.slice(0, split) + '-copy' + path.slice(split) : path + '-copy';
      const panel = modal('Сохранить копию');
      form(panel, {
        label: 'Путь внутри проекта',
        placeholder: 'copy.typ',
        initial: suggestion,
        submit: 'Сохранить',
        accept: async (name) => {
          project = await api('create', { id: project.id, path: name, type: 'file' });
          const empty = await api('file', undefined, { id: project.id, path: name });
          await api('save', { id: project.id, path: name, text: captured, revision: empty.revision });
          if (missing) {
            source.close(path);
            files.delete(path);
            if (active === path) active = '';
          } else await reloadOne(path);
          closeModal();
          await openFile(name);
          preview.schedule();
        },
      });
    }),
    button(missing ? 'Вернуться к тексту' : 'Открыть версию с диска', 'secondary-btn', async () => {
      if (missing) return closeModal();
      await reloadOne(path);
      closeModal();
      preview.schedule();
    }),
  );
  box.append(actions);
}
async function reloadOne(path) {
  const doc = files.get(path);
  const disk = await api('file', undefined, { id: project.id, path });
  assignDisk(doc, disk);
  if (active === path) source.open(path, doc.text);
  renderFiles();
}
function mark(path, directory) {
  if (directory) return icon(expanded.has(path) ? 'FolderOpen' : 'Folder', 'kind folder');
  if (isTyp(path)) return el('span', 'typ-mark', 't');
  return isImage(path) ? icon('Image', 'kind image') : icon('FileText', 'kind');
}
function renderTree() {
  const tree = $('#tree');
  const fragment = document.createDocumentFragment();
  for (const file of project?.files || []) {
    const parts = file.path.split('/');
    const parents = parts.slice(0, -1);
    if (parents.some((_, i) => !expanded.has(parents.slice(0, i + 1).join('/')))) continue;
    const directory = file.type === 'directory';
    const entry = project.entries.includes(file.path);
    const target = entry && buildEntry() === file.path;
    const row = el('button', 'tree-row' + (active === file.path ? ' active' : ''));
    row.style.setProperty('--depth', String(parents.length));
    row.title = file.path + (target ? ' · Текущая цель сборки' : entry ? ' · Главный файл' : '');
    if (directory) row.setAttribute('aria-expanded', String(expanded.has(file.path)));
    const chev = el('span', 'chev');
    if (directory) chev.append(icon(expanded.has(file.path) ? 'ChevronDown' : 'ChevronRight'));
    row.append(chev, mark(file.path, directory), el('span', 'name', parts.at(-1)));
    if (entry) {
      const marker = el('span', 'entry-dot' + (target ? ' current-main' : ''));
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', target ? 'Текущая цель сборки' : 'Главный файл');
      row.append(marker);
    }
    row.addEventListener('click', () => {
      if (directory) {
        if (expanded.has(file.path)) expanded.delete(file.path);
        else expanded.add(file.path);
        selectedFolder = file.path;
        renderTree();
      } else
        guard(async () => {
          navigate('editor');
          await openFile(file.path);
        });
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      popup(row, [
        ['Переименовать', 'FileText', () => renameDialog(file.path)],
        ...(isTyp(file.path) && !directory ? [mainAction(file.path)] : []),
        ...(directory ? [['Создать файл здесь', 'FilePlus2', () => createDialog('file', file.path)]] : []),
      ]);
    });
    fragment.append(row);
  }
  if (!project?.files.length) fragment.append(el('div', 'tree-empty', 'Папка пуста'));
  tree.replaceChildren(fragment);
}
function reveal(path) {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) expanded.add(parts.slice(0, i).join('/'));
}
function renderTabs() {
  const tabs = $('#tabs');
  const fragment = document.createDocumentFragment();
  for (const [path] of files) {
    const tab = el('div', 'tab' + (active === path ? ' selected' : ''));
    tab.dataset.path = path;
    const select = button('', 'tab-selector', () => openFile(path));
    select.replaceChildren(mark(path, false), document.createTextNode(base(path)));
    select.title = path;
    select.setAttribute('role', 'tab');
    select.setAttribute('aria-selected', String(active === path));
    const close = button('', 'tab-close', () => closeFile(path), 'X');
    close.setAttribute('aria-label', 'Закрыть ' + path);
    close.title = 'Закрыть вкладку';
    tab.append(select, close);
    fragment.append(tab);
  }
  tabs.replaceChildren(fragment);
  tabs.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function renderFiles() {
  const target = buildEntry();
  if ((target || '') !== lastMain) {
    rememberMain(target);
    preview.reset();
    preview.schedule();
  }
  targetLabel.hidden = !target || project.entries.length < 2;
  targetLabel.textContent = target || '';
  targetLabel.title = target ? 'Цель сборки · ' + target : '';
  $('#project-name').textContent = project.name;
  $('.project-switch').title = project.root + ' · Открыть или создать проект';
  document.title = (active ? base(active) + ' · ' : '') + project.name + ' — Forma';
  renderTree();
  renderTabs();
  showSaved();
  const doc = current();
  $('#editor').hidden = doc?.kind !== 'text';
  const other = $('#file-other');
  other.hidden = doc?.kind === 'text';
  other.replaceChildren();
  if (doc?.kind === 'image') {
    const img = el('img');
    img.src = '/api/asset?' + new URLSearchParams({ id: project.id, path: active });
    img.alt = active;
    other.append(img, el('span', 'tip-path', active));
  } else if (!other.hidden) {
    other.append(el('span', 'hint', doc?.message || 'Выберите файл в дереве проекта.'));
    if (!project.files.length)
      other.append(button('Создать файл Typst', 'primary-btn', () => createDialog('file', '')));
  }
  $('#cursor').hidden = doc?.kind !== 'text';
  $('#file-lang').textContent = active
    ? isTyp(active)
      ? 'Typst'
      : (active.split('.').at(-1) || '').toUpperCase()
    : '';
  $('[data-action="image"]').disabled = !isTyp(active);
  $('[data-action="search"]').disabled = doc?.kind !== 'text';
  $('[data-action="pdf"]').disabled = !target;
  $('[data-action="pdf"]').title = target ? 'Экспорт PDF · ' + target : 'Выберите главный файл';
}
async function openFile(path) {
  if (!project || !path || changingProject) return;
  const number = ++requestNumber,
    id = project.id;
  let doc = files.get(path);
  if (!doc) {
    doc = { kind: isImage(path) ? 'image' : 'text', generation: 0 };
    if (doc.kind === 'text') {
      try {
        assignDisk(doc, await api('file', undefined, { id, path }));
      } catch (error) {
        if (error.status !== 415 && error.status !== 413) throw error;
        doc.kind = 'other';
        doc.message = error.message;
      }
    }
    if (number !== requestNumber || id !== project.id) return;
    files.set(path, doc);
  }
  active = path;
  selectedFolder = path.split('/').slice(0, -1).join('/');
  reveal(path);
  $('#app').classList.remove('side-overlay');
  if (doc.kind === 'text') source.open(path, doc.text);
  renderFiles();
  applyDiagnostics();
}
async function closeFile(path) {
  if (uploads) throw new Error('Дождитесь вставки изображения.');
  if (files.get(path)?.conflict) return conflictDialog(path, files.get(path));
  await flush();
  if (dirty(files.get(path))) return;
  source.close(path);
  files.delete(path);
  if (active !== path) return renderFiles();
  active = '';
  const next = [...files.keys()].at(-1);
  if (next) await openFile(next);
  else renderFiles();
}
async function applyProject(next) {
  ++requestNumber;
  source.reset();
  files = new Map();
  active = '';
  diagnostics = [];
  project = next;
  lastMain = sessionStorage.getItem('forma.main:' + next.root) || '';
  expanded = new Set(
    next.files.length <= 12 ? next.files.filter((f) => f.type === 'directory').map((f) => f.path) : [],
  );
  changeCursor = next.generation;
  selectedFolder = '';
  preview.reset();
  renderFiles();
  const first = buildEntry() || project.files.find((f) => f.type === 'file')?.path;
  if (first) await openFile(first);
  if (!screen) navigate(location.hash.slice(1), 'restore');
  await preview.build();
}
async function switchProject(path, create = false) {
  if (uploads) throw new Error('Дождитесь вставки изображения.');
  if (changingProject) return;
  changingProject = true;
  try {
    await flush();
    const next = await api(create ? 'create-project' : 'open', { path });
    await flush();
    changingProject = false;
    closeModal();
    navigate('editor');
    await applyProject(next);
  } finally {
    changingProject = false;
  }
}
function projectDialog(create = false) {
  const box = modal(create ? 'Новый проект' : 'Открыть проект');
  const row = form(box, {
    label: create ? 'Новая или пустая папка' : 'Путь к папке',
    placeholder: '~/Documents/' + (create ? 'new-project' : 'my-project'),
    submit: create ? 'Создать проект' : 'Открыть',
    accept: (path) => switchProject(path, create),
  });
  if (/Mac/i.test(navigator.platform))
    row.append(button('Выбрать папку…', 'secondary-btn', () => switchProject('', create), 'FolderOpen'));
  if (!create) {
    const recent = project?.recent || [];
    if (recent.length) {
      box.append(el('hr', 'modal-rule'), el('div', 'recent-label', 'Недавние проекты'));
      for (const path of recent.slice(0, 5)) {
        const b = button('', 'recent', () => switchProject(path), 'Folder');
        b.append(el('span', '', path));
        b.title = path;
        box.append(b);
      }
    }
    box.append(
      el('hr', 'modal-rule'),
      button('Создать новый проект', 'secondary-btn', () => projectDialog(true), 'Plus'),
    );
  }
}
function createDialog(type, folder = selectedFolder) {
  const dir = type === 'directory';
  const box = modal(dir ? 'Новая папка' : 'Новый файл');
  form(box, {
    label: 'Путь внутри проекта',
    placeholder: dir ? 'chapters' : 'chapter.typ',
    initial: (folder ? folder + '/' : '') + (dir ? '' : 'untitled.typ'),
    submit: 'Создать',
    accept: async (path) => {
      project = await api('create', { id: project.id, path, type });
      closeModal();
      reveal(path);
      if (!dir) await openFile(path);
      else {
        expanded.add(path);
        selectedFolder = path;
        renderFiles();
      }
      preview.schedule();
    },
  });
}
function mainAction(path) {
  const included = project.entries.includes(path);
  return [
    included ? 'Убрать из главных' : 'Добавить в главные',
    'Star',
    () => setEntry(path, included ? 'remove' : 'add'),
    !isTyp(path),
  ];
}
async function setEntry(path, action) {
  await flush();
  project = await api('entry', { id: project.id, path, action });
  renderFiles();
  if (preview.isLive()) await preview.build();
}
function renameDialog(path) {
  const box = modal('Переименовать');
  form(box, {
    label: 'Новый путь внутри проекта',
    placeholder: path,
    initial: path,
    submit: 'Переименовать',
    accept: async (to) => {
      if (to === path) return closeModal();
      await flush();
      const before = active;
      const target = buildEntry();
      project = await api('rename', { id: project.id, path, to });
      closeModal();
      const moved = (name) => name === path || name?.startsWith(path + '/');
      if (moved(target)) {
        rememberMain(to + target.slice(path.length));
        preview.reset();
      }
      for (const name of [...files.keys()].filter(moved)) {
        source.close(name);
        files.delete(name);
      }
      if (moved(before)) {
        active = '';
        await openFile(to + before.slice(path.length));
      }
      reveal(to);
      renderFiles();
      await preview.build();
    },
  });
}
async function refresh(paths = null) {
  if (!project) return;
  const scope = files,
    id = project.id;
  const next = await api('project', undefined, { id });
  if (scope !== files) return;
  const treeChanged =
    project.entries.length !== next.entries.length ||
    project.entries.some((path, i) => path !== next.entries[i]) ||
    project.files.length !== next.files.length ||
    project.files.some((f, i) => f.path !== next.files[i].path || f.type !== next.files[i].type);
  const known = new Set(next.files.map((f) => f.path));
  let needsBuild =
    !paths?.length ||
    treeChanged ||
    paths.some((path) => !files.has(path) || files.get(path).kind !== 'text');
  let needsRender = needsBuild;
  project = next;
  for (const [path, doc] of scope) {
    if (!known.has(path)) {
      if (!dirty(doc)) {
        source.close(path);
        files.delete(path);
        if (active === path) active = '';
      }
      continue;
    }
    if (paths?.length && !paths.includes(path)) continue;
    if (doc.kind !== 'text' || dirty(doc)) continue;
    const generation = doc.generation,
      revision = doc.revision;
    const disk = await api('file', undefined, { id, path });
    if (scope !== files) return;
    if (
      !dirty(doc) &&
      generation === doc.generation &&
      revision === doc.revision &&
      disk.revision !== revision
    ) {
      assignDisk(doc, disk);
      if (path === active) source.open(path, doc.text);
      needsBuild = needsRender = true;
    }
  }
  if (!active && buildEntry() && treeChanged) await openFile(buildEntry());
  if (needsRender) renderFiles();
  if (needsBuild) preview.schedule();
}

async function pollChanges() {
  if (polling || !project || document.hidden || changingProject || uploads || $('#dialog').open) return;
  polling = true;
  const id = project.id;
  try {
    const delta = await api('changes', undefined, { id, since: changeCursor });
    if (id !== project.id) return;
    if (delta.changed) await refresh(delta.paths);
    if (id === project.id) changeCursor = delta.generation;
  } catch {
    // A project can be moved outside the app. Manual refresh reports filesystem errors.
  } finally {
    polling = false;
  }
}
setInterval(pollChanges, 1250);
window.addEventListener('focus', pollChanges);
document.addEventListener('visibilitychange', pollChanges);

async function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)));
    reader.addEventListener('error', () => reject(new Error('Не удалось прочитать изображение.')));
    reader.readAsDataURL(file);
  });
}
async function addImages(images, path = active) {
  if (!isTyp(path) || !files.has(path)) throw new Error('Откройте файл .typ для вставки изображения.');
  const id = project.id;
  uploads++;
  try {
    for (const file of images) {
      if (file.size > 24 * 1024 * 1024) throw new Error('Изображение превышает 24 МБ.');
      const result = await api('image', { id, name: file.name, data: await readBase64(file) });
      project = result.project;
      source.insert('#image(' + JSON.stringify('/' + result.path) + ', width: 100%)', path);
      reveal(result.path);
      renderTree();
    }
  } finally {
    uploads--;
  }
}
async function importFile(file) {
  if (!file) return;
  await flush();
  const id = project.id;
  const result = await api('import', { id, name: file.name, text: await file.text() });
  if (project.id !== id) return;
  project = result.project;
  await openFile(result.path);
  if (result.warnings) toast(result.warnings);
  if (project.entries.includes(result.path)) await preview.build();
  else {
    const box = modal('Документ импортирован');
    box.append(
      el('div', 'tip-path', result.path),
      el(
        'p',
        'hint',
        buildEntry()
          ? 'Сейчас собирается ' +
              buildEntry() +
              '. Добавить импортированный документ в главные для отдельной сборки?'
          : 'Добавить импортированный документ в главные для отдельной сборки?',
      ),
    );
    const row = el('div', 'button-row');
    row.append(
      button('Добавить в главные', 'primary-btn', async () => {
        closeModal();
        await setEntry(result.path, 'add');
      }),
      button('Оставить как есть', 'secondary-btn', closeModal),
    );
    box.append(row);
  }
}
async function exportPdf() {
  const b = $('[data-action="pdf"]');
  const id = project.id;
  const entry = buildEntry();
  if (!entry) return;
  b.disabled = true;
  try {
    await flush();
    const name = base(entry).replace(/\.typ$/i, '.pdf');
    const pdf = await api('pdf', undefined, { id, entry });
    const url = URL.createObjectURL(pdf),
      link = el('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('PDF собран · ' + name);
  } finally {
    b.disabled = !buildEntry();
  }
}
function keysDialog() {
  const mac = /Mac/i.test(navigator.platform);
  const mod = mac ? '⌘' : 'Ctrl';
  const box = modal('Горячие клавиши');
  for (const [label, keys] of [
    ['Сохранить и собрать', mod + ' S'],
    ['Поиск и замена', mod + ' F'],
    ['Открыть проект', mod + ' O'],
    ['Вызвать подсказки', 'Ctrl Space'],
    ['Принять подсказку', 'Tab'],
    ['Отменить правку', mod + ' Z'],
    ['Вставить изображение', mod + ' V'],
  ]) {
    const row = el('div', 'key-row');
    row.append(el('span', '', label), el('kbd', '', keys));
    box.append(row);
  }
}
function sourceMenu() {
  popup($('[data-action="source-menu"]'), [
    ['Найти в файле', 'Search', () => source.search(), current()?.kind !== 'text'],
    ['Показать подсказки', 'SquareCode', () => source.complete(), !isTyp(active)],
    mainAction(active),
    ['Переименовать', 'FileText', () => renameDialog(active), !active],
    ...(current()?.conflict
      ? [['Разрешить конфликт', 'CircleAlert', () => conflictDialog(active, current())]]
      : []),
    ['Собрать сейчас', 'RefreshCw', () => preview.build(), !buildEntry()],
  ]);
}
let imageTarget;
const actions = {
  project: () => projectDialog(),
  'new-file': () => createDialog('file'),
  'new-folder': () => createDialog('directory'),
  refresh,
  import: () => $('#import-input').click(),
  image: () => {
    imageTarget = active;
    $('#image-input').click();
  },
  keys: keysDialog,
  pdf: exportPdf,
  search: () => {
    source.focus();
    source.search();
  },
  'source-menu': sourceMenu,
  live: () => preview.toggleLive(),
  prev: () => preview.page(-1),
  next: () => preview.page(1),
  'zoom-fit': () => preview.fit(),
  'zoom-out': () => preview.zoom(-1),
  'zoom-in': () => preview.zoom(1),
  expand: () => {
    const full = $('#app').classList.toggle('full-preview');
    $('[data-action="expand"]').title = full ? 'Вернуть редактор' : 'Развернуть предпросмотр';
    $('[data-action="expand"]').setAttribute('aria-label', $('[data-action="expand"]').title);
    preview.resize();
  },
  sidebar: () => {
    $('#app').classList.toggle(matchMedia('(max-width:880px)').matches ? 'side-overlay' : 'side-hidden');
  },
  'mobile-view': () => {
    const app = $('#app');
    const showing = app.classList.contains('mobile-preview') || app.classList.contains('full-preview');
    app.classList.remove('full-preview');
    app.classList.toggle('mobile-preview', !showing);
    $('.mobile-view').textContent = showing ? 'Предпросмотр' : 'Редактор';
    preview.resize();
  },
};
document.addEventListener('click', (event) => {
  const node = event.target.closest('[data-action]');
  if (!node || node.disabled || !actions[node.dataset.action]) return;
  if (['new-file', 'new-folder', 'image', 'import'].includes(node.dataset.action)) navigate('editor');
  guard(actions[node.dataset.action]);
});
$('#image-input').addEventListener('change', (event) => {
  const images = Array.from(event.target.files);
  event.target.value = '';
  guard(() => addImages(images, imageTarget));
});
$('#import-input').addEventListener('change', (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  guard(() => importFile(file));
});
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || (!event.metaKey && !event.ctrlKey) || $('#dialog').open) return;
  if (event.key.toLowerCase() === 'o') {
    event.preventDefault();
    projectDialog();
  }
  if (event.key.toLowerCase() === 's') {
    event.preventDefault();
    guard(() => preview.build());
  }
});
window.addEventListener('beforeunload', (event) => {
  if (unsaved().length || uploads) {
    event.preventDefault();
    event.returnValue = '';
  }
});
const splitter = $('#splitter');
function setSplit(value) {
  const ratio = Math.min(75, Math.max(25, value));
  $('#app').style.setProperty('--source', ratio + '%');
  splitter.setAttribute('aria-valuenow', String(Math.round(ratio)));
  localStorage.setItem('forma.split', String(ratio));
}
setSplit(Number(localStorage.getItem('forma.split')) || 49);
splitter.setAttribute('aria-valuemin', '25');
splitter.setAttribute('aria-valuemax', '75');
splitter.addEventListener('pointerdown', (event) => {
  splitter.setPointerCapture(event.pointerId);
  document.body.classList.add('resizing');
});
splitter.addEventListener('pointermove', (event) => {
  if (!splitter.hasPointerCapture(event.pointerId)) return;
  const { left, width } = $('.panes').getBoundingClientRect();
  setSplit(((event.clientX - left) / width) * 100);
});
splitter.addEventListener('lostpointercapture', () => document.body.classList.remove('resizing'));
splitter.addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  setSplit(Number(splitter.getAttribute('aria-valuenow')) + (event.key === 'ArrowRight' ? 2 : -2));
});
const gallery = createGallery($('#gallery-view'), {
  getProject: () => project,
  open: async (root) => {
    if (root === project?.root) {
      navigate('editor');
      return;
    }
    await switchProject(root);
  },
  choose: () => projectDialog(),
  create: () => projectDialog(true),
});

let screen, wikiModule, wikiInstance;
function navigate(name, historyMode = 'push') {
  if (!['editor', 'projects', 'symbols'].includes(name)) name = 'editor';
  if (name === screen) return;
  if (screen === 'symbols') wikiInstance?.hide();
  screen = name;
  if (historyMode === 'push') history.pushState(null, '', '#' + name);
  $('#app').dataset.screen = name;
  $('#app').classList.remove('side-overlay');
  $('.panes').hidden = name !== 'editor';
  $('.statusbar').hidden = name !== 'editor';
  $('[data-action="pdf"]').hidden = name !== 'editor';
  $('#gallery-view').hidden = name !== 'projects';
  $('#wiki-view').hidden = name !== 'symbols';
  for (const link of document.querySelectorAll('[data-screen]')) {
    if (link.tagName !== 'BUTTON') continue;
    if (link.dataset.screen === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (name === 'projects') guard(() => gallery.show());
  else if (name === 'symbols')
    guard(async () => {
      wikiModule ??= import('./wiki.js')
        .then(({ createWiki }) =>
          createWiki($('#wiki-view'), {
            canInsert: () => isTyp(active) && current()?.kind === 'text',
            onBack: () => navigate('editor'),
            onInsert: (code) => {
              if (!isTyp(active) || current()?.kind !== 'text') return;
              navigate('editor');
              $('#app').classList.remove('mobile-preview', 'full-preview');
              $('.mobile-view').textContent = 'Предпросмотр';
              source.insertSymbol(code);
            },
          }),
        )
        .catch((error) => {
          wikiModule = null;
          throw error;
        });
      wikiInstance = await wikiModule;
      if (screen === 'symbols') wikiInstance.show();
    });
  else requestAnimationFrame(() => preview.resize());
}
for (const tab of document.querySelectorAll('.workspace-nav button')) {
  tab.addEventListener('click', () => navigate(tab.dataset.screen));
}
window.addEventListener('popstate', () => navigate(location.hash.slice(1), 'restore'));
guard(async () => {
  await applyProject(await api('project'));
});
