const EXT = [
  [/\.(js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte)$/, 'js'], [/\.rs$/, 'rs'], [/\.py$/, 'py'], [/\.(sh|bash)$/, 'sh'], [/\.gd$/, 'gd'],
];

export function langOf(path, src = '') {
  const hit = EXT.find(([rx]) => rx.test(path));
  if (hit) return hit[1];
  if (path.split('/').pop().includes('.')) return null;
  const first = src.slice(0, 120).split('\n')[0];
  if (!first.startsWith('#!')) return null;
  return /\b(ba|da|z)?sh\b/.test(first) ? 'sh' : /\bpython/.test(first) ? 'py' : /\bnode\b/.test(first) ? 'js' : null;
}

function quoted(s, i, q) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === q) return j;
    else if (s[j] === '\n') return -1;
  }
  return -1;
}

function regexEnd(s, i) {
  for (let j = i + 1, set = false; j < s.length && s[j] !== '\n'; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '[') set = true;
    else if (s[j] === ']') set = false;
    else if (s[j] === '/' && !set) return j;
  }
  return -1;
}

const BEFORE_REGEX = /(^|[^\w$.])(return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/;

function lexJs(s, comment, fill, html) {
  const stack = [];
  let last = -1;
  const template = (from) => {
    for (let j = from; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '`') { fill(from, j); return j; }
      else if (s[j] === '$' && s[j + 1] === '{') { fill(from, j); stack.push(0); return j + 1; }
    }
    fill(from, s.length);
    return s.length;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i], d = s[i + 1];
    if (/\s/.test(c)) continue;
    if (c === '/' && d === '/' && s[i - 1] !== ':') {
      let j = s.indexOf('\n', i); if (j < 0) j = s.length;
      comment(i, j); i = j; continue;
    }
    if (c === '/' && d === '*') {
      const j = s.indexOf('*/', i + 2);
      if (j >= 0) { comment(i, j + 2); i = j + 1; continue; }
    }
    if (html && c === '<' && s.startsWith('<!--', i)) {
      const j = s.indexOf('-->', i + 4);
      if (j >= 0) { comment(i, j + 3); i = j + 2; continue; }
    }
    if (c === '\'' || c === '"') {
      const j = quoted(s, i, c);
      if (j >= 0) { fill(i + 1, j); i = j; last = i; continue; }
    } else if (c === '`') { i = template(i + 1); last = i; continue; }
    else if (c === '{' && stack.length) stack[stack.length - 1]++;
    else if (c === '}' && stack.length) {
      if (stack[stack.length - 1] === 0) { stack.pop(); i = template(i + 1); last = i; continue; }
      stack[stack.length - 1]--;
    } else if (c === '/' && d !== '>') {
      const may = last < 0 || '(,=:[!&|?{};+-*%>^~}'.includes(s[last]) || BEFORE_REGEX.test(s.slice(Math.max(0, last - 11), last + 1));
      const j = may ? regexEnd(s, i) : -1;
      if (j >= 0) { fill(i + 1, j); i = j; last = i; continue; }
    }
    last = i;
  }
}

function lexRust(s, comment, fill) {
  for (let i = 0; i < s.length; i++) {
    const c = s[i], d = s[i + 1];
    if (c === '/' && d === '/') {
      let j = s.indexOf('\n', i); if (j < 0) j = s.length;
      comment(i, j); i = j;
    } else if (c === '/' && d === '*') {
      let depth = 1, j = i + 2;
      for (; j < s.length && depth; j++) {
        if (s[j] === '*' && s[j + 1] === '/') { depth--; j++; } else if (s[j] === '/' && s[j + 1] === '*') { depth++; j++; }
      }
      comment(i, j); i = j - 1;
    } else if (c === 'r' && /^r#*"/.test(s.slice(i, i + 20)) && !/\w/.test(s[i - 1] === 'b' || s[i - 1] === 'c' ? s[i - 2] || '' : s[i - 1] || '')) {
      const open = /^r(#*)"/.exec(s.slice(i, i + 20));
      let j = s.indexOf(`"${open[1]}`, i + open[0].length); if (j < 0) j = s.length;
      fill(i + open[0].length, j); i = j + open[1].length;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      fill(i + 1, j); i = j;
    } else if (c === '\'') {
      const m = /^'(\\(x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^\\'\n])'/.exec(s.slice(i, i + 14));
      if (m) { fill(i + 1, i + m[0].length - 1); i += m[0].length - 1; }
    }
  }
}

