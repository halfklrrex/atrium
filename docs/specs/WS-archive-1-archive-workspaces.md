# WS-archive-1: archive a workspace, and reach delete from the workspace menu

Author: Ada (Opus 5.5) · Implementers: Sonnet 5.5 (medium effort) · Roadmap: "Feature: archive workspaces (and switch on workspace delete)" (Bugs group, from the bug inbox, 2026-12-17) · Owner decisions: 2026-12-18 (below) · Related: `docs/specs/GDPR-2-export-and-deletion.md`, `docs/specs/P1c-undo-archive-trash.md` · Status: spec; the design canvas for the screens comes next, and nothing is built

## Goal

1. **Archive a workspace.** The owner archives a workspace to put it away without losing anything. It disappears from the sidebar, the switcher and Home, nobody can change anything in it, and the owner can restore it at any time.
2. **Reach delete from the workspace menu.** Delete already exists (GDPR G2, switched off). Add a "Delete workspace" entry to the workspace menu that opens the existing dialog.

## Owner decisions (2026-12-18, final)

1. Archive means **hidden and restorable**. While archived, a workspace is also **read-only**: it was proposed with archive and the owner agreed.
2. **Delete is offered straight from the workspace menu**, not only from an archived workspace.
3. **The delete switch gets flipped** (`ACCOUNT_DELETION_ENABLED`) once the G2 second-account checks pass. That is a separate flip PR (see Out of scope), not part of this feature.

## Technical decisions

- **D1. One field: `archivedAt` (timestamp, optional) plus `archivedBy` (uid, optional).** Absent or null means active. We do not reuse the board `state` enum, because workspaces have no trash step and a nullable timestamp keeps the existing `validWorkspaceCreate` key lists valid.
- **D2. Server-written through one callable, `setWorkspaceArchived`** (`{ workspaceId, archived: boolean }`), owner only, idempotent, writes an activity-style audit line. Clients never write `archivedAt` directly, so the `hasOnly` list in the workspace update rule stays as it is. The callable is the single place that decides who may archive.
- **D3. Gate writes in the rules with a write-side helper, never in `isWsMember`.** `isWsMember` is what the GDPR seal relies on and what reads use. Add `wsActive(wsId)` (`get(wsPath(wsId)).data.get('archivedAt', null) == null`) and fold it into the write helpers only (`canCreateInWs`, `canEditBoard`, `canManageBoard`, `isWsAdmin` where used for writes). Reads stay open, so archived content is still readable by members.
- **D4. Admin-SDK writers need their own check.** Rules cannot protect them. A shared helper `assertWorkspaceActive(workspaceId)` in `functions/src/lib/` throws `failed-precondition` with reason `workspace-archived`. Call it from the callables, triggers, scheduled jobs, public API, forms, webhooks and the MCP service listed under "Write paths to gate".
- **D5. The archived workspace is still deletable and exportable.** `deleteWorkspace`, the seal, `deleteAccount` planning and data export do not call `assertWorkspaceActive`. A test pins this.
- **D6. Web lists split in one hook.** `useWorkspaces` keeps returning everything; two selectors, `activeWorkspaces` and `archivedWorkspaces`, are added next to it. Sidebar, switcher, Home, search, My Work and the settings cards use the active list. The "All workspaces" page gets an **Archived** section.
- **D7. An archived workspace opened by link still opens**, read-only, with a banner and a **Restore** button for the owner. The "current workspace" fallback never picks an archived one.
- **D8. The delete entry reuses the existing dialog and the existing error path.** The web does not read the flag; while it is off the dialog already says "not available yet". No new flag mechanism.

## Facts this design rests on (checked against `main` at `987a724`)

