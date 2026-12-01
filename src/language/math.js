import { EditorSelection, Prec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorView, keymap } from '@codemirror/view';

// A dollar can open a formula, close one, or be literal. Use the Typst tree
// so an equation in a string, comment or raw example never acts as a pair.
function dollarAction(state, pos) {
  const line = state.doc.lineAt(pos);
  const prefix = line.text.slice(0, pos - line.from);
  if ((prefix.match(/\\+$/)?.[0].length || 0) % 2) return 'literal';

  const tree = ensureSyntaxTree(state, pos, 20) || syntaxTree(state);
  for (let node = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === 'LineComment' || node.name === 'Shebang') return 'literal';
    if (node.name === 'BlockComment' && (pos < node.to || state.sliceDoc(node.to - 2, node.to) !== '*/')) {
      return 'literal';
    }
    if (['Raw', 'Str'].includes(node.name) && pos < node.to) return 'literal';
    if (node.name === 'Error' && state.sliceDoc(node.from, node.from + 1) === '`') return 'literal';
    if (node.name === 'ContentBlock' && pos < node.to) break;
    if (node.name === 'Equation' && pos > node.from) {
      const end = node.lastChild;
      if (end?.name === 'Dollar' && pos === end.from) return 'skip';
      if (end?.name !== 'Dollar' || pos < end.from) return 'literal';
    }
  }
  return 'pair';
}

const input = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  if (text !== '$' || state.readOnly || view.compositionStarted) return false;
  if (from !== state.selection.main.from || to !== state.selection.main.to) return false;
  const actions = state.selection.ranges.map((range) => dollarAction(state, range.from));
  if (actions.every((action) => action === 'literal')) return false;

  let index = 0;
  const changes = state.changeByRange((range) => {
    const action = actions[index++];
    if (action === 'skip' && range.empty) return { range: EditorSelection.cursor(range.head + 1) };
    if (action !== 'pair') {
      return {
        changes: { from: range.from, to: range.to, insert: '$' },
        range: EditorSelection.cursor(range.from + 1),
      };
    }
    if (range.empty)
      return { changes: { from: range.head, insert: '$$' }, range: EditorSelection.cursor(range.head + 1) };
    return {
      changes: [
        { from: range.from, insert: '$' },
        { from: range.to, insert: '$' },
      ],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
    };
  });
  view.dispatch(changes, {
    userEvent: 'input.type',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  return true;
});

function emptyPairCommand(expand) {
  return (view) => {
    const { state } = view;
    if (
      state.readOnly ||
      !state.selection.ranges.every(
        (range) =>
          range.empty &&
          range.head > 0 &&
          state.sliceDoc(range.head - 1, range.head + 1) === '$$' &&
          dollarAction(state, range.head) === 'skip',
      )
    )
      return false;
    const changes = state.changeByRange(({ head }) => {
      if (!expand)
        return { changes: { from: head - 1, to: head + 1 }, range: EditorSelection.cursor(head - 1) };
      const base = state.doc.lineAt(head).text.match(/^[\t ]*/)[0];
      const inner = base + '\t';
      return {
        changes: { from: head, insert: `\n${inner}\n${base}` },
        range: EditorSelection.cursor(head + 1 + inner.length),
      };
    });
    view.dispatch(changes, {
      userEvent: expand ? 'input' : 'delete.backward',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    return true;
  };
}

export const mathEditing = [
  input,
  Prec.highest(
    keymap.of([
      { key: 'Enter', run: emptyPairCommand(true) },
      { key: 'Backspace', run: emptyPairCommand(false) },
    ]),
  ),
];
