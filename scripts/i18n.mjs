// Translation chores. Every resource keeps its text in resources/<name>/locales/<code>.json, with
// English (en.json) as the source.
//
//   pnpm i18n check            every language against English: missing, extra or broken lines
//   pnpm i18n check --strict   the same, but missing lines count as errors too (CI, releases)
//   pnpm i18n todo <code>      what's left to translate in one language (missing, or still English)
//   pnpm i18n add <code>       start a new language: copies English into <code>.json everywhere
//   pnpm i18n index            rewrites each locales/index.ts so it loads every <code>.json
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const resourcesDir = path.join(root, 'resources');
const [cmd = 'check', ...rest] = process.argv.slice(2);
const strict = rest.includes('--strict');

const folders = () => fs.readdirSync(resourcesDir)
  .map((name) => ({ name, dir: path.join(resourcesDir, name, 'locales') }))
  .filter((r) => fs.existsSync(path.join(r.dir, 'en.json')));

const codesIn = (dir) => fs.readdirSync(dir).filter((f) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?\.json$/.test(f)).map((f) => f.slice(0, -5))
  .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));

function read(file) {
  const text = fs.readFileSync(file, 'utf8');
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`${path.relative(root, file)} is not valid JSON: ${e.message}`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${path.relative(root, file)} should be one object of "key": "text" pairs`);
  for (const [k, v] of Object.entries(data)) if (typeof v !== 'string') throw new Error(`${path.relative(root, file)}: "${k}" should be text`);
  return data;
}

// The same rules as the SDK's formatMessage: {name} and {name, plural, one {...} other {...}}.
function slots(text) {
  const out = new Set();
  const re = /\{\s*([A-Za-z0-9_.]+)\s*(\}|,\s*plural\s*,)/g;
  for (const m of text.matchAll(re)) out.add(m[1]);
  return [...out].sort().join(',');
}

function balanced(text) {
  let depth = 0;
  for (const c of text) {
    if (c === '{') depth++;
    if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

function writeIndex({ dir }) {
  const codes = codesIn(dir);
  const id = (c) => c.replace(/-/g, '_');
  const body = [
    '// Made by `pnpm i18n index`: every <code>.json in this folder, English first. Don\'t edit by hand.',
    "import type { Locales } from '@spellbox/sdk';",
    ...codes.map((c) => `import ${id(c)} from './${c}.json';`),
    '',
    `export const locales: Locales = { ${codes.map((c) => (id(c) === c ? c : `'${c}': ${id(c)}`)).join(', ')} };`,
    '',
  ].join('\n');
  const file = path.join(dir, 'index.ts');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (before !== body) fs.writeFileSync(file, body);
  return before !== body;
}

if (cmd === 'index') {
  for (const r of folders()) if (writeIndex(r)) console.log(`wrote ${path.relative(root, path.join(r.dir, 'index.ts'))}`);
  console.log('locale indexes are up to date');
} else if (cmd === 'add') {
  const code = rest[0];
  if (!code || !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(code)) { console.error('usage: pnpm i18n add <code>   (like "sv" or "pt-PT")'); process.exit(1); }
  for (const r of folders()) {
    const file = path.join(r.dir, `${code}.json`);
    if (fs.existsSync(file)) { console.log(`${path.relative(root, file)} already exists, left alone`); continue; }
    fs.copyFileSync(path.join(r.dir, 'en.json'), file);
    writeIndex(r);
    console.log(`wrote ${path.relative(root, file)} (English for now: translate each line in place)`);
  }
  console.log(`\nAlso add "${code}" to LANGUAGES in packages/sdk/src/i18n.ts (its name in English and in itself),`);
  console.log('and its coins to COIN_NAMES in packages/sdk/src/money.ts.');
} else if (cmd === 'todo') {
  const code = rest[0];
  if (!code) { console.error('usage: pnpm i18n todo <code>'); process.exit(1); }
  let left = 0;
  for (const r of folders()) {
    const en = read(path.join(r.dir, 'en.json'));
    const file = path.join(r.dir, `${code}.json`);
    const tr = fs.existsSync(file) ? read(file) : {};
    const todo = Object.keys(en).filter((k) => !(k in tr) || (tr[k] === en[k] && /[a-z]{3}/i.test(en[k])));
    if (!todo.length) continue;
    console.log(`\n${r.name}/locales/${code}.json`);
    for (const k of todo) console.log(`  ${k}${k in tr ? ' (same as English)' : ' (missing)'}\n      ${en[k]}`);
    left += todo.length;
  }
  console.log(left ? `\n${left} line(s) to look at. Some words really are the same in both languages; leave those.` : `\nNothing left: ${code} has every line.`);
} else if (cmd === 'check') {
  let errors = 0; let warnings = 0;
  const err = (m) => { errors++; console.error(`  ✕ ${m}`); };
  const warn = (m) => { warnings++; console.warn(`  ! ${m}`); };
  for (const r of folders()) {
    const en = read(path.join(r.dir, 'en.json'));
    const codes = codesIn(r.dir);
    for (const [k, v] of Object.entries(en)) if (!balanced(v)) err(`${r.name} en: "${k}" has unbalanced { }`);
    const idx = path.join(r.dir, 'index.ts');
    const listed = fs.existsSync(idx) ? fs.readFileSync(idx, 'utf8') : '';
    for (const code of codes) if (!listed.includes(`./${code}.json'`)) err(`${r.name}: ${code}.json isn't in locales/index.ts (run pnpm i18n index)`);
    for (const code of codes.filter((c) => c !== 'en')) {
      const tr = read(path.join(r.dir, `${code}.json`));
      const missing = Object.keys(en).filter((k) => !(k in tr));
      if (missing.length) (strict ? err : warn)(`${r.name} ${code}: ${missing.length} line(s) missing (they show in English): ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}`);
      for (const k of Object.keys(tr)) {
        if (!(k in en)) { err(`${r.name} ${code}: "${k}" isn't in en.json (renamed or removed?)`); continue; }
        if (!balanced(tr[k])) { err(`${r.name} ${code}: "${k}" has unbalanced { }`); continue; }
        if (slots(tr[k]) !== slots(en[k])) err(`${r.name} ${code}: "${k}" uses {${slots(tr[k])}} but English uses {${slots(en[k])}}`);
      }
    }
    console.log(`${r.name}: ${Object.keys(en).length} lines, ${codes.length} languages (${codes.join(' ')})`);
  }
  if (errors) { console.error(`\n${errors} problem(s) in the translations.`); process.exit(1); }
  console.log(warnings ? `\ntranslations ok, with ${warnings} warning(s)` : '\ntranslations ok');
} else {
  console.error(`unknown command "${cmd}". Try: check, todo <code>, add <code>, index`);
  process.exit(1);
}
