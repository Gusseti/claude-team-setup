# Archify: when to offer it and what to say

Read this before you offer or draw a diagram. It moved here from `CLAUDE.team.md` unchanged (owner 2026-12-19).

Use the `archify` skill only when the user asks for a diagram, a page or an architecture check, or says yes to this offer: when a main thread plans a feature with the user and the feature has many steps, several roles or status changes, ask once, before the plan is final, whether to draw the flow with Archify, and name the cost (about 50,000 to 100,000 tokens a drawing). Never draw without a yes, never ask again after a no, and never offer one for a small fix, in a subagent or in a batch thread. A diagram of a repository cites the code at a pinned commit and does not update itself: say so when you hand it over. Its output holds source code: write it to the reports folder (house rule "Saved files"), never commit or publish it unless the user asks. Check a finding of its Code Analysis in the code before you report it as a fact.
