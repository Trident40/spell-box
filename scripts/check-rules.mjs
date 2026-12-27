// node scripts/check-rules.mjs [project root]
// Parse source without running resource code or relying on a previous build.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'));
const focusOwners = new Set(['packages/sdk/src/view.ts', 'resources/sb-core/client/focus.ts']);
const domEvents = new Set([
  'keydown', 'keyup', 'keypress', 'click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'mousemove',
  'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'wheel', 'scroll', 'resize', 'focus', 'blur',
  'load', 'DOMContentLoaded', 'visibilitychange', 'beforeunload', 'pagehide', 'message', 'error',
  'input', 'change', 'submit', 'paste', 'dragover', 'drop', 'touchstart', 'touchend', 'touchmove',
]);

// pnpm keeps the compiler with the workspace that declares it.
let ts;
try {
  ts = createRequire(path.resolve(import.meta.dirname, '../tests/package.json'))('typescript');
} catch (error) {
  console.error('Cannot load TypeScript from the tests workspace. Run pnpm install at the project root.', error.message);
  process.exit(1);
}

const full = (file) => path.join(root, file);
const exists = (file) => fs.existsSync(full(file));
const entries = (dir) => exists(dir) ? fs.readdirSync(full(dir), { withFileTypes: true }) : [];
const parse = (file) => ts.createSourceFile(file, fs.readFileSync(full(file), 'utf8'), ts.ScriptTarget.Latest, true);
const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;
const nameOf = (node) => node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;

