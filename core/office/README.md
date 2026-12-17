# Agent Office

A small local website that shows the work in T3 Code as a pixel-art office. The Master thread is the CEO, each batch thread is a department with a manager, and each subagent is an employee at a desk. Speech bubbles say in plain words what they are doing, and each team has a name that fits its work.

## Start

- In Claude Code: `/office` (it runs in the background), and `/office --stop` to close it
- In a terminal: `node ~/.claude/office/server.mjs` (stop with Ctrl+C)

Options: `--port <n>` for another port, `--no-open` to keep the browser closed, `--detach` to run in the background, `--stop` to close a running office (with the same `--port`, if you chose one).

The address is `http://127.0.0.1:4777`. When that port is taken, the next free one is used and printed. A second start finds the running office instead of starting another. An office in the background runs until you stop it or restart the computer. It does no work while no page is open.

It needs T3 Code on the same computer and Node.js 24 or newer. Nothing has to be installed with npm. Add `?demo=1` to the address to see an invented day without T3 Code.

## What it shows

- **Today**, live, and any earlier day as a replay.
- Click a person or a department for the details. Drag to move around the room, zoom for a closer look. The room gets longer on days with many departments.
- A scoreboard, celebrations, alarms and a daily newspaper.

## Privacy

- It only reads. T3 Code's database is opened read-only, and nothing is written to it.
- The server listens on `127.0.0.1` only, so other computers cannot open it. It loads nothing from the internet and sends nothing out.
- Commands, file paths and tool names never reach the page: `friendly.mjs` says in plain words what they do. What is real: your own messages, questions to you, plain sentences from the agents, and the titles of tasks and pull requests. Passwords, tokens and keys are masked before they reach the page (`mask.mjs`). Masking works by pattern, so it can miss an unusual secret: look at the screen before you share it or take a picture.

## Settings (optional)

`~/.claude/office.json`:

```json
{
  "company": "My Company",
  "port": 4777,
  "ceoPattern": "master",
  "names": { "^Batch B12 ": "Search team" }
}
```

`ceoPattern` picks the CEO by thread title. Teams get a name from the subject of their work ("The Returns Desk"); `names` gives one a name of your own: the left side is a pattern for the thread title. A mistake in this file gives a warning and the defaults are used.

## Files

| File | Job |
|---|---|
| `server.mjs`, `day-worker.mjs` | the local web server and its background readers |
| `reader.mjs` | turns T3 Code's records into one day of office events |
| `mask.mjs` | removes secrets from every text |
| `friendly.mjs` | the words: what people say, team names and task titles; add a line or a team there |
| `public/` | the page: `state.js` (who sits where), `world.js`, `map.js`, `sprites.js` (the drawing), `paper.js` (the newspaper), `demo.js` (the invented day) |
| `test/` | `node --test "core/office/test/*.test.mjs"` from the repository root; not installed |

T3 Code's database has no public description, so an update of T3 Code can change it. The office then says what it could not read; the fix belongs in `reader.mjs`.
