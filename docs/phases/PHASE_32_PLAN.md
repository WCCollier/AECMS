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