function report(file, node, reason) {
  const line = node ? node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1 : 1;
  console.error(`${file}:${line}: ${reason}`);
  process.exitCode = 1;
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function target(node) {
  if (!node) return '';
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return target(node.expression) + '.' + node.name.text;
  if (ts.isElementAccessExpression(node)) return target(node.expression) + '.' + literal(node.argumentExpression);
  return '';
}

function checkSource(file, dir, resource, client) {
  const source = parse(file);
  let catches = false;
  let ready = false;
  walk(source, (node) => {
    if (client && !focusOwners.has(file)) {
      if (ts.isPropertyAssignment(node) && nameOf(node.name) === 'focus' && node.initializer.kind === ts.SyntaxKind.TrueKeyword) {
        report(file, node, 'Use managed focus instead of focus: true');
      }
      if (ts.isCallExpression(node) && ['Web.createView', 'Web.focusView', 'Game.lockControls'].includes(target(node.expression))) {
        report(file, node, `Use managed views instead of ${target(node.expression)}`);
      }
    }
    if (!ts.isCallExpression(node)) return;
    const call = target(node.expression);
    const arg = literal(node.arguments[0]);
    if (call === 'catchErrors' && arg === resource) catches = true;
    if (call === 'send' && arg === 'ready') ready = true;
    if (!client && ['window.addEventListener', 'document.addEventListener'].includes(call) && !domEvents.has(arg)) {
      const comments = ts.getTrailingCommentRanges(source.text, node.parent.end) ?? [];
      if (!comments.some(({ pos, end }) => /^\/\/\s*check-rules:\s*guarded\b/.test(source.text.slice(pos, end)))) {
        report(file, node, 'Use ui-kit on() for game events or mark a guarded listener with // check-rules: guarded');
      }
    }
  });
  if (file === dir + '/client/main.ts' && !catches) report(file, null, `Missing catchErrors('${resource}')`);
  if (file === dir + '/ui/app.ts' && !ready) report(file, null, "Missing send('ready')");
}

function checkLocales(dir) {
  const index = dir + '/index.ts';
  const imports = new Set();
  if (exists(index)) {
    for (const s of parse(index).statements) {
      if (ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly) imports.add(literal(s.moduleSpecifier));
    }
  }
  for (const { name } of entries(dir)) {
    if (/^[a-z]{2,3}(-[A-Za-z]{2,4})?\.json$/.test(name) && !imports.has('./' + name)) {
      report(index, null, `Missing import of ${name}`);
    }
  }
}

function property(object, key) {
  if (!object || !ts.isObjectLiteralExpression(object)) return;
  return object.properties.find((p) => ts.isPropertyAssignment(p) && nameOf(p.name) === key)?.initializer;
}

// Mirror build-resource.mjs and the extra esbuild and copy steps used for board pages.
function outputs(dir) {
  const files = new Set();
  const build = dir + '/build.mjs';
  if (!exists(build)) return files;
  function copyTree(from, to) {
    for (const entry of entries(from)) {
      if (entry.isDirectory()) copyTree(from + '/' + entry.name, to + '/' + entry.name);
      if (entry.isFile()) files.add(to + '/' + entry.name);
    }
  }
  walk(parse(build), (node) => {
    if (!ts.isCallExpression(node)) return;
    const call = target(node.expression);
    const [options, destination] = node.arguments;
    if (call === 'buildResource') {
      if (literal(property(options, 'client'))) files.add('dist/client.js');
      if (literal(property(options, 'server'))) files.add('dist/server.js');
      const ui = literal(property(options, 'ui'));
      if (ui) {
        for (const asset of ['app.js', 'index.html', 'theme.css']) files.add('dist/ui/' + asset);
        if (exists(dir + '/' + ui + '/style.css')) files.add('dist/ui/style.css');
        for (const folder of ['fonts', 'crests']) copyTree('packages/ui-kit/' + folder, 'dist/ui/' + folder);
      }
    }
    if (call === 'build' || call === 'esbuild.build') {
      const outfile = literal(property(options, 'outfile'));
      if (outfile) files.add(outfile);
    }
    const dest = literal(destination);
    if (!dest) return;
    if (call === 'fs.copyFileSync') files.add(dest);
    if (call === 'fs.cpSync') {
      if (literal(options)) copyTree(dir + '/' + literal(options), dest);
      else if (ts.isCallExpression(options) && target(options.arguments[0]) === 'uiKit') {
        copyTree('packages/ui-kit/' + literal(options.arguments[1]), dest);
      }
    }
  });
  return files;
}

// Manifests use exact filenames and directory trees. Ignore stale dist files on disk.
function matches(dir, built, pattern) {
  if (!pattern || pattern.includes('..') || path.isAbsolute(pattern)) return false;
  const tree = pattern.endsWith('/**');
  const prefix = tree ? pattern.slice(0, -2) : pattern;
  if (prefix.startsWith('dist/')) {
    return tree ? [...built].some((file) => file.startsWith(prefix)) : built.has(prefix);
  }
  const asset = full(dir + '/' + prefix);
  const stat = fs.statSync(asset, { throwIfNoEntry: false });
  if (!tree) return stat?.isFile();
  return stat?.isDirectory() && fs.readdirSync(asset, { recursive: true, withFileTypes: true }).some((f) => f.isFile());
}

function checkManifest(dir) {
  const file = dir + '/package.json';
  if (!exists(file)) return;
  const source = parse(file);
  const config = property(source.statements[0]?.expression, 'mafiahub');
  if (!config) return;
  const built = outputs(dir);
  for (const key of ['files', 'clientScripts']) {
    const list = property(config, key);
    if (!list || !ts.isArrayLiteralExpression(list)) continue;
    for (const item of list.elements) {
      const pattern = literal(item)?.replace(/^\.\//, '');
      // Static assets such as sb-billboards/images ship straight from the resource.
      if (!matches(dir, built, pattern)) report(file, item, `mafiahub.${key}: no output or asset for ${pattern ?? item.getText()}`);
    }
  }
}

for (const folder of ['resources', 'examples']) {
  for (const resource of entries(folder)) {
    if (!resource.isDirectory()) continue;
    const dir = folder + '/' + resource.name;
    for (const part of ['client', 'ui']) {
      const base = dir + '/' + part;
      if (!exists(base)) continue;
      for (const file of fs.readdirSync(full(base), { recursive: true })) {
        if (file.endsWith('.ts')) checkSource(base + '/' + file.replaceAll('\\', '/'), dir, resource.name, part === 'client');
      }
    }
    checkLocales(dir + '/locales');
    checkManifest(dir);
  }
}
if (!process.exitCode) console.log('Resource rules OK');
