import {
  createElement,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  Download,
  Ellipsis,
  File,
  FileInput,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image,
  ImagePlus,
  Keyboard,
  LayoutGrid,
  Omega,
  LoaderCircle,
  Maximize2,
  Minus,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  SquareCode,
  Star,
  X,
} from 'lucide';

const icons = {
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  Download,
  Ellipsis,
  File,
  FileInput,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image,
  ImagePlus,
  Keyboard,
  LayoutGrid,
  Omega,
  LoaderCircle,
  Maximize2,
  Minus,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  SquareCode,
  Star,
  X,
};

export const $ = (selector) => document.querySelector(selector);
export const base = (path) => path.split('/').pop();
export function el(tag, className = '', text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function icon(name, className = '') {
  return createElement(icons[name], { class: 'icon ' + className, 'aria-hidden': 'true' });
}
export function initIcons() {
  for (const node of document.querySelectorAll('[data-icon]')) {
    const name = node.dataset.icon.replace(/(^|-)([a-z0-9])/g, (_, dash, c) => c.toUpperCase());
    if (node.tagName === 'I') node.replaceWith(icon(name));
    else node.append(icon(name));
  }
}
export function button(text, className, action, glyph) {
  const node = el('button', className);
  node.type = 'button';
  if (glyph) node.append(icon(glyph));
  node.append(text);
  node.addEventListener('click', () => guard(action));
  return node;
}
let toastTimeout;
export function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    node.hidden = true;
  }, 5000);
}
export async function guard(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error.code !== 'cancelled' && error.name !== 'AbortError') {
      const field = $('#dialog[open] .form-error');
      if (field) field.textContent = error.message;
      else toast(error.message);
    }
  }
}
export async function api(route, body, query, signal) {
  const url = '/api/' + route + (query ? '?' + new URLSearchParams(query) : '');
  const options =
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const response = await fetch(url, { ...options, signal });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Object.assign(new Error(details.error || 'Ошибка локального сервера (' + response.status + ')'), {
      code: details.code,
      status: response.status,
    });
  }
  return route === 'pdf' ? response.blob() : response.json();
}
export const closeModal = () => $('#dialog').close();
export function modal(title) {
  const dialog = $('#dialog');
  const box = $('#dialog-body');
  box.replaceChildren();
  const head = el('div', 'modal-head');
  const h = el('h2', '', title);
  h.id = 'modal-title';
  dialog.setAttribute('aria-labelledby', h.id);
  const close = button('', 'icon-btn', closeModal, 'X');
  close.setAttribute('aria-label', 'Закрыть');
  head.append(h, close);
  box.append(head);
  if (!dialog.open) dialog.showModal();
  return box;
}
export function form(parent, { label, placeholder, initial = '', submit, accept }) {
  const node = el('form', 'dialog-form');
  const input = el('input');
  input.id = 'dialog-input';
  input.placeholder = placeholder;
  input.value = initial;
  input.required = true;
  input.autocomplete = 'off';
  input.spellcheck = false;
  const caption = el('label', '', label);
  caption.htmlFor = input.id;
  const actions = el('div', 'button-row');
  const primary = el('button', 'primary-btn', submit);
  primary.type = 'submit';
  actions.append(primary);
  const error = el('div', 'form-error');
  error.setAttribute('role', 'alert');
  node.append(caption, input, actions, error);
  parent.append(node);
  node.addEventListener('submit', (event) => {
    event.preventDefault();
    guard(async () => {
      primary.disabled = true;
      try {
        await accept(input.value);
      } finally {
        primary.disabled = false;
      }
    });
  });
  input.focus();
  return actions;
}

export function popup(anchor, actions) {
  const menu = $('#menu');
  menu.replaceChildren();
  for (const [label, glyph, action, disabled] of actions) {
    const item = button(
      label,
      '',
      () => {
        menu.hidden = true;
        return action();
      },
      glyph,
    );
    item.disabled = Boolean(disabled);
    menu.append(item);
  }
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  menu.style.top = Math.min(innerHeight - menu.offsetHeight - 8, rect.bottom + 5) + 'px';
  menu.style.left =
    Math.max(6, Math.min(innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + 'px';
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('#menu,[data-action="source-menu"]')) $('#menu').hidden = true;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') $('#menu').hidden = true;
});
$('#dialog').addEventListener('click', (event) => {
  if (event.target === $('#dialog')) closeModal();
});
