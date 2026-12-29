# FR-022: Indie Recommendations Graph

**Status:** `in-testing` <!-- built on feat/recommendations-page; not deployed -->
**Requested:** 2026-12-25
**Deployed:** —
**Size:** `large`
**See also:** Phase 32 (`docs/phases/PHASE_32_PLAN.md`, PRD 17) — relational graph with immutable node ids, reading list and Graph Focus, building on this FR.

---

## Synopsis

A public `/recommendations` page showing who recommends whom in indie SF/F: an interactive canvas graph, a crawlable catalogue where every recommendation links to its source (and archived copy), configurable support/Substack callouts, and a visitor suggestion form. The owner's bot submits datasets as drafts over MCP; only a person with `recommendations.publish` can make one live.

---

## Status History

| Date | Status | Note |
|------|--------|------|
| 2026-12-25 | in-testing | Phases 1–6 built; unit tests and builds green; migration written, not applied |

---

## Design

### Data format (dataset schema_version 1)
Validated by `backend/src/recommendations/dataset.schema.ts` (zod). Shared by the admin upload and the MCP tool.

- `nodes` (max 4000): `id` (`[a-z0-9-]+`, unique), `type` reviewer|author|book, `name`, `indie_status` (indie | small-press | trad-exception | unknown; `trad-excluded` is rejected), `hop`, optional `url` (https), `public_note` (≤300), etc.
- `edges` (max 10000): `from`/`to` must be nodes; `relation` × `edge_type`; `co-publishes` requires `authorship`; `source_url` required https; `archive_url` optional https; `source_status` live | archived | dead-no-archive | unverified.
- `seeds`, `shortlist` reference existing nodes. Plain text only: HTML-looking text is rejected. Payload ≤ 5 MB. The same wave number may be uploaded again.

### Storage
`recommendation_datasets` (status `draft` → `published` → `archived`; exactly one published) and `recommendation_suggestions` (`new | reviewed | applied | dismissed`, `ip_hash` only). Migration `20261225130000_add_recommendations` is additive (`CREATE ... IF NOT EXISTS`).

### Capabilities (both backstage-scoped, Owner holds implicitly, not in default Admin)
- `recommendations.submit`: submit dataset drafts, read suggestions. The only one an agent token may hold.
- `recommendations.publish`: publish, delete drafts, callout settings, moderate suggestions, CSV export.

### Endpoints
| Endpoint | Access |
|---|---|
| `GET /recommendations/graph` (cached 60 s; `{published:false}` when empty) | public |
| `POST /recommendations/suggestions` | public: honeypot → 5 per 15 min per hashed IP → fail-closed Turnstile → person must be an author/reviewer in the published graph |
| `GET/POST /recommendations/admin/datasets`, `POST .../:id/publish`, `DELETE .../:id` | `recommendations.publish` |
| `GET /recommendations/admin/suggestions`, `PATCH .../:id`, `GET .../export.csv` | `recommendations.publish` |
| `GET /settings-public/recommendations`, `PATCH /settings/recommendations` | public / `recommendations.publish` |

Callout copy lives in ISM keys `recommendations.{support_heading,support_body,support_stripe_url,support_substack_paid_url,substack_heading,substack_body,substack_url}`; empty reverts to the built-in default; URLs must be https.

### MCP (`/mcp/backstage`)
`submit_recommendation_dataset` (stores a draft, returns id/stats/diff vs. live) and `list_recommendation_suggestions` (read-only, wrapped with the untrusted-data notice). No publish tool exists.

### CaptchaService
Turnstile logic moved out of `AuthService` into `auth/captcha.service.ts`. Registration still skips CAPTCHA when unconfigured; `verifyRequired()` fails closed (503) and is used by the suggestion form.

### Frontend
`app/(site)/recommendations` (ISR 300 s): header, canvas graph (`d3-force` + `d3-quadtree`, seeded and deterministic, 180 ticks then frozen, pauses off-screen/hidden, DPR ≤ 2, reduced-motion draws one static frame), support/Substack callouts, shortlist + searchable catalogue (SSR), suggestion form (only when a Turnstile site key is set). Admin at `/admin/recommendations` (Datasets, Callouts, Suggestions).

