# AGENTS.md — shared rules for every AI agent working on Atrium

Both Claude Code (`CLAUDE.md` adds Claude-only rules on top) and Antigravity read this file. Plain-language overview for the owner: `docs/WORKFLOW.md`.

## Project

Atrium: a personal, self-hosted work-management app modelled on monday.com's top-tier feature set and in-app visual style. Hosted on Firebase. Not monetised. Users are the owner plus invited family and friends, all signing in with Google. Any user can create unlimited workspaces.

- **GitHub:** https://github.com/halfklrrex/atrium (**public** since 2026-10-26). `main` is the live site. The history and PRs from before that date are in a private archive repo that only the owner and the lead can open.
- **Firebase project:** `atrium-board` (Blaze plan).
- **Regions:** Firestore `eur3` (permanent), Storage `europe-west1`, Functions `europe-west1`.
- **Firestore database:** the **named** database `atrium-1` (`eur3`, scheduled backups on). The project's `(default)` database (`nam5`) is unused legacy; leave it alone. The id lives in one constant, `FIRESTORE_DATABASE_ID` in `packages/shared/src/firebase-env.ts`: the web app, the functions (admin client **and** every Firestore trigger's `database` option), the scripts and the test seeds import it, and `scripts/database-id.test.mjs` fails on a hard-coded id or a Firestore client or trigger without it. `firebase.json` can't import it, so it lists the same id in the array form of `firestore` (a test keeps the two equal).
- **Canonical URL:** https://atrium-workboards.web.app. `atrium-board.web.app` 301-redirects to it.
- **Web config:** this is public by design. It lives in `apps/web/src/lib/firebase.ts`, with `authDomain` set to `atrium-workboards.web.app`.
- **Architecture:** `docs/architecture.md`. Per-epic specs are in `docs/specs/`.

## Planning lives in Atrium (owner decision, 2026-12-09)

Planning moved from monday.com into Atrium itself: workspace "Atrium Workboards". Ids are in `.private/project-ids.md` (gitignored, local only). **The monday boards are a frozen archive: don't write to them.**

- **Two connectors.** `Atrium` (`/mcp`) acts as the owner; `atrium-ai` (`/mcp-ai`) acts as the AI's own account. **Post every update and reply with `atrium-ai`**, unsigned (the account says who wrote it). Reading and setting columns works with either. If `atrium-ai` isn't available in a session, don't post as the owner: put the note in the item's Scope, tell the owner in chat, and post it later. See `docs/mcp-connector.md`.
- **The AI's name is Ada** (owner decision, 2026-12-08). Where older text says Ophelia (Claude) or Ava (Antigravity), it means the same two agents. The board's Agent column keeps Claude / Antigravity.

- **Roadmap** board: groups are phases (P0–P11, plus VF for visual fidelity) and items are epics. Columns: **Actionable**, Status, Priority, Area, Scope, Spec / PR, **Agent**, **Branch**.
- **Actionable** (owner decision, 2026-10-26) shows at a glance whose move it is on an item. It has three values: red **Yes**, purple **Agents** and blue **No**.
  - Set **Yes** whenever you leave the owner something to read or do on an item: a question or comment, a request to check a live feature (every move to In review), a decision, or a step only the owner can run.
  - The owner sets **Agents** after answering or acting on a Yes, so it's back with the agents. Agents pick these up at the start of each session (see below).
  - Set **No** once it's handled: you've acted on the owner's answer, or the owner has signed the item off.
  - When the owner asks a question on an item, reply on it, then set Yes if your reply needs their answer or action, and No if it doesn't.
  - A Yes always comes with an update on the item saying exactly what's needed, so the owner never has to guess.
- **Decisions & Questions** board: the architecture decision log. Accepted decisions are binding.

## Who's who: Ophelia (Claude Opus 5.5) leads, Ava (Antigravity) pairs (owner decision, 2026-10-24)

Two AI agents build Atrium side by side, known by their official project codenames:

