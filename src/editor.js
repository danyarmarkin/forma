import { EditorState, Prec } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  insertTab,
} from '@codemirror/commands';
import { bracketMatching, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language';
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  nextSnippetField,
  prevSnippetField,
  startCompletion,
} from '@codemirror/autocomplete';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { setDiagnostics as lintDiagnostics } from '@codemirror/lint';
import { completionSource, insertSymbolAtSelections, typstLanguage } from './language/typst.js';
import { mathEditing } from './language/math.js';
import './editor.css';

const phrases = EditorState.phrases.of({
  Find: 'Найти',
  Replace: 'Заменить на',
  next: 'Далее',
  previous: 'Назад',
  all: 'Все',
  'match case': 'Регистр',
  regexp: 'Рег. выражение',
  'by word': 'Слово целиком',
  replace: 'Заменить',
  'replace all': 'Заменить все',
  close: 'Закрыть',
  'Go to line': 'Перейти к строке',
  go: 'Перейти',
  Completions: 'Подсказки',
  Diagnostics: 'Сообщения компилятора',
  'No diagnostics': 'Нет сообщений',
  'current match': 'Текущее совпадение',
  'on line': 'в строке',
  'replaced match on line $': 'Заменено совпадение в строке $',
  'replaced $ matches': 'Заменено совпадений: $',
  'Folded lines': 'Свёрнутые строки',
  'Unfolded lines': 'Раскрытые строки',
});

function positionAt(doc, line, column) {
  const row = doc.line(Math.min(doc.lines, Math.max(1, Math.trunc(Number(line)) || 1)));
  return row.from + Math.min(row.length, Math.max(0, Math.trunc(Number(column) || 1) - 1));
}

function isImage(file) {
  return file.type.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|svg|svgz)$/i.test(file.name);
}

export function createEditor(parent, options = {}) {
  const files = new Map();
  let current = null;

  function notifyCursor(state) {
    const pos = state.selection.main.head;
    const line = state.doc.lineAt(pos);
    options.onCursor?.({ line: line.number, column: pos - line.from + 1 });
  }

  function handleImages(event, view) {
    if (!current || !options.onImages) return false;
    const transfer = event.dataTransfer || event.clipboardData;
    if (!transfer) return false;
    const images = Array.from(transfer.files).filter(isImage);
    if (!images.length) return false;
    event.preventDefault();
    if (event.type === 'drop') {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos !== null) view.dispatch({ selection: { anchor: pos } });
    }
    options.onImages(images, current);
    return true;
  }

  function makeState(path, text) {
    const typst = /\.typ$/i.test(path);
    return EditorState.create({
      doc: text,
      extensions: [
        phrases,
        history(),
        lineNumbers(),
        highlightActiveLineGutter(),
        drawSelection(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        highlightSpecialChars(),
        rectangularSelection(),
        bracketMatching(),
        indentOnInput(),
        indentUnit.of('  '),
        EditorState.tabSize.of(2),
        EditorState.allowMultipleSelections.of(true),
        EditorView.lineWrapping,
        search({ top: true }),
        EditorView.editorAttributes.of({ class: 'typst-source' }),
        EditorView.contentAttributes.of({
          'aria-label': `Исходный текст ${path || ''}`,
          spellcheck: 'false',
          autocapitalize: 'off',
          autocomplete: 'off',
          autocorrect: 'off',
        }),
        path ? [] : [EditorState.readOnly.of(true), EditorView.editable.of(false)],
        typst
          ? [
              typstLanguage,
              mathEditing,
              closeBrackets(),
              autocompletion({
                override: [completionSource(path, options)],
                maxRenderedOptions: 28,
                activateOnTypingDelay: 90,
                defaultKeymap: false,
              }),
            ]
          : [],
        Prec.high(
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                options.onSave?.();
                return true;
              },
            },
            {
              key: 'Tab',
              run: (view) => {
                if (acceptCompletion(view) || nextSnippetField(view)) return true;
                if (!view.state.selection.main.empty) return indentMore(view);
                return insertTab(view);
              },
            },
            { key: 'Shift-Tab', run: (view) => prevSnippetField(view) || indentLess(view) },
            ...completionKeymap,
          ]),
        ),
        keymap.of([
          ...closeBracketsKeymap,
          ...searchKeymap,
          ...foldKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.domEventHandlers({ paste: handleImages, drop: handleImages }),
        EditorView.updateListener.of((update) => {
          if (current && update.docChanged) options.onChange?.(current, update.state.doc.toString());
          if (update.selectionSet || update.docChanged) notifyCursor(update.state);
        }),
      ],
    });
  }

  const view = new EditorView({ parent, state: makeState('', '') });

  function leaveFile(keepState = false) {
    // Cancel debounced queries while their completion field still belongs to
    // this view. The next document can have a different set of extensions.
    closeCompletion(view);
    if (keepState && current) files.set(current, { state: view.state, scroll: view.scrollSnapshot() });
    current = null;
  }

  function open(path, text) {
    if (path === current && (text === undefined || view.state.doc.toString() === text)) return;
    leaveFile(true);
    const existing = files.get(path);
    const reuse = existing && (text === undefined || existing.state.doc.toString() === text);
    current = path;
    view.setState(reuse ? existing.state : makeState(path, text ?? ''));
    if (reuse) view.dispatch({ effects: existing.scroll });
    notifyCursor(view.state);
  }

  function insert(text, path = current) {
    if (!path) return;
    if (path === current) {
      view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' });
      view.focus();
      return;
    }
    const saved = files.get(path);
    if (!saved) return;
    const tr = saved.state.update(saved.state.replaceSelection(text), { userEvent: 'input' });
    files.set(path, { state: tr.state, scroll: saved.scroll.map(tr.changes) });
    options.onChange?.(path, tr.state.doc.toString());
  }

  function reset() {
    leaveFile();
    files.clear();
    view.setState(makeState('', ''));
    notifyCursor(view.state);
  }

  return {
    open,
    reset,
    insert,
    insertSymbol(code) {
      if (!current) return;
      if (!/\.typ$/i.test(current)) return insert(code);
      view.dispatch(insertSymbolAtSelections(view.state, code), { userEvent: 'input', scrollIntoView: true });
      view.focus();
    },
    close(path) {
      if (path === current) {
        leaveFile();
        view.setState(makeState('', ''));
        notifyCursor(view.state);
      }
      files.delete(path);
    },
    getValue: () => view.state.doc.toString(),
    focus: () => view.focus(),
    search: () => openSearchPanel(view),
    complete: () => {
      view.focus();
      return startCompletion(view);
    },
    goTo(line, column = 1) {
      const anchor = positionAt(view.state.doc, line, column);
      view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
      view.focus();
    },
    setDiagnostics(items = []) {
      const doc = view.state.doc;
      const diagnostics = items
        .filter((item) => item.line > 0)
        .map((item) => {
          const from = positionAt(doc, item.line, item.column);
          const to = item.endColumn ? positionAt(doc, item.endLine || item.line, item.endColumn) : from + 1;
          return {
            from,
            to: Math.min(doc.length, Math.max(from, to)),
            severity: item.severity === 'warning' ? 'warning' : 'error',
            message: item.message,
            source: 'Typst',
          };
        });
      view.dispatch(lintDiagnostics(view.state, diagnostics));
    },
    destroy() {
      leaveFile();
      files.clear();
      view.destroy();
    },
  };
}
