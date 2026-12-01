import { snippetCompletion } from '@codemirror/autocomplete';
import { EditorSelection } from '@codemirror/state';
import { ensureSyntaxTree, HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { hoverTooltip } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import {
  typstBuiltinSignatures,
  typstCompletionSource,
  typstLezerFoldService,
  typstLezerIndentService,
  typstLezerListKeymap,
  typstTags,
  typst_lezer,
} from 'codemirror-lang-typst/lezer';

const highlight = HighlightStyle.define([
  { tag: tags.comment, color: '#728077', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.bool, tags.atom], color: '#92528a' },
  { tag: [tags.function(tags.variableName), typstTags.interpolated], color: '#5d53a4' },
  { tag: [tags.string, tags.link], color: '#197167' },
  { tag: [tags.number, tags.escape, typstTags.mathDelimiter], color: '#af5b35' },
  { tag: tags.heading, color: '#34445e', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.monospace, color: '#865565' },
  { tag: [tags.propertyName, typstTags.listMarker], color: '#735598' },
  { tag: [tags.punctuation, tags.operator], color: '#737481' },
]);

const descriptions = {
  page: 'Размер страницы, поля, колонтитулы и нумерация.',
  text: 'Шрифт, кегль и другие параметры текста.',
  par: 'Отступы и выравнивание абзацев.',
  image: 'Вставляет изображение из файла проекта.',
  figure: 'Оформляет иллюстрацию или таблицу с подписью.',
  table: 'Размещает данные в строках и столбцах таблицы.',
  grid: 'Размещает содержимое по ячейкам сетки.',
  block: 'Создаёт отдельный блок содержимого.',
  heading: 'Создаёт заголовок указанного уровня.',
  outline: 'Создаёт оглавление документа.',
  align: 'Задаёт выравнивание содержимого.',
  equation: 'Оформляет математическую формулу.',
  rgb: 'Создаёт цвет RGB из компонентов или шестнадцатеричной записи.',
  link: 'Вставляет ссылку на адрес или место в документе.',
};

function signature(name) {
  if (!Object.hasOwn(typstBuiltinSignatures, name)) return '';
  const params = typstBuiltinSignatures[name].map(([label, flags]) => {
    if (flags & 4) return `..${label}`;
    return flags & 2 ? `${label}:` : label;
  });
  return `${name}(${params.join(', ')})`;
}

function signatureCard(name) {
  const dom = document.createElement('div');
  dom.className = 'typst-signature';
  const code = document.createElement('code');
  code.textContent = signature(name);
  dom.append(code);
  if (Object.hasOwn(descriptions, name)) {
    const description = document.createElement('div');
    description.textContent = descriptions[name];
    dom.append(description);
  }
  return dom;
}

const localized = new WeakMap();
function localize(option) {
  if (localized.has(option)) return localized.get(option);
  const fallback = {
    function: 'функция',
    variable: 'переменная',
    constant: 'константа',
    namespace: 'модуль',
    type: 'тип',
    keyword: 'ключевое слово',
    property: 'свойство',
    text: 'текст',
    enum: 'значение',
    class: 'тип',
  };
  let detail = fallback[option.type] || 'Typst';
  const original = option.detail || '';
  if (original.startsWith('parameter')) detail = original.replace(/^parameter/, 'параметр');
  if (original.startsWith('Local function')) detail = original.replace('Local function', 'функция');
  if (original === 'Document label') detail = 'метка документа';
  if (original.includes('element')) detail = 'элемент';
  const result = { ...option, detail };
  if (
    (option.type === 'function' || option.type === 'type') &&
    !original.startsWith('Local') &&
    Object.hasOwn(typstBuiltinSignatures, option.label)
  ) {
    result.info = () => signatureCard(option.label);
  }
  localized.set(option, result);
  return result;
}

const snippets = [
  snippetCompletion('figure(\n\timage("${файл}", width: ${100%}),\n\tcaption: [${Подпись}],\n)', {
    label: 'figure',
    displayLabel: 'figure · иллюстрация',
    type: 'snippet',
    detail: 'шаблон',
  }),
  snippetCompletion(
    'table(\n\tcolumns: ${2},\n\ttable.header([${Столбец 1}], [${Столбец 2}]),\n\t[${Значение}], [${Значение 2}],\n)',
    { label: 'table', displayLabel: 'table · таблица', type: 'snippet', detail: 'шаблон' },
  ),
  snippetCompletion('let ${имя}(${аргумент}) = [${Содержимое}]', {
    label: 'let',
    displayLabel: 'let · функция',
    type: 'snippet',
    detail: 'шаблон',
  }),
  snippetCompletion('set page(paper: "${a4}", margin: ${2cm})', {
    label: 'set',
    displayLabel: 'set · страница',
    type: 'snippet',
    detail: 'шаблон',
  }),
  snippetCompletion('include "${файл.typ}"', {
    label: 'include',
    type: 'keyword',
    detail: 'вставить документ',
  }),
  snippetCompletion('import "${модуль.typ}": ${*}', {
    label: 'import',
    type: 'keyword',
    detail: 'импортировать модуль',
  }),
  snippetCompletion('show ${heading}: ${it} => [${Содержимое}]', {
    label: 'show',
    type: 'keyword',
    detail: 'правило оформления',
  }),
];

