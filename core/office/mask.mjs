// Hides secrets in text before it is shown. Everything the office shows goes through mask().
// Every pattern has a bounded repeat or a single pass, so time stays linear in the input length.

const HIDDEN = '***';
const MAX_INPUT = 4000; // only this much is looked at; the office shows at most 160 characters

const KEY_WORDS = 'password|passwd|passord|passphrase|losenord|lösenord|haslo|hasło|pwd|token|secret|api[_ -]?key|access[_-]?key|private[_-]?key'
  + '|(?:account|encryption|signing|shared|master|auth|license)key|[_-]key|credentials?|authorization|connect\\.sid';
// short names that are also ordinary words or parts of words: only as a whole word or after _ or -
const SHORT_WORDS = '(?:[\\w-]{0,30}[_-])?(?:pass|session|sid|auth)';
// value: a quoted string (also one inside escaped JSON), to its end or the end of the text; else up to the next space
const QUOTED = '\\\\"(?:\\\\{3}"|[^\\\\]|\\\\(?!")){0,4000}(?:\\\\"|$)|\\\\{1,3}"[\\s\\S]{0,4000}?(?:\\\\{1,3}"|$)|"(?:[^"\\\\]|\\\\[\\s\\S]){0,4000}(?:"|$)|\'[^\']{0,4000}(?:\'|$)';
const VALUE = `${QUOTED}|\\S{1,4000}`;
const Q = '(?:\\\\{0,3}["\'])?'; // a quote round the key, perhaps escaped
const SEP = '\\*{0,2}\\s*(?:=>|:=|={1,3}|:)\\s*\\*{0,2}\\s*'; // also a key in bold Markdown

const RULES = [
  // private key blocks (to the end marker, or to the end of the text when cut off)
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, HIDDEN],
  // user:password@ (the password may hold / or @) or token@ in a URL
  [/(\b[a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/:@]{0,100}:[^\s"'<>]{1,300}@/gi, `$1${HIDDEN}@`],
  [/(\b[a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/@]{1,200}@/gi, `$1${HIDDEN}@`],
  // Authorization and Cookie headers: everything up to the closing quote or the end
  [new RegExp(`((?:authorization|cookie)${Q}\\s*[:=]\\s*${Q})(?:="[^"]{0,4000}"|[^"'\\\\]){1,4000}`, 'gi'), `$1${HIDDEN}`],
  // Bearer tokens
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  // Basic credentials: only a base64-looking word (the plain word "basic" is common)
  [/\b(Basic)\s+([A-Za-z0-9+/]{8,}={0,2})/gi, (m, w, v) => (/[0-9+/=]/.test(v) ? `${w} ${HIDDEN}` : m)],
  // key=value, key: value and "key": "value" (also a flag such as --password=x)
  [new RegExp(`([\\w-]{0,30}(?:${KEY_WORDS})[\\w-]{0,30})(${Q}${SEP})(?:${VALUE})`, 'gi'),
    (m, key, sep) => (/tokens$/i.test(key) ? m : `${key}${sep}${HIDDEN}`)],
  // the short names; "pass: 58" is a test count
  [new RegExp(`(^|[^\\w-])(${SHORT_WORDS})(${Q}${SEP})(${VALUE})`, 'gi'),
    (m, before, key, sep, value) => (/^pass$/i.test(key) && /^\d{1,5}\W{0,3}$/.test(value) ? m : `${before}${key}${sep}${HIDDEN}`)],
  // dbPass: x (camel case, so that "bypass: x" stays)
  [new RegExp(`([a-z](?:Pass|Auth))(${Q}${SEP})(?:${VALUE})`, 'g'), `$1$2${HIDDEN}`],
  // "the password is x" and password `x`
  [new RegExp(`\\b((?:password|passord(?:et)?|passphrase|pwd)\\s+(?:(?:is|er):?\\s+|(?=\\x60)))(?:${VALUE})`, 'gi'), `$1${HIDDEN}`],
  // <password>x</password>
  [/(<[\w:-]{0,30}(?:password|passwd|pwd|token|secret|key)[\w-]{0,30}>)[^<]{1,4000}/gi, `$1${HIDDEN}`],
  // command flag with the value in the next word: --password x, --token 'x'
  [new RegExp(`(--[\\w-]{0,30}(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key)[\\w-]{0,10})\\s+(?!-)(?:${VALUE})`, 'gi'), `$1 ${HIDDEN}`],
  // mysql -p'x' and -px, sshpass -p x, redis-cli -a x, curl -u user:x and --user user:x
  [/(^|\s)-p(?=['"])(?:'[^']{0,4000}(?:'|$)|"[^"]{0,4000}(?:"|$))/g, `$1-p${HIDDEN}`],
  [/(\b(?:mysql|mariadb)[\w-]{0,20}\b[^|;]{0,300}?\s-p)[^\s*]\S{0,4000}/g, `$1${HIDDEN}`],
  [new RegExp(`(\\bsshpass\\s+-p\\s*|\\bdocker\\s+login\\b[^|;]{0,200}?\\s-p\\s*|\\bredis-cli\\b[^|;]{0,200}?\\s-a\\s+)(?:${VALUE})`, 'g'), `$1${HIDDEN}`],
  [new RegExp(`(^|\\s)(-u\\s*|--(?:proxy-)?user[\\s=]+)(?:(?=["'])(?:${QUOTED})|[^\\s:]{1,100}:\\S{1,4000})`, 'g'),
    (m, before, flag) => (m.includes(':') ? `${before}${flag}${HIDDEN}` : m)],
  // known token shapes
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, HIDDEN],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, HIDDEN],
  [/\bglpat-[A-Za-z0-9_-]{8,}/g, HIDDEN],
  [/\b(?:npm|hf)_[A-Za-z0-9]{20,}/g, HIDDEN],
  [/\bwhsec_[A-Za-z0-9]{8,}/g, HIDDEN],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, HIDDEN],
  [/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDDEN],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDDEN],
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{0,}/g, HIDDEN],
  // e-mail addresses
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}/g, `${HIDDEN}@${HIDDEN}`],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

// Long hex or base64 words. Not a git SHA after the word "commit", not a UUID, not a path or a slug.
function longRun(run, offset, text) {
  if (UUID.test(run)) return run;
  if (/^[0-9a-f]+$/i.test(run)) {
    const sha = (run.length === 40 || run.length === 64) && /commit\s*$/i.test(text.slice(Math.max(0, offset - 12), offset));
    return sha ? run : HIDDEN;
  }
  if (!/\d/.test(run) || !/[A-Za-z]/.test(run)) return run;
  const separators = run.split(/[-_/]/).length - 1;
  // random base64 has few separators; a path or a dashed name has one every few characters
  return separators * 8 < run.length ? HIDDEN : run;
}

export function mask(text) {
  let out = String(text ?? '').slice(0, MAX_INPUT);
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out.replace(LONG_RUN, longRun);
}

// One line, secrets hidden, at most `max` characters. Masks first, then cuts.
export function oneLine(text, max = 160) {
  const line = mask(String(text ?? '').slice(0, 8000).replace(/\s+/g, ' ').trim());
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}
