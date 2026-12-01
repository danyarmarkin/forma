import { $, api, button, el, icon } from './ui.js';
import './preview.css';

const zoomStops = [0.1, 0.2, 0.25, 0.33, 0.4, 0.5, 0.6, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3];
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

function parseDiagnostics(output, project, fallback) {
  const result = [];
  for (const raw of String(output || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const located = /^(.*?):(\d+):(\d+):\s*(error|warning):\s*(.*)$/i.exec(line);
    if (located) {
      let path = located[1].replaceAll('\\', '/');
      const root = project.root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
      if (path.startsWith(root)) path = path.slice(root.length);
      path = path.replace(/^\.\//, '');
      result.push({
        path,
        line: Number(located[2]),
        column: Number(located[3]),
        severity: located[4].toLowerCase(),
        message: located[5],
      });
    } else if (result.length && /^(?:hint|help|note):/i.test(line)) {
      result[result.length - 1].message += '\n' + line;
    } else {
      const plain = /^(error|warning):\s*(.*)$/i.exec(line);
      result.push({
        path: null,
        line: null,
        column: null,
        severity: plain?.[1].toLowerCase() || fallback,
        message: plain?.[2] || line,
      });
    }
  }
  return result;
}

export function createPreview({ getProject, getEntry, flush, onDiagnostics, openLocation }) {
  const canvas = $('#canvas');
  const sheets = $('#sheets');
  const empty = $('#preview-empty');
  const problems = $('#build-problem');
  const liveButton = $('[data-action="live"]');
  const pager = $('#page-count');
  const prev = $('[data-action="prev"]');
  const next = $('[data-action="next"]');
  const zoomLabel = $('[data-action="zoom-fit"]');
  const zoomOut = $('[data-action="zoom-out"]');
  const zoomIn = $('[data-action="zoom-in"]');
  let pages = [];
  let controller;
  let timer;
  let generation = 0;
  let live = true;
  let scale = 1;
  let manualScale = null;
  let scrollFrame = 0;

  function status(label, glyph, kind = '', ms) {
    const node = $('#build-state');
    node.replaceChildren(icon(glyph), label);
    node.className = kind;
    $('#build-time').textContent = Number.isFinite(ms) ? `${Math.round(ms)} мс` : '';
  }

  function report(items, project) {
    onDiagnostics?.(items);
    problems.replaceChildren();
    problems.hidden = !items.length;
    if (!items.length) return;
    const warning = items.every((item) => item.severity === 'warning');
    problems.classList.toggle('warnings', warning);
    problems.append(el('strong', '', warning ? 'Предупреждения Typst' : 'Ошибка сборки'));
    const files = new Set((project?.files || []).map((file) => file.path));
    for (const item of items) {
      const row = el('div', 'diagnostic-row');
      if (item.path) {
        const source = `${item.path}:${item.line}:${item.column}`;
        if (files.has(item.path))
          row.append(button(source, '', () => openLocation(item.path, item.line, item.column)));
        else row.append(el('span', 'diagnostic-location', source));
      }
      row.append(el('pre', '', item.message));
      problems.append(row);
    }
  }

  function pageAt(y) {
    let low = 0;
    let high = pages.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (pages[mid].offsetTop <= y) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  function currentPage() {
    const bottom = canvas.scrollHeight - canvas.clientHeight;
    if (bottom > 1 && canvas.scrollTop >= bottom - 1) return pages.length - 1;
    return pageAt(canvas.scrollTop + Math.min(120, canvas.clientHeight / 3));
  }

  function updatePager() {
    const i = pages.length ? currentPage() : 0;
    pager.textContent = pages.length ? `${i + 1} / ${pages.length}` : '– / –';
    prev.disabled = i === 0;
    next.disabled = i >= pages.length - 1;
  }

  function captureScroll() {
    if (!pages.length || canvas.scrollTop === 0) return { index: 0, top: null, left: canvas.scrollLeft };
    const index = pageAt(canvas.scrollTop);
    const page = pages[index];
    return {
      index,
      top: (canvas.scrollTop - page.offsetTop) / Math.max(1, page.offsetHeight),
      left: canvas.scrollLeft,
    };
  }

  function resize(position = captureScroll()) {
    if (!pages.length) {
      zoomLabel.textContent = '–';
      zoomLabel.disabled = zoomOut.disabled = zoomIn.disabled = true;
      updatePager();
      return;
    }
    if (canvas.clientWidth === 0) return;
    const style = getComputedStyle(sheets);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const width = Math.max(...pages.map((img) => img.naturalWidth));
    // Keep an A4 sheet at a readable physical size on wide/full-screen monitors.
    scale = manualScale ?? Math.min(1.05, Math.max(1, canvas.clientWidth - padding) / width);
    for (const image of pages) image.style.width = `${image.naturalWidth * scale}px`;
    sheets.style.setProperty('--page-stack', `${Math.ceil(width * scale + padding)}px`);
    const page = pages[Math.min(position.index, pages.length - 1)];
    canvas.scrollTop = position.top == null ? 0 : page.offsetTop + page.offsetHeight * position.top;
    canvas.scrollLeft = position.left;
    zoomLabel.disabled = false;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    zoomOut.disabled = scale <= zoomStops[0];
    zoomIn.disabled = scale >= zoomStops.at(-1);
    updatePager();
  }

  function cancel() {
    generation++;
    clearTimeout(timer);
    controller?.abort();
    controller = null;
  }

  function reset() {
    cancel();
    pages = [];
    sheets.replaceChildren();
    sheets.style.removeProperty('--page-stack');
    manualScale = null;
    canvas.scrollTop = canvas.scrollLeft = 0;
    report([], getProject());
    const hasEntry = Boolean(getEntry());
    empty.hidden = false;
    empty.textContent = hasEntry
      ? live
        ? 'Подготовка предпросмотра…'
        : 'Предпросмотр приостановлен'
      : getProject()?.files.some(file => file.type === 'file' && /\.typ$/i.test(file.path))
        ? 'В меню файла Typst выберите «Добавить в главные» для предпросмотра.'
        : 'Создайте или импортируйте файл Typst для предпросмотра.';
    status(
      hasEntry ? (live ? 'Подготовка' : 'На паузе') : 'Нет документа',
      hasEntry && live ? 'LoaderCircle' : 'BookOpen',
    );
    resize();
  }

  async function build() {
    cancel();
    const project = getProject();
    const entry = getEntry();
    if (!entry) {
      reset();
      return false;
    }
    const job = generation;
    const { id } = project;
    const request = new AbortController();
    controller = request;
    const active = () => job === generation && getProject()?.id === id && getEntry() === entry;
    const staged = [];
    const stopImages = () => {
      for (const img of staged) img.removeAttribute('src');
    };
    request.signal.addEventListener('abort', stopImages, { once: true });
    status('Сборка…', 'LoaderCircle', 'building');
    if (!pages.length) {
      empty.hidden = false;
      empty.textContent = 'Подготовка предпросмотра…';
    }
    try {
      await flush();
      if (!active()) return false;
      const result = await api('preview', { id, entry }, null, request.signal);
      if (!active()) return false;
      for (const [index, url] of result.pages.entries()) {
        const img = new Image();
        img.className = 'sheet';
        img.alt = `Страница ${index + 1}`;
        img.decoding = 'async';
        img.src = url;
        staged.push(img);
      }
      if (!staged.length) throw new Error('В собранном документе нет страниц.');
      // All sheets are decoded offscreen. Swap atomically so a failed compile or
      // an outdated, partially loaded document never blanks the working preview.
      await Promise.all(staged.map((img) => img.decode()));
      if (!active()) return false;
      const position = captureScroll();
      pages = staged;
      sheets.replaceChildren(...staged);
      empty.hidden = true;
      const warnings = parseDiagnostics(result.warnings, project, 'warning');
      report(warnings, project);
      resize(position);
      status(
        warnings.length ? 'С предупреждениями' : 'Собрано',
        warnings.length ? 'CircleAlert' : 'CircleCheck',
        warnings.length ? 'warning' : 'ok',
        result.ms,
      );
      return true;
    } catch (error) {
      if (!active() || request.signal.aborted) return false;
      const message =
        error.name === 'EncodingError' ? 'Не удалось загрузить страницы предпросмотра.' : error.message;
      report(parseDiagnostics(message, project, 'error'), project);
      status('Ошибка сборки', 'CircleAlert', 'error');
      if (!pages.length) {
        empty.hidden = false;
        empty.textContent = 'Предпросмотр появится после успешной сборки.';
      }
      return false;
    } finally {
      request.signal.removeEventListener('abort', stopImages);
      if (controller === request) controller = null;
    }
  }

  function schedule() {
    cancel();
    if (live) timer = setTimeout(build, 200);
  }

  function toggleLive() {
    live = !live;
    liveButton.setAttribute('aria-pressed', String(live));
    liveButton.title = live ? 'Приостановить автоматическую сборку' : 'Возобновить автоматическую сборку';
    $('#live-text').textContent = live ? 'Live' : 'Пауза';
    if (live) return build();
    cancel();
    if (!pages.length && getEntry()) empty.textContent = 'Предпросмотр приостановлен';
    status('На паузе', 'BookOpen');
  }

  function page(step) {
    if (!pages.length) return;
    const index = clamp(currentPage() + Math.sign(step), 0, pages.length - 1);
    canvas.scrollTop = index === 0 ? 0 : pages[index].offsetTop - 12;
    updatePager();
  }

  function zoom(step) {
    if (!pages.length) return;
    manualScale =
      step > 0
        ? (zoomStops.find((stop) => stop > scale + 0.001) ?? zoomStops.at(-1))
        : (zoomStops.findLast((stop) => stop < scale - 0.001) ?? zoomStops[0]);
    resize();
  }

  canvas.addEventListener(
    'scroll',
    () => {
      if (!scrollFrame)
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0;
          updatePager();
        });
    },
    { passive: true },
  );
  const observer = new ResizeObserver(() => resize());
  observer.observe(canvas);
  return {
    reset,
    schedule,
    build,
    toggleLive,
    page,
    zoom,
    fit() {
      manualScale = null;
      resize();
    },
    resize: () => resize(),
    isLive: () => live,
  };
}
