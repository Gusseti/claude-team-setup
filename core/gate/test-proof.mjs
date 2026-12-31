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
const CAST = /(\s+(as|satisfies)\s+(const|[\w.]+(<[^()]*>)?(\[\])*))+$/;
const EQUAL = /^(toBe|toEqual|toStrictEqual|toMatchObject|equals?|eql|eq|strictEqual|deepEqual|deepStrictEqual)$/;
const UNEQUAL = /^not(Equal|StrictEqual|DeepEqual|DeepStrictEqual)$/;
const is = (word) => (a) => a === word;
const UNARY = {
  toBeTruthy: truthy, ok: truthy, isOk: truthy, toBeFalsy: (a) => !truthy(a), isNotOk: (a) => !truthy(a),
  toBeDefined: (a) => a !== 'undefined', isDefined: (a) => a !== 'undefined', toBeUndefined: is('undefined'), isUndefined: is('undefined'), undefined: is('undefined'),
  toBeNull: is('null'), isNull: is('null'), null: is('null'), true: is('true'), isTrue: is('true'), false: is('false'), isFalse: is('false'),
};
const selfCompared = (a) => /^([\w$.?[\]'"]+)\s*===?\s*\1$/.test(a);
const constantOnly = (masked) => !/[A-Za-z_$]|=>/.test(masked.replace(CAST, '')
  .replace(/(['"`])_*\1|\/_+\/[a-z]*/g, '0')
  .replace(/(?<=[{,]\s*)[\w$]+(?=\s*:)/g, '0')
  .replace(/(?<![\w$.])(true|false|null|undefined|NaN|Infinity|typeof|void|0[xob][\da-f_]+n?|\d[\d_]*(\.\d+)?(e[+-]?\d+)?n?)(?![\w$])/gi, '0'));

function alwaysTrue(matcher, subject, rest, negated, constant) {
  if (EQUAL.test(matcher) || UNEQUAL.test(matcher)) {
    const inverted = negated !== UNEQUAL.test(matcher), other = rest[0];
    if (other === undefined) return false;
    if (other === 'true' && selfCompared(subject)) return !inverted;
    if (LITERAL.test(subject) && LITERAL.test(other)) {
      const fresh = /^(toBe|equal|strictEqual)$/.test(matcher) && /^[[{]/.test(subject);
      return !fresh && (norm(subject) === norm(other)) !== inverted;
    }
    return (!inverted && subject === other && pure(subject)) || constant;
  }
  if (Object.hasOwn(UNARY, matcher)) {
    if (selfCompared(subject)) return UNARY[matcher]('true') !== negated;
    if (LITERAL.test(subject)) return UNARY[matcher](subject) !== negated;
  }
  return constant;
}

function assertImports(src) {
  const out = new Map();
  for (const { clause, spec } of importsOf(src)) {
    if (!/^(node:)?assert(\/strict)?$/.test(spec)) continue;
    const { named, whole } = bound(clause);
    for (const [from, as] of named) out.set(as, from === 'strict' || from === 'default' ? 'ok' : from);
    if (whole) out.set(whole, 'ok');
  }
  return out;
}

function chain(mask, from) {
  const words = [];
  for (let at = from, m; (m = /^\s*\??\.\s*([\w$]+)/.exec(mask.slice(at, at + 100)));) {
    at += m[0].length;
    words.push(m[1]);
    const paren = /^\s*(<[^<>()]*>)?\s*\(/.exec(mask.slice(at, at + 100));
    if (paren) return { words, open: at + paren[0].length - 1 };
  }
  return { words, open: -1 };
}

function asserts(src, mask) {
  const out = [];
  const imports = assertImports(src);
  const heads = [...new Set(['expect', 'assert', ...imports.keys()])].map((n) => n.replace(/\$/g, '\\$')).join('|');
  const uncast = (list) => list.map((a) => a.replace(CAST, ''));
  for (const m of mask.matchAll(new RegExp(`(?<![.\\w$])(${heads})(\\s*\\.\\s*\\w+)?\\s*\\(`, 'g'))) {
    const open = m.index + m[0].length - 1, end = closing(mask, open);
    if (end < 0) continue;
    const parts = uncast(args(src, mask, open, end)), masked = args(mask, mask, open, end);
    if (m[1] === 'expect' && !m[2]) {
      const { words, open: open2 } = chain(mask, end + 1);
      const end2 = open2 < 0 ? -1 : closing(mask, open2);
      if (!words.length || (open2 < 0 ? !words.includes('to') : end2 < 0)) continue;
      if (words.includes('rejects') || words.includes('resolves') || !parts.length || !parts.slice(1).every((a) => /^['"`]/.test(a))) continue;
      const rest = open2 < 0 ? [] : uncast(args(src, mask, open2, end2));
      const constant = [masked[0], ...(open2 < 0 ? [] : args(mask, mask, open2, end2))].every(constantOnly);
      if (alwaysTrue(words.at(-1), parts[0], rest, words.includes('not'), constant)) out.push({ from: m.index, to: end2 < 0 ? end : end2 });
    } else if (m[1] !== 'expect') {
      const name = m[2] ? m[2].replace(/[\s.]/g, '') : imports.get(m[1]) ?? 'ok';
      if (!parts.length || /^(fail|plan|end|throws|doesNotThrow|rejects|doesNotReject|ifError|strict)$/.test(name)) continue;
      const compared = Object.hasOwn(UNARY, name) ? 1 : EQUAL.test(name) || UNEQUAL.test(name) ? 2 : parts.length;
      const constant = masked.slice(0, compared).every(constantOnly);
      if (alwaysTrue(name, parts[0], parts.slice(1), false, constant)) out.push({ from: m.index, to: end });
    }
  }
  return out;
}

const PROOF = /\b(expect|assert)\w*\s*(<[^<>()]*>)?\s*[.(]|\.\s*(expect|should)\w*\b|\.\s*verify(AndRestore)?\s*\(\s*\)|\btd\s*\.\s*verify\b|\b(getBy|getAllBy|findBy|findAllBy)[A-Z]\w*|\bwaitFor\w*\s*\(|\bt\s*\.\s*(is|ok|equal|deepEqual|true|false|throws|rejects)\b|\bthrow\b|(?<![\w$.])fail\s*\(/;

// A definition read through an import: it may be the code under test, where a throw or a find is no assert.
const IMPORTED_PROOF = /\b(expect|assert)\s*(<[^<>()]*>)?\s*[.(]|\.\s*expect\s*\(|\.\s*should\b|\.\s*verify(AndRestore)?\s*\(\s*\)|\btd\s*\.\s*verify\b|\b(screen|within\s*\([^()]*\))\s*\.\s*(get|getAll|find|findAll)By[A-Z]\w*|(?<![\w$.])(get|getAll|find|findAll)By(Role|LabelText|PlaceholderText|Text|DisplayValue|AltText|Title|TestId)\b|\bwaitForElementToBeRemoved\s*\(|\bpage\s*\.\s*waitFor\w*\s*\(|\.\s*waitFor\s*\(|\bt\s*\.\s*(is|ok|equal|deepEqual|true|false|throws|rejects)\b/;

const withoutHollow = (body) => body
  .replace(/(?<![\w$.])expect(\s*\.\s*(soft|poll))?\s*(<[^<>()]*>)?\s*\(/g, (call, soft, kind, type, at) => {
    const end = closing(body, at + call.length - 1);
    const kept = /(?<![=!<>])=\s*$/.test(body.slice(Math.max(0, at - 40), at));
    return end < 0 || kept || /^\s*\??\./.test(body.slice(end + 1, end + 100)) ? call : ' '.repeat(call.length);
  })
  .replace(/(?<![\w$.])expect\s*\.\s*assertions\s*\(\s*0\s*\)/g, ' ');

const VALUE = String.raw`\s*(?:async\s*)?(?=function\b|\(|<|[\w$]+\s*=>)`;
const DEFS = [
  { rx: /\bfunction\s*\*?\s*([\w$]+)\s*(<[^()]*>)?\s*\(/g, back: 1 },
  { rx: new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=${VALUE}`, 'g') },
  { rx: new RegExp(String.raw`(?<=[{,]\s*)([\w$]+)\s*:${VALUE}`, 'g'), member: true },
  { rx: new RegExp(String.raw`(?:(?<=[{};]\s*)|\bexports\s*\.\s*)([\w$]+)\s*=${VALUE}`, 'g'), member: true },
  { rx: new RegExp(String.raw`\b(?:export\s+default\b|module\s*\.\s*exports\s*=)${VALUE}`, 'g'), name: 'default' },
  { rx: /(?<![\w$.])(?!(?:if|for|while|switch|catch|function|with|return)\b)([\w$]+)\s*(?:<[^()<>]*>)?\s*(?=\()/g, member: true, method: true },
];

function bodyEnd(mask, i) {
  for (let depth = 0; i < mask.length; i++) {
    const c = mask[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === '{' && !depth) {
      const end = closing(mask, i);
      if (end < 0 || !/^\s*[=>|&[]/.test(mask.slice(end + 1, end + 20))) return end;
      i = end;
    } else if (c === ';' && !depth) return i;
  }
  return -1;
}

export const importedProvers = (src, mask, known) => provers(src, mask, known, IMPORTED_PROOF);

export function provers(src, mask, known = [], proof = PROOF) {
  const defs = [];
  for (const { rx, back, member, method, name } of DEFS) {
    for (const m of mask.matchAll(rx)) {
      const from = m.index + m[0].length, at = from - (back || 0);
      if (method) {
        const shut = closing(mask, at);
        if (shut < 0 || !/^\s*(:[^={};()]*)?\{/.test(mask.slice(shut + 1, shut + 200))) continue;
      }
      const end = bodyEnd(mask, at);
      if (end > 0) defs.push({ name: name || (member ? `.${m[1]}` : m[1]), body: mask.slice(from, end + 1) });
    }
  }
  const names = new Set(known);
  const asserted = [...assertImports(src).keys(), ...(proof === IMPORTED_PROOF ? libraryAsserts(src) : [])];
  for (let grew = true; grew;) {
    grew = false;
    for (const d of defs) if (!names.has(d.name) && proofIn(d.body, names, asserted, proof)) { names.add(d.name); grew = true; }
  }
  return names;
}

const calls = (body, list) => list.length > 0 && new RegExp(String.raw`(?<![\w$.])(${list.map((n) => n.replace(/\$/g, '\\$')).join('|')})(\s*\??\.\s*[\w$]+)*\s*(\?\.)?\s*(<[^<>()]*>)?\s*\(`).test(body);

const proofIn = (body, names, asserted, proof = PROOF) => proof.test(withoutHollow(body))
  || calls(body, asserted)
  || (body.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) || []).some((word) => names.has(word))
  || [...body.matchAll(/\.\s*([\w$]+)\s*(?:<[^<>()]*>)?\s*\(/g)].some((m) => names.has(`.${m[1]}`));

export function importsOf(src) {
  const rx = /(?:\bimport\s+(?:type\s+)?([^'";]*?)\s*\bfrom\s*|\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\(\s*)['"]([^'"]+)['"]/g;
  return [...src.matchAll(rx)].map((m) => ({ clause: m[1] ?? m[2], spec: m[3] }));
}

export function bound(clause) {
  const braces = /\{([^}]*)\}/.exec(clause)?.[1] || '';
  const named = braces.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+|\s*:\s*/)).filter((n) => n[0]).map(([from, as]) => [from, as || from]);
  const whole = /^\s*(?:\*\s*as\s+)?([\w$]+)/.exec(clause.replace(/\{[^}]*\}/, ''))?.[1];
  return { named, whole };
}

const libraryAsserts = (src) => importsOf(src)
  .filter(({ spec }) => !/^\.{1,2}\//.test(spec))
  .flatMap(({ clause }) => { const { named, whole } = bound(clause); return [...named.map(([, as]) => as), whole]; })
  .filter((name) => /^(assert|expect)/.test(name || ''));

const BUILT_IN = /^(page|request|context|browser|browserName|playwright|expect|assert|t)$/;

function unresolved(body, mask, unknown) {
  if (/(?<![\w$.])import\s*\(|\]\s*!?\s*(\?\.\s*)?\(/.test(body)) return true;
  const names = new Set(unknown);
  for (let grew = names.size > 0; grew;) {
    grew = false;
    const made = new RegExp(String.raw`(?<![\w$.])(\{[^{}=]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:new\s+)?(?:${[...names].map((n) => n.replace(/\$/g, '\\$')).join('|')})\s*[.(<]`, 'g');
    for (const m of mask.matchAll(made)) for (const name of m[1].match(/[\w$]+/g) || []) if (!names.has(name)) { names.add(name); grew = true; }
  }
  if (calls(body, [...names])) return true;
  const fixtures = /,\s*(?:async\s*)?(?:function\s*[\w$]*\s*)?\(\s*\{([^{}]*)\}/.exec(body)?.[1].split(',').map((n) => n.split(':').pop().trim()).filter((n) => /^[\w$]+$/.test(n) && !BUILT_IN.test(n)) || [];
  return fixtures.some((n) => new RegExp(String.raw`(?<![\w$.])${n.replace(/\$/g, '\\$')}\s*\??\.\s*[\w$]+\s*\(`).test(body));
}

function emptyTests(src, mask, imported) {
  const out = [];
  const asserted = [...assertImports(src).keys()];
  const names = provers(src, mask);
  let outer;
  const proves = (body) => {
    if (proofIn(body, names, asserted)) return true;
    if (!outer) {
      const found = imported?.() || { names: [], unknown: [] };
      outer = { names: provers(src, mask, found.names), unknown: found.unknown };
    }
    return proofIn(body, outer.names, asserted) || unresolved(body, mask, outer.unknown);
  };
  for (const m of mask.matchAll(/(?<![.\w$])(it|test)(?![\w$])/g)) {
    let i = m.index + m[0].length;
    const space = () => { while (/\s/.test(mask[i] || '')) i++; };
    const skipType = () => {
      for (let depth = 0; i < mask.length; i++) {
        if (mask[i] === '<') depth++;
        else if (mask[i] === '>' && mask[i - 1] !== '=' && !--depth) { i++; break; }
      }
      space();
    };
    const skipGroup = () => { space(); if (mask[i] === '<') skipType(); if (mask[i] === '(') i = closing(mask, i) + 1; else if (mask[i] === '`') { const j = mask.indexOf('`', i + 1); if (j > 0) i = j + 1; } };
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

export function skips(mask) {
  const out = [...mask.matchAll(/\b(it|test|describe|context|suite)(\s*\.\s*\w+)*\s*\.\s*(skip|only)\b|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/g)]
    .map((m) => ({ from: m.index, to: m.index + m[0].length - 1, what: m[0].replace(/\s+/g, '') }));
  for (const m of mask.matchAll(/(?<![.\w$])(it|test|describe|suite)(\s*\.\s*\w+)*\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closing(mask, open);
    const stack = [];
    for (let i = open; i < end; i++) {
      if ('([{'.includes(mask[i])) stack.push(mask[i] === '{' && stack.length === 1 && /,\s*$/.test(mask.slice(Math.max(open, i - 80), i)) ? 'options' : mask[i]);
      else if (')]}'.includes(mask[i])) stack.pop();
      else if (stack.length === 2 && stack[1] === 'options' && /[\s{,]/.test(mask[i - 1])) {
        const hit = /^(skip|only)\s*:(?!\s*(false|undefined|null|0)\b)/.exec(mask.slice(i, i + 40));
        if (hit) out.push({ from: i, to: i, what: `${m[1]} { ${hit[1]}: }` });
      }
    }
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