function relativePath(from, to) {
  const directory = from.split('/').slice(0, -1);
  const target = to.split('/');
  while (directory.length && target.length && directory[0] === target[0]) {
    directory.shift();
    target.shift();
  }
  return [...directory.map(() => '..'), ...target].join('/');
}

function completePath(context, path, getPaths) {
  if (context.tokenBefore(['Raw', 'LineComment', 'BlockComment'])) return null;
  const before = context.state.sliceDoc(Math.max(0, context.pos - 2048), context.pos);
  const match =
    /(?:\b(include|import)\s+|\b(image|read|csv|json|yaml|toml|xml|bibliography)\s*\(\s*)"([^"\n]*)$/u.exec(
      before,
    );
  if (!match) return null;
  const absolute = match[3].startsWith('/');
  const files = (getPaths?.() || []).filter((file) => {
    if (file === path || file.endsWith('/')) return false;
    if (match[1]) return /\.typ$/i.test(file);
    if (match[2] === 'image') return /\.(?:png|jpe?g|svg|gif|webp|pdf|svgz)$/i.test(file);
    return true;
  });
  return {
    from: context.pos - match[3].length,
    options: files.map((file) => {
      let target = absolute ? `/${file}` : relativePath(path, file);
      if (match[3].startsWith('./') && !target.startsWith('../')) target = `./${target}`;
      return {
        label: target,
        apply: JSON.stringify(target).slice(1, -1),
        type: 'text',
        detail: 'файл проекта',
      };
    }),
  };
}

export function completionSource(path, options) {
  return (context) => {
    const paths = completePath(context, path, options.getPaths);
    if (paths) return paths;
    const result = typstCompletionSource(context);
    const command = context.matchBefore(/#[\p{ID_Continue}-]*$/u);
    if (command && !context.tokenBefore(['LineComment', 'BlockComment', 'Raw', 'Str'])) {
      const from = command.from + 1;
      if (result && result.from !== from) return { ...result, options: result.options.map(localize) };
      const entries = result?.options.map(localize) ?? [];
      const names = new Set(entries.map((entry) => entry.label));
      for (const symbol of options.getSymbols?.() || []) {
        if (!names.has(symbol)) entries.push({ label: symbol, type: 'variable', detail: 'из проекта' });
      }
      return { from, options: [...entries, ...snippets], validFor: /^[\p{ID_Continue}-]*$/u };
    }
    return result && { ...result, options: result.options.map(localize) };
  };
}

const signaturesOnHover = hoverTooltip(
  (view, pos, side) => {
    const node = syntaxTree(view.state).resolveInner(pos, side);
    if (!['Ident', 'MathIdent'].includes(node.name)) return null;
    if (!['FuncCall', 'MathCall', 'SetRule', 'ShowRule'].includes(node.parent?.name)) return null;
    const name = view.state.sliceDoc(node.from, node.to);
    if (!Object.hasOwn(typstBuiltinSignatures, name)) return null;
    return { pos: node.from, end: node.to, above: true, create: () => ({ dom: signatureCard(name) }) };
  },
  { hoverTime: 450 },
);

export function insertSymbolAtSelections(state, code) {
  const name = code.replace(/^#/, '');
  // Parsing the candidate also handles incomplete expressions, e.g. "#let x = "
  // where the empty right-hand side has no code node in the original tree.
  const candidate = state.update(state.replaceSelection(name));
  const tree = ensureSyntaxTree(candidate.state, candidate.state.selection.ranges.at(-1).to, 40) || syntaxTree(candidate.state);
  return state.changeByRange(range => {
    const from = candidate.changes.mapPos(range.from, -1);
    const token = tree.resolveInner(from + 1, -1);
    const inCode = token.name === 'Ident' && token.from === from;
    const next = state.sliceDoc(range.to, range.to + 2);
    const continuesIdentifier = /^[\p{ID_Continue}-]|^\.[\p{ID_Start}_]/u.test(next);
    let insert = inCode ? name : '#' + name;
    if (!inCode && continuesIdentifier && !['Str', 'Raw', 'LineComment', 'BlockComment'].includes(token.name)) {
      insert = `#(${name})`;
    }
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
  });
}

// The compiler supplies the diagnostic ranges. Keep the parser and the editing
// services separate so a second linter can't clear errors received from Typst.
export const typstLanguage = [
  typst_lezer().language,
  typstLezerFoldService,
  typstLezerIndentService,
  typstLezerListKeymap,
  syntaxHighlighting(highlight),
  signaturesOnHover,
];
