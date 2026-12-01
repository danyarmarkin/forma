import { createElement, Search, Copy, Check, ArrowUpRight, ChevronLeft, ChevronRight, X } from 'lucide';
import catalog from './data/symbols.json';
import './wiki.css';

const labels = {
  Control: 'Управляющие знаки',
  Spaces: 'Пробелы',
  Delimiters: 'Скобки и ограничители',
  Punctuation: 'Пунктуация',
  'Accents, quotes, and primes': 'Акценты и кавычки',
  Arithmetic: 'Арифметика',
  Relations: 'Отношения',
  'Set theory': 'Теория множеств',
  Calculus: 'Математический анализ',
  Logic: 'Логика',
  'Function and category theory': 'Функции и категории',
  'Game theory': 'Теория игр',
  'Number theory': 'Теория чисел',
  Algebra: 'Алгебра',
  Geometry: 'Геометрия',
  Astronomical: 'Астрономия',
  'Miscellaneous Technical': 'Технические знаки',
  Currency: 'Валюты',
  Miscellaneous: 'Прочие знаки',
  Miscellany: 'Прочие знаки',
  Music: 'Музыка',
  Shapes: 'Фигуры',
  'Arrows, harpoons, and tacks': 'Стрелки и направления',
  'Lowercase Greek': 'Греческие буквы',
  'Uppercase Greek': 'Греческие буквы',
  'Lowercase Cyrillic': 'Кириллица',
  'Uppercase Cyrillic': 'Кириллица',
  Hebrew: 'Иврит',
  'Double-struck': 'Ажурные буквы',
  'Miscellaneous letter-likes': 'Буквоподобные знаки',
  'Keyboard labels': 'Клавиши',
  Gender: 'Гендерные знаки',
  'Control pictures': 'Обозначения управляющих знаков',
  Objects: 'Предметы',
  Symbols: 'Знаки',
  'Travel & Places': 'Путешествия и места',
  'Smileys & Emotion': 'Лица и эмоции',
  'Food & Drink': 'Еда и напитки',
  'Animals & Nature': 'Животные и природа',
  'People & Body': 'Люди и жесты',
  Activities: 'Занятия и спорт',
  Flags: 'Флаги',
};
const pinned = {
  sym: [
    'alpha',
    'beta',
    'gamma',
    'delta',
    'epsilon',
    'pi',
    'sigma',
    'omega',
    'infinity',
    'integral',
    'sum',
    'product',
    'arrow.r',
    'arrow.l',
    'arrow.l.r',
    'arrow.r.double',
    'plus.minus',
    'times',
    'div',
    'eq.not',
    'approx',
    'in',
    'subset',
    'union',
    'forall',
    'exists',
    'nabla',
    'partial',
  ],
  emoji: [
    'face.grin',
    'heart',
    'sparkles',
    'fire',
    'rocket',
    'star',
    'bulb',
    'books',
    'pencil',
    'telescope',
    'leaf',
    'sun',
    'rainbow',
    'earth.europe',
    'cat',
    'apple.red',
  ],
};
const stripSelectors = (s) => s.replace(/[\uFE0E\uFE0F]/gu, '');
const unicode = (glyph) =>
  Array.from(glyph, (char) => 'U+' + char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(
    ' ',
  );
const items = {};
const families = {};
for (const mod of ['sym', 'emoji']) {
  const preferred = new Map(pinned[mod].map((name, i) => [name, i]));
  families[mod] = new Map();
  items[mod] = catalog[mod]
    .map((row) => {
      const code = mod + '.' + row.name,
        category = labels[row.category] || row.category;
      const points = unicode(row.glyph);
      const item = {
        ...row,
        code,
        category,
        points,
        search: [code, row.title || '', row.category, category, points].join(' ').toLowerCase(),
      };
      if (!families[mod].has(row.family)) families[mod].set(row.family, []);
      families[mod].get(row.family).push(item);
      return item;
    })
    .sort(
      (a, b) =>
        (preferred.get(a.name) ?? Infinity) - (preferred.get(b.name) ?? Infinity) ||
        a.name.localeCompare(b.name, 'en'),
    );
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}
function icon(glyph) {
  return createElement(glyph, { class: 'wiki-icon', 'aria-hidden': 'true' });
}
function button(label, className, action) {
  const element = node('button', className, label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}
function glyphFor(item) {
  return ['Управляющие знаки', 'Пробелы'].includes(item.category) ? '␣' : item.glyph;
}
function match(item, query) {
  if (!query) return true;
  if (item.glyph === query || stripSelectors(item.glyph) === stripSelectors(query)) return true;
  const terms = query.trim().replace(/^#/, '').toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length > 0 && terms.every((term) => item.search.includes(term));
}

export function createWiki(container, { onInsert, canInsert = () => true }) {
  const pageSize = 48;
  let mod = 'sym',
    category = '',
    selected = items.sym[0],
    matches = items.sym,
    page = 0;
  let copyTimer;
  const body = node('div', 'wiki-content');
  const head = node('header', 'wiki-head');
  head.append(
    node('h1', '', 'Справочник символов'),
    node('span', 'wiki-version', 'Typst ' + catalog.version),
  );
  const controls = node('div', 'wiki-controls');
  const modules = node('div', 'wiki-modules');
  modules.setAttribute('aria-label', 'Каталог');
  const tabs = {};
  for (const [key, label] of [
    ['sym', 'Символы'],
    ['emoji', 'Emoji'],
  ]) {
    const tab = button('', '', () => {
      if (mod === key) return;
      mod = key;
      category = '';
      page = 0;
      selected = null;
      search.value = '';
      populateCategories();
      filter();
    });
    tab.append(node('span', '', label), node('small', '', items[key].length.toLocaleString('ru-RU')));
    tabs[key] = tab;
    modules.append(tab);
  }
  const filters = node('div', 'wiki-filters');
  const field = node('label', 'wiki-search');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Имя, символ или U+…';
  search.setAttribute('aria-label', 'Найти символ');
  field.append(icon(Search), search);
  const categories = node('select', 'wiki-category');
  categories.setAttribute('aria-label', 'Категория символов');
  filters.append(field, categories);
  controls.append(modules, filters);
  const layout = node('div', 'wiki-layout'),
    results = node('section', 'wiki-results');
  const meta = node('div', 'wiki-counter');
  meta.setAttribute('role', 'status');
  const grid = node('div', 'wiki-grid');
  const pager = node('div', 'wiki-pager');
  const inspector = node('aside', 'wiki-inspector');
  inspector.setAttribute('aria-label', 'Выбранный символ');
  const closeInspector = () => {
    inspector.classList.remove('wiki-open');
    grid.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  results.append(meta, grid, pager);
  layout.append(results, inspector);
  body.append(head, controls, layout);
  container.replaceChildren(body);

  function populateCategories() {
    const all = new Option('Все категории', '');
    const names = [...new Set(items[mod].map((item) => item.category))].sort((a, b) =>
      a.localeCompare(b, 'ru'),
    );
    categories.replaceChildren(all, ...names.map((name) => new Option(name, name)));
  }
  function select(item, openInspector = false) {
    selected = item;
    for (const tile of grid.querySelectorAll('button'))
      tile.setAttribute('aria-pressed', String(tile.dataset.name === item.name));
    detail();
    if (openInspector) inspector.classList.add('wiki-open');
  }
  function detail() {
    clearTimeout(copyTimer);
    inspector.replaceChildren();
    inspector.hidden = !selected;
    if (!selected) return;
    const item = selected;
    const preview = node('div', 'wiki-specimen' + (mod === 'emoji' ? ' emoji' : ''));
    const largeGlyph = node('span', '', glyphFor(item));
    largeGlyph.setAttribute('aria-hidden', 'true');
    preview.append(largeGlyph);
    const close = button('', 'wiki-mobile-close', closeInspector);
    close.setAttribute('aria-label', 'Закрыть карточку');
    close.append(icon(X));
    preview.append(close);
    const info = node('div', 'wiki-details');
    const code = node('code', 'wiki-name', item.code);
    info.append(node('span', 'wiki-detail-category', item.category), code);
    if (item.title) info.append(node('span', 'wiki-title', item.title));
    info.append(node('span', 'wiki-points', item.points));
    if (item.deprecated) info.append(node('small', 'wiki-legacy', 'Устаревшее имя · ' + item.deprecated));
    const actions = node('div', 'wiki-actions');
    const insert = button('Вставить', 'wiki-insert', () => onInsert(item.code));
    insert.disabled = !canInsert();
    if (insert.disabled) insert.title = 'Откройте файл .typ для вставки';
    const copy = button('', 'wiki-copy', async () => {
      try {
        await navigator.clipboard.writeText('#' + item.code);
        copy.replaceChildren(icon(Check));
        copy.title = 'Скопировано';
        copyTimer = setTimeout(() => {
          copy.replaceChildren(icon(Copy));
          copy.title = 'Копировать код';
        }, 1300);
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        code.focus();
        copy.title = 'Имя выделено для копирования';
      }
    });
    copy.title = 'Копировать код';
    copy.setAttribute('aria-label', 'Копировать код');
    copy.append(icon(Copy));
    actions.append(insert, copy);
    info.append(actions);
    const variants = families[mod].get(item.family);
    if (variants.length > 1) {
      const area = node('section', 'wiki-variants');
      area.append(node('h3', '', 'Варианты'), node('span', 'wiki-variant-count', String(variants.length)));
      const list = node('div', 'wiki-variant-list');
      for (const alt of variants) {
        const choice = button(glyphFor(alt), 'wiki-variant', () => select(alt));
        choice.title = alt.code;
        choice.setAttribute('aria-label', alt.code);
        choice.setAttribute('aria-pressed', String(alt === item));
        list.append(choice);
      }
      area.append(list);
      info.append(area);
    }
    const link = node('a', 'wiki-ref', 'Документация Typst');
    link.href =
      'https://typst.app/docs/reference/symbols/' + mod + '/#symbol-' + encodeURIComponent(item.name);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.append(icon(ArrowUpRight));
    info.append(link);
    inspector.append(preview, info);
  }
  function render() {
    for (const key of Object.keys(tabs)) tabs[key].setAttribute('aria-pressed', String(key === mod));
    grid.replaceChildren();
    pager.replaceChildren();
    const total = matches.length,
      pages = Math.ceil(total / pageSize);
    const start = page * pageSize,
      visible = matches.slice(start, start + pageSize);
    meta.textContent = total
      ? (start + 1).toLocaleString('ru-RU') +
        '–' +
        (start + visible.length).toLocaleString('ru-RU') +
        ' из ' +
        total.toLocaleString('ru-RU')
      : 'Совпадений нет';
    grid.classList.toggle('wiki-emoji', mod === 'emoji');
    for (const item of visible) {
      const tile = button('', 'wiki-tile', () => select(item, true));
      tile.dataset.name = item.name;
      tile.title = item.code;
      tile.setAttribute('aria-label', item.code);
      const glyph = node('span', 'wiki-glyph', glyphFor(item));
      glyph.setAttribute('aria-hidden', 'true');
      tile.append(glyph, node('code', '', item.name));
      tile.setAttribute('aria-pressed', String(item === selected));
      grid.append(tile);
    }
    if (!total) {
      const clear = button('Сбросить фильтры', 'wiki-clear', () => {
        search.value = '';
        category = categories.value = '';
        filter();
        search.focus();
      });
      grid.append(clear);
    }
    if (pages > 1) {
      for (const [delta, title, glyph] of [
        [-1, 'Предыдущие символы', ChevronLeft],
        [1, 'Следующие символы', ChevronRight],
      ]) {
        const b = button('', 'wiki-pager-btn', () => {
          page += delta;
          render();
          results.scrollIntoView({ block: 'start' });
        });
        b.append(icon(glyph));
        b.setAttribute('aria-label', title);
        b.title = title;
        b.disabled = page + delta < 0 || page + delta >= pages;
        if (delta > 0) pager.append(node('span', '', `Страница ${page + 1} из ${pages}`));
        pager.append(b);
      }
    }
    detail();
  }
  function filter() {
    const q = search.value;
    page = 0;
    matches = items[mod].filter((item) => (!category || item.category === category) && match(item, q));
    if (!matches.includes(selected)) selected = matches[0];
    render();
  }
  search.addEventListener('input', filter);
  categories.addEventListener('change', () => {
    category = categories.value;
    filter();
  });
  container.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && inspector.classList.contains('wiki-open')) closeInspector();
  });
  populateCategories();
  filter();
  return {
    show() {
      container.hidden = false;
      inspector.classList.remove('wiki-open');
      detail();
    },
    hide() {
      container.hidden = true;
      inspector.classList.remove('wiki-open');
    },
  };
}
