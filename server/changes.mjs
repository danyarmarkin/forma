import { watch } from 'node:fs';
import path from 'node:path';

const subscriptions = new Map();
const ignored = new Set(['.git', '.hg', '.svn', '.DS_Store', 'node_modules']);
let sequence = 0;

// One native recursive watcher per recently used project, shared by all tabs.
// History lets a slow or suspended tab catch up without retaining open requests.
function subscribe(project) {
  let state = subscriptions.get(project.id);
  if (!state) {
    state = { generation: ++sequence, floor: sequence, events: [], pending: new Set(), full: false };
    subscriptions.set(project.id, state);
  }
  clearTimeout(state.expiry);
  state.expiry = setTimeout(() => {
    state.watcher?.close();
    clearTimeout(state.timer);
    subscriptions.delete(project.id);
  }, 120_000).unref();

  if (!state.watcher && !(state.retryAfter > Date.now())) {
    try {
      state.watcher = watch(project.root, { recursive: true, persistent: false }, (_kind, name) => {
        const relative = typeof name === 'string' ? name.split(path.sep).join('/') : '';
        if (relative.split('/').some(part => ignored.has(part) || part.startsWith('.typst-studio-'))) return;
        record(state, relative);
      });
      state.watcher.once('error', () => {
        state.watcher?.close();
        state.watcher = null;
        state.retryAfter = Date.now() + 30_000;
        record(state, '');
      });
      if (state.retryAfter) record(state, '');
      state.retryAfter = 0;
    } catch {
      state.retryAfter = Date.now() + 30_000;
    }
  }
  return state;
}

function record(state, name) {
  if (!name || state.pending.size >= 256) state.full = true;
  if (!state.full) state.pending.add(name);
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    state.generation = ++sequence;
    state.events.push({ generation: state.generation, paths: state.full ? null : [...state.pending] });
    state.pending.clear();
    state.full = false;
    if (state.events.length > 64) state.floor = state.events.shift().generation;
  }, 80).unref();
}

export function changes(project, since) {
  const state = subscribe(project);
  const { generation, floor, events } = state;
  const watching = Boolean(state.watcher);
  if (since == null || Number(since) === generation) return { generation, changed: false, paths: [], watching };
  const cursor = Number(since);
  let paths = [];
  if (Number.isSafeInteger(cursor) && cursor >= floor && cursor < generation) {
    const delta = events.filter(event => event.generation > cursor);
    if (delta.every(event => event.paths)) paths = [...new Set(delta.flatMap(event => event.paths))];
  }
  return { generation, changed: true, paths, watching };
}
