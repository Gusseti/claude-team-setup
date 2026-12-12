#!/usr/bin/env bash
# mask-secrets.sh: the one masking filter for the output of a live check or an E2E run (owner 2026-12-09, learn B739-1).
#
#   <command> 2>&1 | bash ~/.claude/gate/mask-secrets.sh
#
# It passes its input on line by line and replaces with `***`:
#   - every value of the secrets folder: in each file there, the value of a `key=value` line whose key holds
#     `password`, `api_key` (also `apikey`, `api-key`) or `token`, and the one line of a file that holds a bare value;
#   - the value of any `key=value` or `"key": "value"` in the input itself whose key holds one of those words.
# The secrets folder is ~/.claude/secrets; MASK_SECRETS_DIR names another one (the self-test uses a folder of dummy
# values). The files are read, never printed. A value shorter than 4 characters is not masked: it would blank
# ordinary text. A missing folder masks by key only.
# The command before the pipe still gets a secret only through "$(cat <file>)" or "< <file>" (house rules,
# "Databases"); this filter is the second line of defence for what that command then prints.
set -u
dir="${MASK_SECRETS_DIR:-$HOME/.claude/secrets}"
command -v cygpath >/dev/null 2>&1 && dir="$(cygpath -w "$dir")"
exec node -e '
const fs = require("fs"), path = require("path");
const KEY = /pass(?:word|wd)|api[_-]?key|token/i;
const vals = new Set();
try {
  for (const f of fs.readdirSync(process.argv[1])) {
    let text;
    try { text = fs.readFileSync(path.join(process.argv[1], f), "utf8"); } catch { continue; }
    const ls = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (ls.length === 1 && !ls[0].includes("=")) vals.add(ls[0]);
    for (const l of ls) {
      const m = /^(?:export\s+)?([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(l);
      if (m && KEY.test(m[1])) vals.add(m[2].replace(/^(["\x27])(.*)\1$/, "$2"));
    }
  }
} catch { /* no folder: mask by key only */ }
const list = [...vals].filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
const PAIR = /([A-Za-z0-9_.-]*(?:pass(?:word|wd)|api[_-]?key|token)[A-Za-z0-9_.-]*["\x27]?\s*(?:=|:\s*(?=["\x27]))\s*["\x27]?)([^\s"\x27,;&]+)/gi;
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  for (const v of list) line = line.split(v).join("***");
  console.log(line.replace(PAIR, "$1***"));
});
' "$dir"
