// Regenerate with "node scripts/sync-symbols.mjs". Add --check to compare
// the checked-in catalogue with both pinned data and the current Typst docs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
const out = new URL('../src/data/symbols.json', import.meta.url);
const version = '0.15.1';
const codex = 'ed6d7a8e8cec7cca53d75656412aa32a43f1111a'; // codex 0.3.0 in Typst v0.15.1 Cargo.lock
const source = 'https://raw.githubusercontent.com/typst/codex/' + codex + '/src/modules/';
const unicode = 'https://www.unicode.org/Public/17.0.0/emoji/emoji-test.txt';
const hashes = {
  sym: '6ee467d9939acb5c7d0a3eba30c9f640d157529cbf57df752367deb343e0fc16',
  emoji: '8691ca68e09b6fedca61e00e824648e79f7502772eefe7af367e404e26161489',
  unicode: '1d8a944f88d7952f7ef7c5167fef3c67995bcae24543949710231b03a201acda',
};

function download(url, hash) {
  const data = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '60', url], {
    maxBuffer: 8 * 1024 * 1024,
  });
  if (hash) assert.equal(createHash('sha256').update(data).digest('hex'), hash, 'SHA-256: ' + url);
  return data.toString('utf8');
}
const stripVariation = (text) => text.replace(/[\uFE0E\uFE0F]/gu, '');
function emojiInfo(text) {
  const groups = new Map();
  let group;
  for (const line of text.split('\n')) {
    if (line.startsWith('# group: ')) group = line.slice(9);
    const match = /^([\dA-F ]+?)\s*;\s*fully-qualified\s*#\s*\S+\s+E[\d.]+\s+(.+)$/.exec(line);
    if (!match) continue;
    const glyph = String.fromCodePoint(
      ...match[1]
        .trim()
        .split(/\s+/)
        .map((code) => parseInt(code, 16)),
    );
    groups.set(stripVariation(glyph), [group, match[2]]);
  }
  return groups;
}

function readModule(text, mod, unicodeEmoji) {
  const entries = [];
  let section = 'Miscellaneous',
    namespace = '',
    family,
    deprecated;
  for (const raw of text.split('\n')) {
    const header = /^\/\/ ([\w ,\-]+)\.$/.exec(raw);
    if (header && !header[1].startsWith('from ')) section = header[1];
    const line = raw.split('//')[0].trim();
    if (!line) continue;
    if (line.startsWith('@deprecated:')) {
      deprecated = line.slice(13).trim();
      continue;
    }
    if (line === '}') {
      namespace = '';
      continue;
    }
    const [token, payload] = line.split(/\s+/);
    if (payload === '{') {
      namespace = token + '.';
      continue;
    }
    const variant = token.startsWith('.');
    if (!variant) family = namespace + token;
    if (!payload) {
      deprecated = undefined;
      continue;
    }
    const name = family + (variant ? token : '');
    const glyph = payload
      .replace(/\\u\{(\w+)\}/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replaceAll('\\vs{text}', '\uFE0E')
      .replaceAll('\\vs{emoji}', '\uFE0F')
      .replaceAll('\\vs{1}', '\uFE00');
    assert.ok(!/\\(?:vs|u)\{/.test(glyph), 'Unknown escape: ' + payload);
    let category, title;
    if (mod === 'emoji') {
      [category, title] = unicodeEmoji.get(stripVariation(glyph)) ?? ['Symbols', ''];
    } else {
      category = namespace === 'control.' ? 'Control pictures' : namespace === 'gender.' ? 'Gender' : section;
    }
    const entry = { name, glyph, category, family };
    if (title) entry.title = title;
    if (deprecated) entry.deprecated = deprecated;
    entries.push(entry);
    deprecated = undefined;
  }
  return entries;
}

function checkWebsite(mod, entries) {
  const url = 'https://typst.app/docs/reference/symbols/' + mod + '/';
  const markup = download(url);
  const docs = new Map();
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  for (const row of markup.matchAll(/<li\s+id="symbol-[^"]*"\s+((?:[^">]|"[^"]*")*)>/gi)) {
    const name = /data-codex-name="([^"]+)"/.exec(row[1])?.[1];
    const encoded = /data-value="([^"]*)"/.exec(row[1])?.[1];
    if (!name || encoded == null) continue;
    const glyph = encoded.replace(/&(amp|lt|gt|quot|apos);/g, (_, key) => entities[key]);
    assert.ok(!docs.has(name), 'Duplicate on website: ' + name);
    docs.set(name, glyph);
  }
  assert.equal(docs.size, entries.length, url);
  for (const { name, glyph } of entries) assert.equal(docs.get(name), glyph, mod + '.' + name);
  console.log(`${url} — ${entries.length} names and character sequences matched.`);
}

const pinned = JSON.parse(await readFile(new URL('../tools/releases.json', import.meta.url), 'utf8'));
assert.equal(pinned.typst.version, version, 'Update the catalogue pins along with Typst.');
const unicodeEmoji = emojiInfo(download(unicode, hashes.unicode));
const data = { version, codex: '0.3.0', unicode: '17.0', sym: [], emoji: [] };
for (const mod of ['sym', 'emoji'])
  data[mod] = readModule(download(source + mod + '.txt', hashes[mod]), mod, unicodeEmoji);
const serialized = JSON.stringify(data) + '\n';
if (process.argv.includes('--check')) {
  assert.equal(await readFile(out, 'utf8'), serialized, 'Local catalogue differs from its upstream sources.');
  for (const mod of ['sym', 'emoji']) checkWebsite(mod, data[mod]);
} else {
  await writeFile(out, serialized);
  console.log(`Generated ${data.sym.length} symbols and ${data.emoji.length} emoji for Typst ${version}.`);
}
