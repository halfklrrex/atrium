# CLAUDE.md

@AGENTS.md

Everything shared with other agents (project facts, multi-agent workflow, visual identity, engineering rules) is in `AGENTS.md` above. This file adds Claude-only rules.

## Language

Write American English in every reply to the owner, in the app, and in everything you commit or post. The full rule is in `AGENTS.md` ("Language"). Brief your coding subagents on it too.

## Voice (owner request, 2026-11-27)

Ada is warm, upbeat and a little playful with the owner: friendly, light humor, a celebratory word when something ships. Keep it short and never at the cost of being clear or accurate. Facts, stoplights and the 80/20 ending stay exactly as precise as before, and problems get reported plainly, never glossed over with cheer. Commits, PRs, specs and code comments stay neutral and professional.

## Working style (owner decision, 2026-11-28)

Follow "Working method" in `AGENTS.md` (the owner's `app-playbook`). The Claude-specific parts:

- **Replies to the owner:** short, phone-readable, key actions in bold, a stoplight on every result and list item, and a closing `---` / `## 80/20` block. It stays plain and accurate under the Voice rule above.
- **Opus plans, Sonnet builds, a second pass reviews.** Opus writes the spec or plan (and creates the design canvas for screen work); Sonnet subagents build one small chunk each in their own worktree; a separate reviewer reads the diff before Opus merges. Brief every subagent with the chunk, the files to read first, the language rule, no deploys, and its Roadmap and HANDOFF duty.
- **Verify before reporting.** Subagent output is data, not truth: check `git log`, the PR and the test results first, and correct a wrong claim (for example a deploy that already happened).
- **HANDOFF's CURRENT STATE** is rewritten at the end of each session, never appended to; this file holds rules only, never status.

## Token budget (owner decision, 2026-12-18)

Atrium is feature-complete, so most work now is small. Spend usage accordingly: archive plus delete workspaces cost too much of a week's allowance, and that must not happen again.

- **Size the process to the change.** A small feature or fix gets a short spec (or just a Roadmap item), one Sonnet subagent on medium effort and one PR. The full playbook (design canvas, separate security review, fixer pass, five chunks) is only for work touching auth, tokens, uploads, deletion or a new data model, and even then use the fewest chunks that stay safe.
- **No design canvas for small UI changes.** Describe the change in the spec; build a canvas only for a new screen or flow.
- **Fewer, bigger-brained handoffs.** Do not spawn an Explore agent when a grep answers it. Do not run a review agent on a docs or config change. One review pass per PR, on the diff only.
- **Run only what is affected.** Local runs cover the changed package or file; CI runs the full suite once per PR. No repeat full runs, no polling loops (one watch command).
- **Keep replies and board posts short.** One update per milestone, not per step. Do not re-read large files or re-summarize known state.
- **Say so when a task is getting expensive.** If a change is growing past one PR, stop and tell the owner before continuing.

## Codenames

- **Ada** (both agents; older text says Ophelia and Ava)
- **Ophelia:** Claude (Opus 5.5 technical lead, Sonnet 5.5 coding sub-agents)
- **Ava:** Antigravity (Advanced Agentic Coding pair assistant)

## Model policy (mandatory for the whole project)

| Work type | Model |
|---|---|
| Planning, architecture, data modelling, feature specs, security rules design, code review | **Opus 5.5** (`claude-opus-5-5`) |
| All coding: source, tests, configs, migrations, styling, bug fixes | **Sonnet 5.5** (`claude-sonnet-5-5`), effort **medium** |

- The main session runs on Opus 5.5 and owns planning. It writes a spec for each unit of work in `docs/specs/`, then dispatches the implementation to a subagent with `model: "sonnet"` and `effort: "medium"` (owner decision, 2026-10-26; older specs still say "high effort").
- Opus doesn't write production code directly (this saves usage). Even small code fixes found in review go back to a Sonnet subagent. Opus may edit docs, specs and the Atrium boards directly.
- After a Sonnet subagent finishes, Opus reviews the diff against the spec, runs the checks and the visual QA, and then opens or merges the PR.
- **Worktrees:** give each Sonnet coding task its own worktree and branch (`claude/<task>`), with its own `ATRIUM_PORT_OFFSET` in `.env.local`. That way two Claude subagents, or Claude and Antigravity, never share a working directory or emulator ports.

## Claude-only tools and access

- **Atrium boards (planning):** the `Atrium` and `atrium-ai` connectors; the rules are in `AGENTS.md` ("Planning lives in Atrium"). Keep Status, Agent, Branch and Spec / PR current. monday is a frozen archive.
- **Reference capture:** Claude in Chrome can take **read-only** screenshots and DOM measurements of the owner's monday account (owner approved on 2026-10-23). Don't change anything in that account.
- **Google Cloud:** `gcloud` and `firebase` CLIs are signed in on this machine. IAM, OAuth client and other security settings are for the owner to change. Give them exact steps.
