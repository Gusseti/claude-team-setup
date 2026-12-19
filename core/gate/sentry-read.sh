#!/usr/bin/env bash
# sentry-read.sh: one read (GET) of the Sentry web API (owner 2026-12-16). An agent that reads errors runs nothing else (orchestrate/log-reads.md). It cannot
# change an issue: the script sends GET only, and the token it uses should be a read-only one.
# usage: bash ~/.claude/gate/sentry-read.sh '<path below /api/0/>' ['<name>=<value>' ...]
#   {org} in the path stands for TEAM_SENTRY_ORG. Values are URL-encoded here.
#   bash ~/.claude/gate/sentry-read.sh 'organizations/{org}/issues/' 'query=is:unresolved environment:staging' 'statsPeriod=24h' 'limit=10'
#   bash ~/.claude/gate/sentry-read.sh 'organizations/{org}/issues/<id>/events/latest/'
# Machine keys: TEAM_SENTRY_ORG, TEAM_SENTRY_URL (default https://sentry.io; a project in the EU region: https://de.sentry.io) and
# TEAM_SENTRY_TOKEN_FILE (a file that holds only the token). The token is never printed.
# Output: the JSON, shortened to the fields a reader needs for issues and events, at most SENTRY_READ_CHARS (20000) characters.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/config.sh"
no() { echo "sentry-read: $1" >&2; exit 2; }
path="${1:-}"; [ $# -gt 0 ] && shift
[ -n "$path" ] || no "name a path below /api/0/"
case "$path" in *://*|*..*|/*|*' '*|*\?*) no "the path is relative, without '..', '?' or a space; parameters are name=value arguments" ;; esac
[ -n "${TEAM_SENTRY_ORG:-}" ] || no "TEAM_SENTRY_ORG is not set (gate/team-setup.env)"
[ -r "${TEAM_SENTRY_TOKEN_FILE:-}" ] || no "no token yet: TEAM_SENTRY_TOKEN_FILE does not name a readable file"
url="${TEAM_SENTRY_URL:-https://sentry.io}"
case "$url" in https://*) ;; *) no "TEAM_SENTRY_URL must start with https://" ;; esac
path="${path//\{org\}/$TEAM_SENTRY_ORG}"
q=(); for a in "$@"; do case "$a" in -*) no "unknown option '$a'" ;; *=*) q+=(--data-urlencode "$a") ;; *) no "'$a' is not name=value" ;; esac; done
# The header comes from standard input (-K -), so the token is in no process list.
out="$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n ' < "$TEAM_SENTRY_TOKEN_FILE")" \
  | curl -sS --max-time 30 -K - -G "${q[@]}" -w '\n%{http_code}' "${url%/}/api/0/$path" 2>&1)"
code="${out##*$'\n'}"; out="${out%$'\n'*}"
[ "$code" = 200 ] || { echo "sentry-read: HTTP $code: $(printf '%s' "$out" | head -c 300)" >&2; exit 1; }
printf '%s' "$out" | node -e '
const j = JSON.parse(require("fs").readFileSync(0, "utf8")), max = Number(process.argv[1]);
const issue = (i) => ({ id: i.id, shortId: i.shortId, title: i.title, culprit: i.culprit, level: i.level, status: i.status, count: i.count, users: i.userCount, firstSeen: i.firstSeen, lastSeen: i.lastSeen, project: i.project && i.project.slug });
const frame = (f) => `${f.filename || f.module || "?"}:${f.lineNo || "?"} ${f.function || ""}`.trim();
const event = (e) => ({ id: e.eventID, title: e.title, date: e.dateCreated, release: e.release && (e.release.version || e.release), tags: (e.tags || []).filter((t) => /^(environment|release|url|transaction|level|runtime)$/.test(t.key)).map((t) => `${t.key}=${t.value}`),
  errors: (e.entries || []).filter((x) => x.type === "exception").flatMap((x) => (x.data.values || []).map((v) => ({ type: v.type, value: String(v.value || "").slice(0, 400), frames: ((v.stacktrace || {}).frames || []).slice(-12).reverse().map(frame) }))) });
const one = (x) => (x && x.eventID ? event(x) : x && x.shortId ? issue(x) : x);
const t = JSON.stringify(Array.isArray(j) ? j.map(one) : one(j), null, 1);
console.log(t.length > max ? t.slice(0, max) + `\n... cut at ${max} of ${t.length} characters: ask for fewer` : t);
' "${SENTRY_READ_CHARS:-20000}" | bash "$here/mask-secrets.sh"
