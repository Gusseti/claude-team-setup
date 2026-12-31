const PAIRS = { '(': ')', '[': ']', '{': '}' };

function closing(mask, i) {
  const open = mask[i], shut = PAIRS[open];
  for (let j = i, depth = 0; j < mask.length; j++) {
    if (mask[j] === open) depth++;
    else if (mask[j] === shut && !--depth) return j;
  }
  return -1;
}

function args(src, mask, open, end) {
  const out = [];
  let from = open + 1;
  for (let i = from, depth = 0; i <= end; i++) {
    if ('([{'.includes(mask[i])) depth++;
    else if (')]}'.includes(mask[i]) && i < end) depth--;
    else if ((mask[i] === ',' && !depth) || i === end) { out.push(src.slice(from, i).trim()); from = i + 1; }
  }
  return out.filter((a) => a !== '');
}

const LITERAL = /^(true|false|null|undefined|-?\d[\d_]*(\.\d+)?|'(\\.|[^'\\])*'|"(\\.|[^"\\])*"|`(\\.|[^`\\$])*`|\[\s*\]|\{\s*\})$/;
const norm = (a) => (/^['"`]/.test(a) ? `'${a.slice(1, -1)}` : a.replace(/\s+/g, ''));
const truthy = (a) => !/^(false|null|undefined|-?0(\.0+)?|''|""|``)$/.test(a);
const pure = (a) => !/\(|\+\+|--|\bawait\b|\bnew\b|`/.test(a);

function alwaysTrue(matcher, subject, rest, negated) {
  const lit = LITERAL.test(subject);
  if (/^(toBe|toEqual|toStrictEqual|equal|strictEqual|deepEqual|deepStrictEqual)$/.test(matcher)) {
    const other = rest[0];
    if (other === undefined) return false;
    if (lit && LITERAL.test(other)) {
      const fresh = /^(toBe|equal|strictEqual)$/.test(matcher) && /^[[{]/.test(subject);
      return !fresh && (norm(subject) === norm(other)) !== negated;
    }
    return !negated && subject === other && pure(subject);
  }
  if (!lit) return false;
  const holds = { toBeTruthy: truthy(subject), toBeFalsy: !truthy(subject), toBeDefined: subject !== 'undefined', toBeUndefined: subject === 'undefined', toBeNull: subject === 'null', ok: truthy(subject) }[matcher];
  return holds !== undefined && holds !== negated;
}

function asserts(src, mask) {
  const out = [];
  for (const m of mask.matchAll(/(?<![.\w$])(expect|assert(\s*\.\s*\w+)?)\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closing(mask, open);
    if (end < 0) continue;
    if (m[1] === 'expect') {
      const chain = /^\s*((\.\s*(not|resolves|rejects)\s*)*)\.\s*(\w+)\s*\(/.exec(mask.slice(end + 1, end + 200));
      if (!chain) continue;
      const open2 = end + chain[0].length, end2 = closing(mask, open2);
      const subject = args(src, mask, open, end);
      if (end2 < 0 || subject.length !== 1 || /rejects|resolves/.test(chain[1])) continue;
      if (alwaysTrue(chain[4], subject[0], args(src, mask, open2, end2), /\bnot\b/.test(chain[1]))) out.push({ from: m.index, to: end2 });
    } else {
      const name = m[2] ? m[2].replace(/[\s.]/g, '') : 'ok';
      const [first, ...rest] = args(src, mask, open, end);
      if (first !== undefined && alwaysTrue(name, first, rest, false)) out.push({ from: m.index, to: end });
    }
  }
  return out;
}

const PROOF = /\b(expect|assert|verify|check)\w*\s*(<[^<>()]*>)?\s*[.(]|\.\s*(expect|should)\w*\b|\b(getBy|getAllBy|findBy|findAllBy)[A-Z]\w*|\bwaitFor\w*\s*\(|\bt\s*\.\s*(is|ok|equal|deepEqual|true|false|throws|rejects)\b|\bthrow\b|(?<![\w$.])fail\s*\(/;

export function provers(mask, known = []) {
  const defs = [];
  for (const m of mask.matchAll(/\bfunction\s*\*?\s*([\w$]+)\s*(<[^()]*>)?\s*\(|\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*(?:async\s*)?(?=function\b|\(|<|[\w$]+\s*=>)/g)) {
    let i = m.index + m[0].length - (m[1] ? 1 : 0);
    let end = -1;
    for (let depth = 0; i < mask.length; i++) {
      const c = mask[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{' && !depth) { end = closing(mask, i); if (!/^\s*[=>|&[]/.test(mask.slice(end + 1, end + 20))) break; i = end; }
      else if (c === ';' && !depth) { end = i; break; }
    }
    if (end > 0) defs.push({ name: m[1] || m[3], body: mask.slice(m.index + m[0].length, end + 1) });
  }
  const names = new Set(known);
  const calls = (body) => proofIn(body, names);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of defs) if (!names.has(d.name) && calls(d.body)) { names.add(d.name); grew = true; }
  }
  return names;
}

const proofIn = (body, names) => PROOF.test(body) || (body.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) || []).some((word) => names.has(word));

export function relativeImports(src) {
  const out = [];
  for (const m of src.matchAll(/(?:\bimport\s+(?:type\s+)?([^'";]*?)\s*\bfrom\s*|\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const clause = m[1] ?? m[2];
    const braces = /\{([^}]*)\}/.exec(clause)?.[1] || '';
    const named = braces.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+|\s*:\s*/)).filter((n) => n[0]).map(([from, as]) => [from, as || from]);
    const whole = /^\s*(?:\*\s*as\s+)?([\w$]+)/.exec(clause.replace(/\{[^}]*\}/, ''))?.[1];
    out.push({ spec: m[3], named, whole });
  }
  return out;
}

function emptyTests(src, mask, imported) {
  const out = [];
  const names = provers(mask);
  let all;
  const proves = (body) => proofIn(body, names) || proofIn(body, all ||= provers(mask, imported?.()));
  for (const m of mask.matchAll(/(?<![.\w$])(it|test)(?![\w$])/g)) {
    let i = m.index + m[0].length;
    const space = () => { while (/\s/.test(mask[i] || '')) i++; };
    const skipGroup = () => { space(); if (mask[i] === '(') i = closing(mask, i) + 1; else if (mask[i] === '`') { const j = mask.indexOf('`', i + 1); if (j > 0) i = j + 1; } };
    let modifier;
    for (space(); (modifier = /^\.\s*(only|skip|concurrent|failing|fixme|slow|fails|sequential|serial|each|for)\b/.exec(mask.slice(i, i + 20))); space()) {
      i += modifier[0].length;
      if (/^(each|for)$/.test(modifier[1])) skipGroup();
      if (i <= 0) break;
    }
    if (mask[i] !== '(') continue;
    const end = closing(mask, i);
    if (end < 0) continue;
    const parts = args(src, mask, i, end);
    const body = mask.slice(i + 1, end);
    if (parts.length < 2 || !/^['"`]/.test(parts[0]) || !/=>|\bfunction\b/.test(body)) continue;
    if (!proves(body)) out.push({ from: m.index, to: m.index });
  }
  return out;
}

export function weakProofs({ src, scan, imported }) {
  const { mask, lineOf } = scan;
  const make = (hit, kind, msg) => ({ kind, msg, line: lineOf(hit.from), last: lineOf(hit.to), key: `${kind} ${src.slice(hit.from, hit.to === hit.from ? src.indexOf('\n', hit.from) >>> 0 : hit.to + 1).replace(/\s+/g, ' ').trim()}` });
  return [
    ...asserts(src, mask).map((h) => make(h, 'ASSERT-CONSTANT', 'an assert that is true whatever the code does')),
    ...emptyTests(src, mask, imported).map((h) => make(h, 'ASSERT-NONE', 'a test without any assert')),
  ];
}
