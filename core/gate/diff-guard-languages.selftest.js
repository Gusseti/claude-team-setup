const assert = require('node:assert');
const { run } = require('./diff-guard-fixture.js');

const lines = (...l) => `${l.join('\n')}\n`;

run('diff-guard-languages.selftest', {}, ({ pr, red, green }) => {
  pr({
    'src/lib.rs': lines('fn main() {', '    // says hello', '    /* a /* nested */ one */', '    let x = 1; // one', '}'),
    'tool.py': lines('x = 1', '# sets y', 'y = 2  # to two'),
    'run.sh': lines('#!/usr/bin/env bash', 'set -u', '# go there', 'cd /tmp # now'),
    'player.gd': lines('extends Node', '## The player.', 'var hp = 1 # hit points'),
    'bin/tool': lines('#!/usr/bin/env bash', 'echo 1 # one'),
  });
  red([
    /^COMMENT src\/lib\.rs:2: 2 added comment lines \("says hello"\)/m, /^COMMENT src\/lib\.rs:4: an added comment/m,
    /^COMMENT tool\.py:2: an added comment \("sets y"\)/m, /^COMMENT tool\.py:3: an added comment/m,
    /^COMMENT run\.sh:3: an added comment \("go there"\)/m, /^COMMENT run\.sh:4: an added comment/m,
    /^COMMENT player\.gd:2: an added comment/m, /^COMMENT player\.gd:3: an added comment/m, /^COMMENT bin\/tool:2: an added comment/m,
  ]);

  pr({
    'src/lib.rs': lines('fn f<\'a>(s: &\'a str) -> char {', '    let a = "// no"; let b = r#"/* "no" */"#; let c = \'"\';', '    // why: the driver reads this byte first', '    c', '}'),
    'tool.py': lines('#!/usr/bin/env python3', '# -*- coding: utf-8 -*-', 'a = "# no"', 'b = """', '# still no', '"""', 'import os  # noqa: F401'),
    'run.sh': lines('#!/usr/bin/env bash', '# shellcheck disable=SC2086', 'echo "# no $(echo "# no")" \'# no\' $# ${#1} a#b $((1<<2))', 'cat <<\'EOF\'', '# a heading of the text', 'EOF', 'echo ${1#x}'),
    'player.gd': lines('extends Node', '#region moves', 'var a = "# no"', '# gdlint: disable=max-line-length', '#endregion'),
  });
  assert.doesNotMatch(green(), /^COMMENT/m);

  const help = ['# tool.sh [--x]: does one thing', '#', '#   --x  the other thing'];
  pr({
    'help.sh': lines('#!/usr/bin/env bash', ...help, 'set -u', 'case "${1:-}" in -h) sed -n \'2,/^set /{/^#/s/^# \\{0,1\\}//p}\' "${BASH_SOURCE[0]}"; exit 0 ;; esac'),
    'help.mjs': lines('#!/usr/bin/env node', '// help.mjs [--x]', 'import fs from "node:fs";', 'import { fileURLToPath } from "node:url";', 'console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8"));'),
  });
  green();
  pr({ 'help.sh': lines('#!/usr/bin/env bash', ...help, 'set -u', 'echo "$(dirname "$0")"; cat "$(dirname "$0")/x"') });
  red([/^COMMENT help\.sh:2: 3 added comment lines/m]);
  pr({ 'help.sh': lines('#!/usr/bin/env bash', ...help, 'set -u', 'grep "^#" "$0"', '# not part of the help') });
  red([/^COMMENT help\.sh:7: an added comment/m]);

  pr({
    'a.sh': lines('v="$(case "$1" in a) echo "x # y" ;; *) echo \'z # w\' ;; esac)"', 'w=$(case $1 in', '  a) echo "a # b" ;;', '  (b) echo c ;;', 'esac)', 'echo "$w # not"'),
    'b.sh': lines('cat <<"X Y"', '# kept text', 'X Y', 'cat <<\'!\'', '# kept text', '!', 'cat <<!', '# kept text', '!', 'cat <<\\END-1', '# kept text', 'END-1'),
    'a.py': lines('a = f"{d["a#b"]}"', 'b = f\'{x:#x} {{#}}\'', 'c = rf"{d["#"]}"', 'e = f"""{d["""#"""]}', '# kept text', '"""'),
    'src/a.tsx': lines('export const A = () => <p>use // for notes</p>;', 'export const B = () => (', '  <p>', '    one // two', '  </p>', ');'),
    'src/a.vue': lines('<template>', '  <p>a // b</p>', '</template>', '<style lang="scss">', '.a { color: red } // c', '</style>'),
    'src/a.svelte': lines('<p>a // b</p>'),
  });
  assert.doesNotMatch(green(), /^COMMENT/m);

  pr({
    'a.sh': lines('v="$(case "$1" in a) echo 1 ;; esac)" # after the case', 'w=$(echo case) # after a word', 'x="$(echo esac)" # after another'),
    'b.sh': lines('cat <<"X Y"', 'text', 'X Y', '# after the text'),
    'a.py': lines('a = f"{d["k"]}"  # after the string'),
    'src/a.tsx': lines('const a = 1; // <p>one</p>', '// <p>two</p>', 'const b = 2; // three'),
    'src/a.vue': lines('<template><p/></template>', '<script setup lang="ts">', 'const a = 1; // in the script', '</script>'),
  });
  red([
    /^COMMENT a\.sh:1: an added comment \("after the case"\)/m, /^COMMENT a\.sh:2: an added comment/m, /^COMMENT a\.sh:3: an added comment/m,
    /^COMMENT b\.sh:4: an added comment/m, /^COMMENT a\.py:1: an added comment \("after the string"\)/m,
    /^COMMENT src\/a\.tsx:1: an added comment/m, /^COMMENT src\/a\.tsx:2: an added comment/m, /^COMMENT src\/a\.tsx:3: an added comment/m,
    /^COMMENT src\/a\.vue:3: an added comment \("in the script"\)/m,
  ]);
});