- `workspaceSchema` (`packages/shared/src/schemas/workspace.ts`) has no archive field; `deletingAt` and `deletionJobId` are the server-only GDPR seal.
- Workspace update rule (`firestore.rules`, around line 441) allows owner or admin to change only `name`, `description`, `icon`, `color`, `updatedAt`. `allow delete: if false`.
- Rule helpers `wsPath`, `wsRole`, `isWsMember`, `isWsAdmin`, `canCreateInWs`, `boardRole`, `canEditBoard`, `canManageBoard` (top of `firestore.rules`) are the choke points for workspace-scoped writes. Docs already gate body writes on the parent's `state == 'active'`, which is the pattern D3 follows.
- Boards, dashboards, docs and items archive through `state` (P1c). Workspaces have none.
- Storage rules are fully closed: uploads and downloads go through callables, so gating is a Functions concern.
- The workspace list comes from one query, `workspacesForMember(uid)` in `apps/web/src/data/firestore.ts`, wrapped by `useWorkspaces` in `apps/web/src/data/hooks.ts`.
- The only existing delete entry is the Danger zone in `WorkspaceSettingsDialog` (`components/dialogs/WorkspaceDialogs.tsx`); the dialog is `components/deletion/DeleteWorkspaceDialog.tsx`.
- The MCP `atrium_list_workspaces` returns `{ id, name, role }` (`packages/mcp-core/src/service.mjs`), and a snapshot test pins the tool list.

Re-verify each of these on `main` before building; the research was read-only and the code moves.

## Data

- `packages/shared/src/schemas/workspace.ts`: add `archivedAt: timestampSchema.nullable().optional()` and `archivedBy: uidSchema.nullable().optional()`, marked server-only like `deletingAt`.
- `firestore.rules`: add `wsActive`, use it in the write helpers (D3), and add `archivedAt` and `archivedBy` to the **forbidden** client keys on workspace create and update (clients cannot set them). No new indexes: the web filters the already-loaded list.
- Callable `setWorkspaceArchived` with request and result schemas in `packages/shared/src/schemas/` next to the deletion ones.

## Write paths to gate (checklist for the build)

Rules (via `wsActive`): folders, teams, templates, dashboards, docs and doc content, boards (create, update), board subcollections (automations, views, webhooks, incoming hooks, presence), items, subitems, updates, replies, likes. Per-user documents (favorites, recents) stay writable.

Callables (`assertWorkspaceActive`): file and attachment uploads, finalizes and deletes; `createInvite`, `acceptInvite`, `changeMemberRole`, `removeMember`; `setBoardAccess`, `setBoardKind`, `setDashboardAccess`, `setDocAccess`; time tracking; `clickButton`, `submitForm`, `changeColumnType`, `revertColumnType`; webhook and incoming-hook management. `leaveWorkspace` and `leaveBoard` stay allowed so people can still walk away. `setWorkspaceArchived` and `deleteWorkspace` are exempt.

Admin-SDK writers: item, update, reply, activity and notification triggers; `runTimeAutomations` skips archived workspaces; the public API, incoming hooks and the MCP service refuse writes with an `McpUserError`.

The build chunk lists every file it touched against this list in its PR description. Anything missed is a hole, so the reviewer checks the list against `grep` of every `workspaceId` write.

## UI flow

Screens go in a design canvas first (light and dark; phone, tablet, desktop; empty, loading and error states; no helper text under controls). Owner approves it before the web chunk starts.

- **Menu.** The workspace menu (page menu and sidebar section menu) gets **Archive workspace** (owner only) and **Delete workspace** (owner only, opens the existing dialog).
- **Archive confirm.** A small dialog: "Archive {name}? It leaves your sidebar and becomes read-only. You can restore it anytime." Buttons Archive and Cancel. A toast with Undo follows.
- **Archived section.** On "All workspaces", a collapsed **Archived** section lists archived workspaces with a Restore action. Members who are not the owner see them listed without Restore.
- **Archived workspace view.** A banner at the top: "This workspace is archived and read-only." Owner sees Restore. Edit controls are disabled or hidden.
- **MCP and API.** `atrium_list_workspaces` returns `archived: boolean` and skips archived workspaces when auto-picking. New tools `atrium_archive_workspace` and `atrium_restore_workspace`.

