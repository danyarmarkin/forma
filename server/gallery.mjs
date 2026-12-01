import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readRecent, stateDir } from './projects.mjs';

const coverDir = path.join(stateDir, 'covers');
const keyFor = (root) => createHash('sha256').update(root).digest('hex');
export const coverPath = (key) => path.join(coverDir, key + '.svg');

// Cache the already rendered first page. Gallery browsing never starts the compiler.
export async function cacheCover(root, page) {
  const name = coverPath(keyFor(root));
  const temp = name + '.' + randomUUID();
  try {
    if ((await fs.stat(page)).size > 3 * 1024 * 1024) {
      await fs.rm(name, { force: true });
      return;
    }
    await fs.mkdir(coverDir, { recursive: true, mode: 0o700 });
    await fs.copyFile(page, temp);
    await fs.rename(temp, name);
  } catch {
    // Lack of space or a read-only cache must not invalidate a successful build.
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export async function listGallery(example) {
  const roots = new Set([...(await readRecent()), example]);
  const cards = [];
  for (const root of roots) {
    const key = keyFor(root);
    const [folder, cover] = await Promise.all([
      fs.stat(root).catch(() => null),
      fs.stat(coverPath(key)).catch(() => null),
    ]);
    cards.push({
      root,
      name: path.basename(root) || root,
      available: Boolean(folder?.isDirectory()),
      example: root === example,
      cover: cover ? '/api/covers/' + key + '.svg?v=' + Math.trunc(cover.mtimeMs) : null,
    });
  }
  return cards;
}
