#!/usr/bin/env node
// slipway outline <file> [<name or line>...]   what stands in a big code file, with line numbers; with a name, only that part
//
// Without a name: one line per function, class, method, type and constant: `<first>-<last>  <its head>`. The parts inside a
// function of more than 60 lines are listed too. With names (`save`, `Orders.save`) or a line number: the code of those parts,
// with their comments and line numbers. Reading a whole file costs its size again in every later answer (owner, token cost).
// It uses the TypeScript of the project the file is in. Exit 1: a name is not there, or no TypeScript was found; then read the file.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [file, ...names] = process.argv.slice(2);
if (!file || /^(-h|--help)$/.test(file)) { console.log('slipway outline <file> [<name or line>...]'); process.exit(file ? 0 : 2); }
const stop = (msg) => { console.error(`slipway outline: ${msg}`); process.exit(1); };
if (!fs.existsSync(file) || !fs.statSync(file).isFile()) stop(`no file ${file}`);
if (!/\.[cm]?[jt]sx?$/.test(file)) stop('only for JavaScript and TypeScript files; read this one as it is');

// The nearest TypeScript: a node_modules above the file, or in a package folder beside it (a monorepo without a root install).
function typescript() {
  for (let d = path.dirname(path.resolve(file)); ; d = path.dirname(d)) {
    const subs = fs.existsSync(path.join(d, '.git')) ? fs.readdirSync(d) : [];
    for (const p of ['', ...subs]) {
      const at = path.join(d, p, 'node_modules', 'typescript', 'lib', 'typescript.js');
      if (fs.existsSync(at)) { const ts = createRequire(at)(at); if (ts.createSourceFile) return ts; }
    }
    if (path.dirname(d) === d) return null;
  }
}
const ts = typescript();
if (!ts) stop('no TypeScript found near this file; read it as it is');
const text = fs.readFileSync(file, 'utf8');
const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const lines = text.split(/\r?\n/);
const line = (pos) => src.getLineAndCharacterOfPosition(pos).line + 1;

const parts = [];
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n);
// The function or object a constant holds, also inside a call such as useCallback(...) or wrap(...).
const inner = (n) => {
  while (n && (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression?.(n))) n = n.expression;
  if (n && ts.isCallExpression(n)) return n.arguments.map(inner).find(Boolean) || null;
  return n && (isFn(n) || ts.isObjectLiteralExpression(n) || ts.isClassExpression(n)) ? n : null;
};
function add(node, name, depth, parent, body) {
  const start = node.getStart(src), first = line(start), last = line(node.getEnd());
  const head = text.slice(start, body ? body.getStart(src) : node.getEnd()).replace(/\s+/g, ' ').trim();
  const full = parent ? `${parent}.${name}` : name;
  parts.push({ name, full, depth, first, last, from: line(ts.getLeadingCommentRanges(text, node.getFullStart())?.[0]?.pos ?? start), head: head.length > 150 ? `${head.slice(0, 150)}...` : head });
  return full;
}
function visit(node, depth, parent) {
  const name = node.name && node.name.getText(src);
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node)) {
    inside(node.body, depth, add(node, name || (ts.isConstructorDeclaration(node) ? 'constructor' : 'default'), depth, parent, node.body));
  } else if (ts.isClassLike(node) || ts.isModuleDeclaration(node)) {
    const full = add(node, name || 'default', depth, parent, node.members?.[0] || node.body);
    (node.members || node.body?.statements || []).forEach((m) => visit(m, depth + 1, full));
  } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
    add(node, name, depth, parent);
  } else if (ts.isVariableStatement(node)) {
    const decls = node.declarationList.declarations;
    for (const d of decls) value(decls.length === 1 ? node : d, d.name.getText(src), d.initializer, depth, parent);
  } else if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
    value(node, name, node.initializer, depth, parent);
  } else if (ts.isExportAssignment(node)) {
    value(node, 'default', node.expression, depth, parent);
  } else if (ts.isExpressionStatement(node) && (depth === 0 || line(node.getEnd()) - line(node.getStart(src)) >= 5)) {
    const e = node.expression;
    if (ts.isBinaryExpression(e)) value(node, e.left.getText(src), e.right, depth, parent);
    else if (ts.isCallExpression(e)) value(node, e.expression.getText(src), e, depth, parent);
  }
}
function value(node, name, init, depth, parent) {
  const v = inner(init);
  const full = add(node, name.replace(/\s+/g, ' ').slice(0, 60), depth, parent, v && (isFn(v) ? v.body : v));
  if (!v) return;
  if (isFn(v)) inside(v.body, depth, full);
  else (v.properties || v.members).forEach((m) => { if (!ts.isPropertyAssignment(m) || inner(m.initializer)) visit(m, depth + 1, full); });
}
// Inside a long function: its own functions, and constants of three lines or more.
function inside(body, depth, parent) {
  if (!body || !ts.isBlock(body) || line(body.getEnd()) - line(body.getStart(src)) < 60) return;
  for (const s of body.statements) {
    if (ts.isVariableStatement(s) && line(s.getEnd()) - line(s.getStart(src)) < 2) continue;
    visit(s, depth + 1, parent);
  }
}
src.statements.forEach((s) => visit(s, 0, ''));

if (!names.length) {
  console.log(`${file}: ${lines.length} lines`);
  for (const p of parts) console.log(`${'  '.repeat(p.depth)}${p.first}-${p.last}  ${p.head}`);
} else {
  let missing = false;
  for (const n of names) {
    // A line number means the smallest part around it.
    const hits = /^\d+$/.test(n)
      ? parts.filter((p) => p.from <= +n && +n <= p.last).sort((a, b) => (a.last - a.first) - (b.last - b.first)).slice(0, 1)
      : parts.filter((p) => p.full === n || p.name === n);
    if (!hits.length) { missing = true; console.error(`slipway outline: no part "${n}" in ${file}; without a name it lists them all`); }
    for (const h of hits) {
      console.log(`${file}:${h.from}-${h.last}`);
      for (let i = h.from; i <= h.last; i++) console.log(`${i}\t${lines[i - 1]}`);
    }
  }
  if (missing) process.exitCode = 1;
}
