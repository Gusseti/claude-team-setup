---
description: Open the Agent Office, a local website that shows the T3 Code threads and subagents as a pixel-art office.
argument-hint: "[optional: --port <n>, or --stop to close it]"
---

Start the Agent Office and give the user its address.

1. Arguments: $ARGUMENTS. Only `--port <number>`, `--no-open` and `--stop` are options; ignore anything else. Run `node ~/.claude/office/server.mjs --detach` with those options (for `--stop` leave out `--detach`). It opens the browser by itself, keeps running in the background and the command ends at once.
2. Read its output. `Agent office: <address>` or `The office is already running: <address>` means it works. Anything else is a problem: show the user that line and what it asks for.
3. Reply with the address and one sentence: it runs only on this computer and only reads. Say that `/office --stop` closes it (with the same `--port`, if one was given). Do not read its data yourself.

Settings and privacy: `~/.claude/office/README.md`.