function lexHash(s, comment, fill) {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '#') {
      let j = s.indexOf('\n', i); if (j < 0) j = s.length;
      comment(i, j); i = j;
    } else if (c === '\'' || c === '"') {
      const three = c.repeat(3);
      if (s.startsWith(three, i)) {
        let j = i + 3;
        while (j < s.length && !s.startsWith(three, j)) j += s[j] === '\\' ? 2 : 1;
        fill(i + 3, j); i = j + 2;
      } else {
        const j = quoted(s, i, c);
        if (j >= 0) { fill(i + 1, j); i = j; }
      }
    }
  }
}

function lexShell(s, comment, fill) {
  const stack = [{ type: 'code', depth: 0 }];
  let docs = [];
  const push = (type) => stack.push({ type, depth: 0 });
  for (let i = 0; i < s.length; i++) {
    const c = s[i], top = stack[stack.length - 1], dq = top.type === 'dq';
    if (c === '\\') { i++; continue; }
    if (c === '\n' && docs.length) {
      let from = i + 1;
      for (const { word, tabs } of docs) {
        while (from < s.length) {
          let to = s.indexOf('\n', from); if (to < 0) to = s.length;
          const line = s.slice(from, to).replace(/\r$/, '');
          const end = (tabs ? line.replace(/^\t+/, '') : line) === word;
          if (!end) fill(from, to);
          from = to + 1;
          if (end) break;
        }
      }
      docs = []; i = from - 2; continue;
    }
    if (c === '$' && s.startsWith('$((', i)) { push('arith'); i += 2; continue; }
    if (c === '$' && s[i + 1] === '(') { push('sub'); i++; continue; }
    if (c === '$' && s[i + 1] === '{') { push('param'); i++; continue; }
    if (c === '`') { if (top.type === 'bt') stack.pop(); else push('bt'); continue; }
    if (dq) {
      if (c === '"') stack.pop(); else if (c !== '\n') fill(i, i + 1);
      continue;
    }
    if (c === '"') { push('dq'); continue; }
    if (c === '\'') {
      let j = i + 1;
      while (j < s.length && s[j] !== '\'') j += s[j] === '\\' && s[i - 1] === '$' ? 2 : 1;
      if (j < s.length) { fill(i + 1, j); i = j; }
      continue;
    }
    if (top.type === 'param') { if (c === '}') stack.pop(); continue; }
    if (c === '(') {
      if (s[i + 1] === '(' && top.type !== 'arith') { push('arith'); i++; continue; }
      top.depth++; continue;
    }
    if (c === ')') {
      if (top.depth) top.depth--;
      else if (top.type === 'sub') stack.pop();
      else if (top.type === 'arith' && s[i + 1] === ')') { stack.pop(); i++; }
      continue;
    }
    if (top.type === 'arith') continue;
    if (c === '#' && (i === 0 || ' \t\r\n;&|()'.includes(s[i - 1]))) {
      let j = s.indexOf('\n', i); if (j < 0) j = s.length;
      comment(i, j); i = j - 1; continue;
    }
    if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') { i += 2; continue; }
      const m = /^<<(-?)[ \t]*\\?(['"]?)([A-Za-z_][\w.-]*)\2/.exec(s.slice(i, i + 80));
      if (m) { docs.push({ word: m[3], tabs: !!m[1] }); i += m[0].length - 1; }
    }
  }
}

export function scan(src, lang, path = '') {
  const mask = src.split(''), bare = src.split(''), ranges = [];
  const blank = (arr, a, b, ch) => { for (let k = a; k < b && k < arr.length; k++) if (arr[k] !== '\n') arr[k] = ch; };
  const comment = (a, b) => { ranges.push([a, b]); blank(mask, a, b, ' '); blank(bare, a, b, ' '); };
  const fill = (a, b) => blank(mask, a, b, '_');
  if (lang === 'js') lexJs(src, comment, fill, /\.(vue|svelte)$/.test(path));
  else if (lang === 'rs') lexRust(src, comment, fill);
  else if (lang === 'sh') lexShell(src, comment, fill);
  else lexHash(src, comment, fill);

  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const lineOf = (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const bareText = bare.join('');
  const bareLines = bareText.split('\n');
  const comments = [];
  ranges.forEach(([a, b], id) => {
    const first = lineOf(a);
    src.slice(a, b).split('\n').forEach((part, k, all) => {
      const line = first + k;
      let text = part.trim();
      if (k === 0) text = text.replace(/^(\/\/+!?|\/\*+!?|<!--|#+!?)/, '');
      else text = text.replace(/^\*+(?!\/)/, '');
      if (k === all.length - 1) text = text.replace(/(\*+\/|-->)$/, '');
      comments.push({
        line, id, raw: part.trim(), text: text.trim().replace(/\s+/g, ' '),
        own: /^[\s{}]*$/.test(bareLines[line - 1] || ''),
      });
    });
  });
  return { mask: mask.join(''), bare: bareText, comments, lineOf };
}