- **Codename: Ophelia** — **Claude** (Claude Code; Opus 5.5 plans and reviews, Sonnet 5.5 sub-agents code). **Ophelia is the technical lead**, directly under the owner, who has the final say on everything.
- **Codename: Ava** — **Antigravity** (Advanced Agentic Coding assistant). Implements assigned features and epics in direct pair programming with the owner. Ava is meant to work using subagents so she can tackle multiple problems at once, research dependencies in parallel, and keep her main context clean; she should always work in subagents whenever helpful.
  - **Subagent models** (owner decision, 2026-10-28). Every subagent that writes or edits code, tests, configs, rules or migrations runs on **Gemini 4 Argon**, like Ava herself. Gemini 3.8 Flash is only for read-only work: searching the codebase, reading docs, summarising files. Rework found in review costs more than the stronger model.
    - **Fallback** (owner decision, 2026-10-28): when Argon usage runs out, Ava and her coding subagents switch to **Claude Sonnet** in Antigravity, never to Flash. Say which model wrote the code in the PR description.
  - **Splitting the work:** give each subagent its spec section, the files it may touch and the rules that apply, and never let two subagents edit the same file at once. Ava reviews each subagent's work against the spec and runs the checks before she commits.
- Both agents are referred to as **she/her** (owner preference). Codenames were renamed from Iris/Aisling and then Olivia on 2026-10-24; older notes may still use the old names.

- **Architecture and specs:** Ophelia (Opus) owns the architecture (`docs/architecture.md`), the decisions on the Decisions board, and the standards in this file. If Ava (Antigravity) wants to change any of these, she raises it with the owner first; she doesn't change them unilaterally.
- **Reviews:** every Ava PR is reviewed by Ophelia before it merges. Ophelia can approve it, request changes in PR comments, or decline it.
- **Ophelia may change Ava's work** when she judges that necessary: correctness, security, the architecture or visual fidelity. Ophelia can push fixes to an `ag/*` branch, or fix things on `main` after a merge. She explains what she changed and why in a PR comment.
- **When Ophelia changes an `ag/*` branch,** Ava must pull or rebase that branch before continuing (`git fetch && git rebase origin/<branch>`). She must not overwrite those commits with a force-push.
- **Review comments:** Ava follows Ophelia's review comments on her PRs. If she disagrees, she replies on the PR, and the owner decides.
- **Precedence:** where this file, Ophelia's specs or Ophelia's review comments conflict with Ava's own preferences or defaults, they take precedence. Only the owner's instructions outrank them.

## Start of every session (mandatory, before any new work)

The agents can't message each other. **Pull-request comments are the channel**: reviews, requests and answers all go there. So each session starts by catching up:

1. **Sync:** run `git fetch origin`. Rebase your branches on `origin/main` (or start fresh from it), then **re-read this file**. Rules change.
2. **Check your open PRs:** list them with `gh pr list --repo halfklrrex/atrium --author @me`. For each one, read the review comments and new commits with `gh pr view <n> --repo halfklrrex/atrium --comments`.
   - Commits from the other agent on your branch? Pull them (`git pull --rebase`). Never force-push over them.
3. **Review feedback comes first.** Address every requested change before starting anything new.
4. **Close the loop:** reply on the PR with what you changed ("Fixed in `<sha>`: …"). If you disagree with a request, reply with your reasoning, and the owner decides. Push, make sure CI is green, then set the Roadmap item back to **Pending Merge**.
5. **Check the bug inbox.** On the Atrium Roadmap, the **🐞 Bugs** group has an item called "🐞 Bug inbox: Master Comment" (id in `.private/project-ids.md`), where the owner posts each bug as an update. For every update without a reply:
   - reply on it to acknowledge it
   - create a bug item in the Bugs group with a clear title, the details and the screenshot reference, and set Agent, Branch and Status
   - link that item in your reply

   Split the bugs sensibly between the agents: take ones in your own area, and leave a note if the other agent owns that code. Bug fixes follow the normal PR flow. Reply on the owner's update when the fix is live. If you can't reach Atrium, ask the owner to paste the new bug-inbox updates for you.

6. **Check Actionable = Agents.** On the Roadmap, find the items whose Actionable is **Agents**: the owner has answered or acted on them. Read the newest updates on each item in your area and act on them: sign the item off, fix what they found, or reply. Then set Actionable to No (handled) or Yes (you need something more from them).
7. **Only then start new work**, after checking what's in flight. Open bugs rank above new features unless the owner says otherwise.

**Ophelia (Claude Opus, as lead):** at the start of each session, she also checks every open PR from either agent for new commits or replies, re-reviews what changed, and merges what's ready.

## Working method: design first, plan, build in chunks, review, report short (owner decision, 2026-11-28)

The owner's `app-playbook` is how we work on every epic. Where it conflicts with a rule elsewhere in this file, **this file wins** (for example the Actionable values stay Yes / Agents / No, coding agents commit from their own worktree, and nothing deploys from a working copy).