---

## Completion Report

Built: schema + migration, zod validation, service/controller, callout settings, MCP tools, CaptchaService extraction, public page, graph, admin panel.
Notes for deploy: run the migration (additive); grant `recommendations.publish` to the roles that should publish; set a Turnstile secret + site key or the suggestion form stays hidden and the endpoint refuses (fail-closed).

### v2: module-backed CMS page + 3D galaxy

- `Page.module_key` (nullable, partial unique index; migration `20261225180000_add_page_module_key`, additive). A seeded page (`slug: recommendations`, `module_key: recommendations`) mounts the module through the catch-all route via `frontend/lib/modules.ts`; the old hard-coded `/recommendations` route and sitemap entry are gone, and `recommendations` is no longer a reserved slug. Seeding never clobbers an existing root page with that slug (it logs and skips).
- The page is the single switch: route, nesting, status, visibility and SEO are edited in `/admin/pages/[id]/edit`; `GET /recommendations/graph` and `POST /recommendations/suggestions` return 404 unless the page is published and visible to the caller. Module pages cannot be deleted, and their content/template cannot be edited (API, editor or MCP `update_page_draft`).
- UI: sticky drawer (118px / 380px / hidden) with a Canvas 2D galaxy (golden-angle disk, northern-hemisphere camera, one isotropic scale, 0.018 rad/s idle drift), info and legend pills, an always-visible chyron, and a tabbed catalogue.
- Known limit: the site's auth is Bearer-only, so server rendering is anonymous. Signed-in-only and admin-only module pages are enforced by the API but the catch-all route cannot render them (same as any signed-in-only CMS page today).

### v3: pointer-only suggestion pipeline + seed reachability

- Suggestions are now pointers only: `book_title`, `author_name`, `recommended_by`, `reference_url` (no free text). Migration `20261225190000_upgrade_recommendation_suggestions` is additive (`node_id` nullable, `status` default `pending`, new nullable triage columns, index on `normalized_url`); legacy rows (`new | reviewed | applied | dismissed`, `note`) still list and edit.
- `url-hygiene.ts`: https only, no credentials, no private/loopback/link-local/CGNAT/reserved IPv4, no IPv6 literals at all, no `.local`/`.internal`/dotless hosts, no URL shorteners; normalized URL (no tracking params/fragment, sorted query) is the dedupe key. URLs are never fetched server-side.
- Dedupe: 409 against open (`pending | accepted | new`) suggestions by normalized URL or (title, author, recommended_by), and against the published graph (edge `source_url`/`archive_url`, or an existing edge from the matched anchor to the same book). `recommended_by` is matched server-side to a reviewer/author node (`matched_anchor_node_id`).
- MCP: `list_recommendation_suggestions` (status `pending|accepted|rejected|deferred`, `since`, `limit`, `offset`; never `note` or `ip_hash`) and `update_recommendation_suggestion` (status, plain-text reason ≤300, optional `applied_in_wave`, `resulting_edge_id`; audited).
- `analyzeReachability` on every dataset diff: BFS from `seeds`, authorship edges both ways, all others outward only. Returns `unreachable_node_ids`, `unreachable_count`, `new_seed_ids`, `removed_seed_ids`, `warnings`; the Datasets tab shows a warning on drafts with new seeds or orphans.

## Testing Guide

1. Upload a dataset at `/admin/recommendations` (Datasets) → draft with diff; Publish → `/recommendations` shows it within ~5 min (ISR).
2. Edit callouts; confirm defaults return when a field is cleared.
3. With Turnstile configured, submit a suggestion; see it under Suggestions; export CSV.
4. Via MCP, `submit_recommendation_dataset` with an invalid dataset returns validation errors; valid → draft only.
5. Automated: `cd backend && npm test`, `cd frontend && npm test`.
