# Phase 32: Recommendations Relational Graph, Reading List and Graph Focus

**Status**: 🚧 IN PROGRESS — PR 0, PR 1 and PR 2 built locally (not deployed)
**Design (authority)**: `docs/prd/17-recommendations-graph-and-reading-list.md` (v3, signed off 2026-12-27)
**Builds on**: FR-022 (indie recommendations graph), base commit `1a9b29e`
**Decision**: On 2026-12-27 Boss promoted the whole three-PR spec to one Phase ("Call the whole thing a new phase and start on 0"). No FR-023 record exists; Phase 31 (mobile app) is still a concept, so this is Phase 32.

---

## Goal

Make the recommendations graph relational with immutable node ids (PR 0), let signed-in members keep a reading list and get explainable taste-matched recommendations (PR 1), and add an interactive Focus mode on the 3D graph (PR 2). Public pages stay cacheable and byte-identical for signed-out visitors.

## The three PRs

| PR | Scope | Deploy order | Status |
|----|-------|--------------|--------|
| **Patch S** | `safeReturnTo` hotfix for the open redirect at login (separate, standalone PR; not part of PR 0) | 1st | not started |
| **PR 0** | Relational graph foundation: 7 Prisma models + additive migration, normalizer, planner/binder/writer/assembler, shadow-mode dual-write, backfill, verify, rehearsal, cutover gate (`recommendations.graph_source`), Backstage plan panel / Nodes tab / health card, MCP and suggestions compatibility. PRD section 8. | 2nd (Deploy A, flag `dataset`), then the 8.10 runbook | 🚧 built on `feat/phase-recommendations-graph-pr0`, not deployed |
| **PR 1** | Logged-in reading list: `UserReadingItem` / `UserReadingProfile`, `/recommendations/me/*`, `match-index`, browser-side CSV import, scoring, `/account/reading-list`, auth return-path fixes, flag `recommendations.reading_list`. PRD section 9. | 3rd (flag unset = `off`, then `owner`, then `on`) | 🚧 built on `feat/phase-recommendations-graph-pr1` (stacked on PR 0), not deployed. Open before deploy: `/account` page-slug check on staging and production |
| **PR 2** | Graph Focus mode and `pickNode` extension (frontend only). PRD section 10. | 4th | 🚧 built on `feat/phase-recommendations-graph-pr2` (stacked on PR 1), not deployed. Frontend only: no backend, Prisma or migration change. Open before deploy: manual 375x667, touch, reduced-motion and grayscale checks (PRD Testing Guide, PR 2 scenarios) |

## Live-deployment rules that apply

- Every migration is additive (new tables, nullable columns). A lint test enforces it.
- Deploy A runs with `recommendations.graph_source = dataset`, so live behaviour is byte-identical to today's. Cutover and rollback are a settings flip with no deploy, gated by the inline cutover gate (PRD 8.10).
- ISM keys `recommendations.graph_source` (PR 0) and `recommendations.reading_list` (PR 1) are new; names are stable once shipped.
- No `DROP`, rename or constraint change on live columns. Old columns/tables are never dropped in this Phase.

## PR 0 build checklist

See the completion report and testing guide at the end of the PRD. Acceptance criteria: PRD 12.2 "PR 0"; tests: PRD 12.3.

## Completion

`PHASE_32_COMPLETION_REPORT.md` is written when all three PRs are done. PR 0's own completion report lives in the PRD.

## Dataset versioning, Phase B (restore, node field editor, tombstone diff, stale-aware archive guard)

Migration `20261228140000_recommendation_dataset_versioning_phase_b` (additive; sorts after Phase A `20261228100000` and PR #13's `20261228120000_user_reading_items`).

- **Restore** (`POST /recommendations/admin/datasets/:id/restore`, `recommendations.publish`): archived datasets only; creates a NEW draft (`restores_dataset_id`, `restores_revision`) based on the live graph revision read under the graph lock. The archived row is never changed or re-published; no decisions or rehearsal receipts are copied. One open restore draft per source (idempotent, serialised by the draft-creation lock). Merges are not undone. If an upload later supersedes the restore draft, it becomes `superseded` (lineage kept) and a new restore makes a fresh draft.
- **Node field editor** (`PATCH /recommendations/admin/nodes/:id/fields`): `url`, `public_note`, `tone`, `cautions`, `hop`, `publisher`, `genre`, `indie_status` only (never `name`, which feeds the match key, nor slug, uid, status or merge state). Needs `expected_version` (`edit_version`); bumps the graph revision; tables mode only. Per-field provenance in `field_provenance`; a dataset that disagrees with an admin-edited field raises a blocking `field_conflict` (keep the admin value or take the dataset's, per field). Provenance is in the graph export.
- **Tombstone diff**: `apply_plan.tombstones` (reactivated / archived nodes, incoming nodes resolving to merged nodes, edges reactivated / retired), read-only, shown in the plan panel.
- **Stale-aware archive guard**: the large-archive threshold is `max(20, 10%)` on a current base and `max(5, 5%)` on a stale or unknown base; a large archive must be acknowledged with its exact count (`ack.archive_count`). Any archived node still needs an acknowledgement.
- **Review fixes (same migration, no schema change)**: a `field_conflicts` decision is `{choice, admin_hash, incoming_hash}` and only applies while both values still match what the operator reviewed (a later admin edit, a different incoming value or a carried-over decision reopens the conflict); reapply / backfill / verify keep admin edits regardless of stored decisions; the plan lists every field conflict (open and decided). Two incoming entries that resolve to one node (survivor and merged loser) take their content from the entry that uses the node's own slug, in any order. A merge moves the loser's admin-edited fields to the survivor; a conflicting survivor admin edit wins and the loser's value is reported (manual merge needs `acknowledge_admin_fields`, dataset merges show it on the `merge_requires_ack` item). The Backstage MCP export omits `field_provenance.by`.