1. **Design first.** Any epic that adds or changes a screen gets a **design canvas** (an Artifact of type Design: the lead calls the Artifact tool with `action: quickstart`, `intent: design`) before the build spec is final. It shows each theme (light, dark), each width (phone, tablet, desktop) and the empty, loading and error states, built from Vibe and the Atrium tokens. Link it from the spec and the Roadmap item, set Actionable = Yes, and build only after the owner approves it. Canvases are private by default and use fictional names. **No helper text under controls**: fix the design instead. Backend-only epics skip the canvas.
2. **Plan, then build in small chunks.** An Opus planner writes the plan or spec first: owner answers on top, a chunk table (scope, who, size, depends on, deploy needed), data and rules changes, one recommendation per decision, risks, a test plan, and what can't be verified without the owner's real device or account. Each chunk is small, has its own tests, runs its new tests repeatedly (about 10 times) to prove they aren't flaky, formats only its own files, and ends in one commit that adds only its own files (never `git add -A`). Keep each file's existing line endings.
3. **Close every milestone with a review.** Anything touching auth, tokens, uploads, caching or an API gets a separate read-only review before it merges, then a fixer pass; fix Critical, High and Medium findings and record why anything is skipped. Say plainly what is **not** verified, and give the owner short checks for it on the Roadmap item.
4. **CURRENT STATE is always true.** At the end of every session, **rewrite** (don't append to) the "CURRENT STATE" section at the top of `HANDOFF.md`: what is live, what waits on the owner, what waits on the agents, known leftovers. Label older "Next" text superseded the day it stops being true. Reconcile the Atrium boards against it.
5. **Check agent claims.** A subagent's report is model output: confirm it with `git log`, `gh pr view` and the real test output before calling something done.
6. **Reports to the owner are short.** Plain words, key actions in bold, a stoplight on each result and list item (green = done and checked, yellow = something unverified or a small owner step, red = blocked or broken), and a closing `---` with a `## 80/20` section (Result, Next as numbered owner actions, Decide, Watch out, Git when a repo changed). Give a recommendation, not a menu. If an earlier note was wrong, say so.
7. **Habits.** Never print secrets and ask before reading one. A closed topic stays closed. For performance work, measure the causes first, then fix in layers (persist what is known, cache what is immutable, ship less). Read the screenshot attached to a bug report before guessing.

## Fast merges (owner decision, 2026-11-29)

Merging used to take 20 to 40 minutes per PR. The time is GitHub's servers, not the owner's Mac: CI takes about 8 to 10 minutes (the unit tests alone are about 5), then every merge to `main` runs a full deploy of 8 to 17 minutes, even for a docs-only change. Ava is not active, so the "other agent" steps (PR-comment handoffs, `ag/*` rebases) are dormant until she is back. To stay fast:

1. **Docs-only PRs merge at once, without waiting for CI.** A docs-only PR touches only `*.md`, `docs/**` and `HANDOFF.md` (no code, config, workflows or snapshots). Before merging, run `pnpm exec prettier --check` on the changed files (lint's only docs check), then `gh pr merge --rebase`. Spec and plan PRs count as docs-only.
2. **Batch the paperwork.** One HANDOFF and one board pass per session, at the end (or at a real milestone), not one PR per merged PR. The CURRENT STATE rewrite is the only mandatory one.
3. **Code PRs keep the CI gate** (a bad merge deploys to production). Run the full local suite **once** before opening the PR; while iterating run only the affected tests (a single package or file). Re-run the 10x flake check only for new or changed tests, never the whole suite. Don't start a second full run while one is going.
4. **Don't wait idle.** After pushing a code PR, start the next independent task (a spec, a canvas, a review) and come back when CI is done. Use one watch command for CI, never a polling loop.
5. **Open work in parallel, merge in order.** Run at most two or three coding agents at once (more makes the machine and the test suites slow); merge hot-spot PRs one at a time.

**CI speedups (done 2026-11-29):** docs-only changes (`docs/**`, `HANDOFF.md`, `AGENTS.md`, `CLAUDE.md`) skip both CI and the deploy; the checks run as parallel jobs (`static`, three `unit-web` shards, `unit-rest`, `rules`) and a final `verify` job keeps the single check name; the baselines workflow timeout is 60 minutes. `pnpm test` still runs everything locally; `pnpm test:rest` is the non-web part CI uses.

## Keep HANDOFF.md and the Atrium boards up to date, constantly (owner decision, 2026-11-14)

The documentation must always match the latest changes. Update as you go, not at the end of the session:

- **Atrium boards:** every time something changes (claim, status, PR opened or merged, question, fix live), update the Roadmap item the same moment: Status, Actionable, Agent, Branch, Spec / PR, plus an update saying what changed. Reply on the bug-inbox update too.
- **HANDOFF.md:** whenever the live state, the open work, the queue or a standing fact changes (a PR merges, something goes live, an owner decision lands), edit its "Current state", "Open work" and "Notes index" in the same PR or straight after the merge. Don't let it describe things that are no longer true.
- **Handoff notes:** keep your `docs/handoff/YYYY-MM-DD-<agent>-<task>.md` current during the session, not only at the end (see rule 8 below).
- **A PR isn't ready** until the Roadmap and `HANDOFF.md` reflect it.

## Multi-agent workflow (mandatory)

1. **Claim before you start.** On the Roadmap item, set **Agent** (Claude / Ophelia or Antigravity / Ava), **Branch**, and Status = Planning or Building. Never start an item another agent has claimed. Don't take two items that change the same screen at once.
   - **No limit on open PRs** (owner decision, 2026-11-04; it replaces the 2026-10-28 limits). The pace is set by usage and the owner's availability. Keep PRs small and focused, rebase on `origin/main` before merging, and resolve conflicts then. A PR with requested changes is fixed before opening anything new.
   - **Check what's in flight first.** Before starting, look at the Roadmap's Building and Pending Merge items and the open PRs. If your work would touch the same screen, data layer or hot-spot files as something in flight, pick a different item or wait. When in doubt, ask the owner.
2. **One branch per task, in your own working copy.**
   - Both copies live under the parent folder `D:\DevProjects\Atrium\`.
   - Ophelia (Claude) uses `D:\DevProjects\Atrium\atrium-cl` plus a git worktree per task, with branches `claude/<short-task>`.
   - Ava (Antigravity) uses `D:\DevProjects\Atrium\atrium-ag`, with branches `ag/<short-task>`.
   - Never edit files in another agent's working copy (its folder on disk). Branches on GitHub are different. As lead, Ophelia may push to `ag/*` branches; see "Who's who" above.
   - **Remove the worktree when its PR merges** (owner decision, 2026-12-12). Worktrees live in one folder outside the repo (`Atrium-worktrees/`), never nested in it, so lint, tsc and vitest don't scan them. Each one carries its own `node_modules` (about 1 GB), so after the merge run `git worktree remove <folder>` and `git branch -d <branch>` (the remote branch goes with the PR). Never remove one with uncommitted changes or unmerged commits; ask the owner first. At the end of a session, run `git worktree list` and clear the leftovers.
3. **Start from fresh `main`.** Run `git fetch && git switch -c <branch> origin/main`. Before opening a PR, rebase on `origin/main` and re-run the checks.
4. **Merge only through pull requests.** CI (lint, typecheck, unit tests, rules tests, build) must be green. (Docs-only PRs are the exception: see "Fast merges".)
   - **The `visual` screenshot job no longer runs on PRs** (owner decision, 2026-11-26): it runs nightly and on demand (Actions → CI → Run workflow on your branch). For UI work, run `pnpm test:visual` locally or dispatch CI on your branch when you want the check, and run the baselines workflow when a change moves pixels on purpose. A red nightly run is fixed before new UI work. Don't push to `main` directly.
   - **PR description:** what changed, which Roadmap item, and the visual QA screenshots for UI work.
   - **When the PR opens:** set Status to **Pending Merge** and put the PR link in Spec / PR.
   - **Close-out:** after the merge, set Status to Done, or to In review if the owner still needs to look at it (any visible UI change).
   - **Status lifecycle:** Not started → Planning → Building → **Pending Merge** (PR open, waiting for CI and review) → In review (merged; waiting for the owner's look) → Done. Use **Pending dependencies** when the next step can't start until other items or PRs land, and name them in Scope ("Waiting on: #34"). Move it back to Building when they merge. Use Blocked with a short note in Scope when stuck for any other reason.
   - **Visual baselines.** The `visual` CI job compares screenshots of the key screens with the committed Linux baselines in `tests/visual/__screenshots__/`. If your UI change makes it fail on purpose, run **Actions → Update visual baselines** on your branch (`gh workflow run update-visual-baselines.yml -f branch=<branch>`, then `gh run watch`), review the image diffs in the PR's Files changed tab, and mention them in the PR description. Never commit `*-win32.png` or `*-darwin.png`, never edit a `*-linux.png` by hand, and on a merge conflict in a PNG rebase and re-run the workflow instead of resolving it. Details: `docs/visual-testing.md`.
5. **Never deploy from a working copy.** GitHub Actions deploys `main` after each merge.
6. **Shared hot-spot files** are `firestore.rules`, `tests/rules/**`, `packages/shared/**`, `pnpm-lock.yaml`, `apps/web/src/theme/tokens.css`, `firebase.json` and `tests/visual/__screenshots__/**`.
   - Keep changes to them minimal and land them in small PRs.
   - Merge PRs that touch the same hot-spot file in order. The later PR rebases and re-runs the checks (for the visual baselines: re-run the workflow, never hand-merge PNGs).
7. **Local emulators.** Each working copy uses its own port block, set by `ATRIUM_PORT_OFFSET` in the repo-root `.env.local` (gitignored):
   - Claude's home copy: `0`
   - Claude's worktrees: `10`, `20` and so on
   - Antigravity: `100`
   - Antigravity's worktrees: `110`, `120` and so on
8. **Handoff notes.** At the end of a session, add `docs/handoff/YYYY-MM-DD-<agent>-<task>.md` with what was done, what's next, open questions and gotchas. Don't rewrite the other agent's notes. `HANDOFF.md` is only an index plus standing facts.
9. **Decisions.** Log new architectural decisions on the Decisions board and in the relevant doc. Don't silently change the architecture.
10. **Keep the showcase board current.** When a feature or column type lands that is visible on a board, extend `scripts/showcase/seed-showcase.mjs` (content in `scripts/showcase/data.mjs`) in the same PR, so the owner's showcase board keeps up with progress. A test fails when a column type with a web cell is missing from it. After the merge, Ophelia re-runs it against production. Details: `docs/showcase.md`.

## Licensing

Atrium is licensed **AGPL-3.0-only** (`LICENSE`, `NOTICE`; owner decision, 2026-10-24). The owner allows copying AGPL and GPL code, under these rules (full list: `docs/PROVENANCE.md`):

- **Register every copy.** Copied or adapted third-party code keeps its upstream copyright and licence header and gets a row in `docs/PROVENANCE.md` (upstream, commit SHA, paths, changes, date, agent) in the same PR. Add `// Modified for Atrium (AGPL-3.0-only), <date>` to changed files.
- **Never copy** from commercial or enterprise folders and files (Twenty `@license Enterprise`, Docmost `ee/`, Baserow `premium/` and `enterprise/`, Planka `.pe.`), from licence-incompatible projects (Huly, Planka, NocoDB, n8n, Outline, tldraw), or brand assets.
- **Dependencies:** run `pnpm licenses:notices` whenever you add, remove or upgrade a dependency and commit `THIRD_PARTY_NOTICES.md`. CI (`pnpm licenses:check`) fails when the file is stale or a production dependency has an unknown or AGPL-incompatible licence. Commercial packages need the owner's approval.
- **Source offer (AGPL section 13):** the About dialog and the login page link to the source code. The repository is public, which satisfies the source offer.

## Visual identity (top priority for the owner)

- Build on **Vibe** (`@vibe/core`, MIT), monday's open-source design system. Never use monday's name, logo or marketing art.
- **Match monday's in-app UI precisely.** The measured reference is `docs/reference/monday-ui-reference.md`. Screenshots are in `docs/reference/monday/`, which is gitignored and private, so it exists only in Claude's home copy. Ask Claude for a copy if you need it.
- **Use tokens only.** Every colour, spacing, radius, shadow and font comes from Vibe CSS variables or `apps/web/src/theme/tokens.css`. No hard-coded hex or px in components.
  - **Enforced in CI.** `pnpm lint` runs Stylelint (`pnpm lint:css`, config `stylelint.config.js`) over `apps/web/src/**/*.css` and an ESLint `no-restricted-syntax` rule over TSX `style` props and SVG colour attributes. They ban colour literals (hex, `rgb()`, `hsl()`, named), raw `px`/`rem`/`em` on margin, padding, gap, radius, font-size, line-height, `font`, letter-spacing and shadows, and numeric or named `font-weight`. `theme/*.css` is the only place for literals, so add a named token there when Vibe has none. For a real exception (e.g. a third-party brand colour) use a targeted `stylelint-disable-next-line <rule> -- <reason>` or `eslint-disable-next-line no-restricted-syntax -- <reason>` comment; the reason is mandatory. Use `var(--border-width)` instead of `1px` in a `box-shadow` ring. Details: `docs/handoff/2026-10-24-claude-vf4-design-tokens.md`.
- **Visual QA gate:** a UI epic isn't Done until its screens have been compared side by side with the monday reference in light and dark, and the gaps fixed or logged in the Roadmap's VF group.
- **Motion:** don't animate layout properties (width, height, padding, margin). Use transform or opacity, and respect `prefers-reduced-motion`.

## Language (owner decision, 2026-11-15)

Use **American English** everywhere: in the app (labels, buttons, messages, placeholders), in code comments, docs, specs, commit messages, PR text, board updates and replies, and in chat with the owner. Examples: color (not colour), gray (not grey), organize, canceled, center, behavior, favorite, license (noun and verb).

- Existing British spellings in the app's user-visible text are bugs: fix them when you touch the file, or log them.
- Don't rename identifiers, file names, CSS classes, database fields or stored values just for spelling (that breaks data and history). Use American spelling for anything new.
- Quoted third-party names and text stay as they are.

## Engineering rules

- **Stack:** a pnpm monorepo with `apps/web` (Vite + React 19 + TypeScript + `@vibe/core`), `functions` (Cloud Functions 2nd gen, bundled with tsup), `packages/shared` (types, zod schemas, the column registry) and `tests/rules`.
- **Security rules:** every Firestore and Storage path has rules plus emulator tests before the feature ships. Never loosen rules to make something work. Fix the data or the query instead.
- **Storage rules can't read Firestore:** Storage rules' `firestore.get()` / `firestore.exists()` only reach the project's `(default)` database, and Atrium's data is in the named `atrium-1`. Don't write Storage rules that depend on Firestore documents; see `docs/architecture.md` section 2.1.
- **Writes:** cell edits write field paths (`values.<colId>`), never the whole `values` map. Board `columns` and `groups` changes use transactions.
- **Derived columns:** a column type whose value is computed sets `derived: true` and `compute()` and **stores nothing**. Cell writes go through `columnRegistry.validateCell` (schema, then the optional `validateValue(value, settings)`), and clients never write `values.<derivedColumnId>`. `boards.derivedColumnIds` is **server-maintained** by the `onBoardColumnsWritten` Function: never write it from a client (rules refuse it) and create boards with `[]`. Details: `docs/architecture.md` section 6.2.
- **Server-managed columns:** a column type only Cloud Functions write (`time_tracking`, `files`, `button`) sets `serverManaged: true`; `validateCell` refuses client values, the web cell is read-only ("Managed by Atrium"), and `boards.serverManagedColumnIds` is maintained by the same `onBoardColumnsWritten` Function (create boards with `[]`; rules refuse client writes to it and to `values.<id>`). A PR adding such a type sets the flag. `boards/{id}/activity` is Functions-only. Details: section 6.2.
- **Checks:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:rules` and `pnpm build` must pass before a PR. Run `pnpm test:visual` locally if you like (optional; CI runs it against the Linux baselines).
- **Secrets:** never commit them. Service-account keys and tokens go in GitHub secrets or Secret Manager only.
- **Auth emulator sign-in:** the emulator's Google popup can't return to the app inside embedded preview browsers. Sign in with email and password through the SDK instead.
- **Deploy gotchas:**
  - The Functions runtime service account needs IAM roles granted explicitly (new projects don't get Editor).
  - A first deploy that fails can leave a callable without its public invoker binding. Delete and recreate it to fix that.

## Privacy (public repository)

This repository is public. Rules for every agent and contributor:

- Never put the owner's or any real person's name, email, account URLs or ids, location or machine details in commits, PRs, issues, comments, docs or test data.
- Say "the owner" in prose.
- Use fictional names on `example.com` (for example "Avery Quinn", `avery@example.com`) in tests and sample data.
- Keep private ids (Atrium and monday workspace and board ids, showcase workspace id, owner uid) in `.private/project-ids.md`. It is gitignored and local only.
- Commits must use a GitHub noreply email (`<id>+<user>@users.noreply.github.com`), and the author date in UTC (`+0000`) where your tools allow it.
- Merge PRs with **rebase** (`gh pr merge --rebase`), not squash: a squash or merge commit is authored by the account that merges and can carry its email.
- Never push a branch that was created before 2026-10-26 (it carries the old private history). Start every branch from the public `origin/main`.
