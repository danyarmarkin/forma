import { api, button, el, icon } from './ui.js';
import './gallery.css';

export function createGallery(container, { getProject, open, choose, create }) {
  const title = el('h1', '', 'Галерея проектов');
  const top = el('div', 'gallery-head');
  const actions = el('div', 'gallery-actions');
  actions.append(
    button('Открыть папку', 'secondary-btn', choose, 'FolderOpen'),
    button('Новый проект', 'primary-btn', create, 'Plus'),
  );
  top.append(title, actions);
  const toolbar = el('div', 'gallery-toolbar');
  const search = el('label', 'gallery-search');
  const query = el('input');
  query.type = 'search';
  query.placeholder = 'Найти проект по имени или пути';
  query.setAttribute('aria-label', 'Поиск проектов');
  search.append(icon('Search'), query);
  const sort = el('select', 'gallery-sort');
  sort.setAttribute('aria-label', 'Сортировка проектов');
  for (const [value, label] of [
    ['recent', 'Сначала недавние'],
    ['name', 'По названию'],
  ]) {
    const option = el('option', '', label);
    option.value = value;
    sort.append(option);
  }
  toolbar.append(search, sort);
  const cards = el('div', 'gallery-cards');
  const region = el('div', 'gallery-content');
  region.append(top, toolbar, cards);
  container.append(region);
  let items = [],
    sequence = 0;

  function card(item) {
    const tile = button('', 'project-card', () => open(item.root));
    tile.setAttribute('aria-label', 'Открыть проект ' + item.name);
    tile.disabled = !item.available;
    tile.title = item.root;
    const cover = el('div', 'project-cover');
    const page = el('div', 'project-paper');
    if (item.cover) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = item.cover;
      img.addEventListener('error', () => img.replaceWith(icon('FileText')));
      page.append(img);
    } else {
      page.classList.add('paper-fallback');
      page.append(icon('FileText'), el('strong', '', item.name));
    }
    cover.append(page);
    const info = el('div', 'project-details');
    const name = el('div', 'card-name');
    name.append(icon('Folder'), el('strong', '', item.name));
    const label = !item.available
      ? 'Папка недоступна'
      : item.root === getProject()?.root
        ? 'Открыт'
        : item.example
          ? 'Пример'
          : '';
    if (label) name.append(el('span', 'project-badge', label));
    const root = el('div', 'project-path', item.root);
    info.append(name, root);
    tile.append(cover, info);
    return tile;
  }

  function render() {
    const needle = query.value.toLocaleLowerCase().trim();
    const rows = items.filter((item) => item.root.toLocaleLowerCase().includes(needle));
    if (sort.value === 'name') rows.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
    cards.replaceChildren(...rows.map(card));
    if (!rows.length)
      cards.append(
        el(
          'p',
          'gallery-empty',
          needle ? 'Проектов по этому запросу нет.' : 'Откройте папку или создайте первый проект.',
        ),
      );
  }

  query.addEventListener('input', render);
  sort.addEventListener('change', render);
  return {
    async show() {
      const request = ++sequence;
      cards.setAttribute('aria-busy', 'true');
      try {
        const updated = await api('gallery');
        if (sequence !== request) return;
        items = updated;
        render();
      } finally {
        if (sequence === request) cards.removeAttribute('aria-busy');
      }
    },
  };
}