## Tests that must exist

- **Rules** (`tests/rules/src/workspace-archive.test.ts`, modeled on `deletion.test.ts`): for owner, admin, member, viewer, on an archived workspace, every write in the gate list fails and every read succeeds; clients cannot set `archivedAt` or `archivedBy`; restore through the callable re-enables writes. The existing deletion seal tests still pass.
- **Functions:** `setWorkspaceArchived` (owner only, idempotent, rate-limit, bad input), `assertWorkspaceActive` on each gated callable and trigger, `deleteWorkspace` and export still work on an archived workspace.
- **Web:** list split, switcher fallback never picks an archived workspace, banner and Restore, menu entries by role, the archive confirm and Undo.
- **MCP:** list shape, auto-pick, new tools, snapshot, parity and feature-coverage files updated.
- **Visual:** new baselines for the sidebar, Home, All workspaces and the archived banner, regenerated by the baselines workflow, never by hand.
- New tests run about 10 times each to prove they are not flaky.

## PR split and order

| #   | Chunk                                                                                                                 | Hot spots                                           | Depends on         | Deploy needed |
| --- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------ | ------------- |
| 1   | Spec (this file), then the design canvas                                                                              | none                                                | none               | no            |
| 2   | Schema, `wsActive`, rules and rules tests                                                                             | `packages/shared`, `firestore.rules`, `tests/rules` | 1                  | yes           |
| 3   | `setWorkspaceArchived` callable, `assertWorkspaceActive` and the gates in callables, triggers, scheduled jobs and API | `packages/shared`                                   | 2                  | yes           |
| 4   | MCP: list shape, auto-pick, refusals, two tools                                                                       | none                                                | 3                  | yes           |
| 5   | Web: lists, menu entries, banner, Archived section, delete entry                                                      | visual baselines                                    | 3, canvas approved | no            |

Chunks 2 and 3 touch hot spots, so they merge one at a time. After chunk 3 and before chunk 5, one separate read-only review covers the rules, the callable and the gate checklist (this touches security rules and an API), then a fixer pass. Chunk 5 follows the visual QA gate against the monday reference.

## Owner checks (after it is live)

1. Archive a test workspace: it leaves the sidebar and Home, and shows under Archived.
2. Open it by link: the banner shows and nothing can be edited.
3. Restore it: everything works again.
4. Try to write to it from Claude through the connector: it should be refused with a clear message.
5. The Delete workspace menu entry opens the dialog, which says "not available yet" until the switch is flipped.

## Out of scope

- Flipping `ACCOUNT_DELETION_ENABLED` and the privacy sentence: the G2 flip PR, after the second-account checks and the final review.
- A trash step for workspaces (30-day undelete). Delete stays the G2 behavior.
- Auto-archiving inactive workspaces.
- Archiving at the folder level.

## Risks

- **A missed write path** lets someone edit an archived workspace. Mitigation: the checklist above, the rules matrix test, and the separate review.
- **`isWsMember` overloaded** would break the GDPR seal and reads. D3 forbids it, and a test pins it.
- **One extra `get()` per write** in the rules. It reads the same workspace document the helpers already load, so it counts once per request.
- **Snapshot and parity tests fail** until the MCP tool files are updated in the same PR.

## Open questions

1. Should admins (not only the owner) be able to archive? Recommended: owner only, same as delete.
2. Should members get a notification when a workspace is archived or restored? Recommended: no, keep it quiet; the sidebar change is visible.
3. Should time-based automations resume on restore without catching up on missed runs? Recommended: yes, no catch-up.

## Acceptance checks

- Every item in the gate list is refused while archived and works after restore.
- The archived workspace is readable, exportable and deletable.
- No client can write `archivedAt` or `archivedBy`.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:rules` and `pnpm build` pass; the visual baselines are regenerated by the workflow.
