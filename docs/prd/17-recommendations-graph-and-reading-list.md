# PRD 17 — Recommendations Relational Graph, Reading List and Graph Focus

**Phase 32 · Status: 🚧 IN PROGRESS** (PRD v3 signed off 2026-12-27; **PR 0, PR 1 and PR 2 built locally, not deployed**; PR 2 is frontend only and is stacked on PR 1)
**Requested:** 2026-12-27
**Deployed:** —
**Plan:** `docs/phases/PHASE_32_PLAN.md`
**Size / classification:** `large`. PR 0 adds 7 Prisma models, and PR 1 adds 2 more plus a new controller, so CLAUDE.md's "FR vs Phase" rule ("a new Prisma model, a new NestJS module, or more than ~5 files in a coordinated way") points to a **Phase**. **Decided:** on 2026-12-27 Boss promoted the whole three-PR spec (PR 0, PR 1, PR 2) to a single Phase ("Call the whole thing a new phase and start on 0"). It is **Phase 32** (Phase 31 is the mobile-app concept). No separate FR-023 record is created; this PRD is the design record and `docs/phases/PHASE_32_PLAN.md` the plan.
**Builds on:** FR-022 (indie recommendations graph), base commit `1a9b29e`.
**Design of record:** the hardened unified 3-PR blueprint, including its section 9 sign-offs and section 10 second-pass review. This PRD converts it into an implementation-ready spec and records every default Boss can override.

**Evidence labels.** **[V]** means verified in this worktree, with a path. **[U]** means unverified and must be checked before building. **[D]** means a decision this PRD makes where the blueprint was ambiguous.

---

## PRD review status

- **Rounds completed.**
  - The blueprint went through a first draft and a hardened second pass.
  - PRD v1 was drafted from the blueprint.
  - QA round 1 produced v2.
  - QA round 2 produced this v3.
- **State.** Signed off by Boss on 2026-12-27 and promoted to Phase 32. PR 0, PR 1 and PR 2 are built locally and not yet deployed. The remaining open items at the end of section 13 keep their stated defaults unless Boss overrides them.
- **Assumptions that remain open.** Each is tracked in section 13 and gated by a build-time check, not by further review:
  1. **Goodreads and StoryGraph CSV headers (R1).** Goodreads is now **[V]** against a real export (9.0, 9.6). StoryGraph stays **[U]** and its adapter is deferred.
  2. **body-parser 2.2.2 skip behaviour [U] (R16).** The route-scoped 1 MB JSON parser relies on it. Two e2e tests pin the behaviour (12.2).
  3. **Prisma drift on guarded constraints [U] (R8).** The `DO $$ … duplicate_object` guards are unused elsewhere in the repo. They must pass `prisma migrate diff` in a throwaway database.
  4. **Neon cold-start duration [U] (R7).** The warm-up and timeouts are sized by assumption. Apply duration is monitored after Deploy A.
  5. ~~FR-vs-Phase classification (R13).~~ **Resolved 2026-12-27:** Boss promoted the whole spec to Phase 32 (12.1 item 5). No longer an open recommendation.

---

## Synopsis

Today the recommendations graph is one JSON document per published dataset, and node identity is a mutable slug. This Phase makes the graph relational with immutable node ids (PR 0). It then lets signed-in members import or tick books they've read and get taste-matched recommendations with visible provenance (PR 1). Finally it adds an interactive Focus mode on the 3D graph that highlights those people and books (PR 2). Public pages stay cacheable and identical for signed-out visitors. User reading data is minimized: by default only matched book ids and ratings are stored, and unmatched rows never leave the device.

---

## Status History

| Date | Status | Note |
|------|--------|------|
| 2026-12-27 | draft | PRD v1 drafted from the hardened blueprint |
| 2026-12-27 | draft | PRD v2: QA round 1 applied |
| 2026-12-27 | draft | PRD v3: QA round 2 applied (rehearsal without publishing, re-cutover gate, owner-mode gap, off-memory expiry, Goodreads `detect()` subset, consistency sweep, review status) |
| 2026-12-27 | in development | Boss promoted the whole 3-PR spec to Phase 32 ("Call the whole thing a new phase and start on 0"); filed as PRD 17. PR 0 build started. |
| 2026-12-27 | in development | PR 1 (reading list) built locally on `feat/phase-recommendations-graph-pr1`; Goodreads header verified against a real export (9.0, 9.6); not deployed. |
| 2026-12-27 | in development | PR 2 (Graph Focus and picking, frontend only) built locally on `feat/phase-recommendations-graph-pr2`, stacked on PR 1; not deployed. No backend, Prisma or migration change. |

---

## 1. Executive Summary

- **Problem.** `RecommendationDataset.payload` is the unit of publishing. Node identity is the dataset slug (`NodeSchema.id`, `^[a-z0-9-]+$`). A rename, merge or removal in a later wave therefore breaks anything that remembers a book. That blocks any per-user feature.
- **PR 0 (foundation).** The graph becomes Postgres tables. Datasets stay as immutable submission and audit snapshots. Publishing becomes "apply dataset N to the tables", inside one transaction once the cutover flag is on. The public JSON becomes a materialized read model with the same shape plus an additive `uid` (tables mode only). **PR 0 adds nothing else to the public `GET /recommendations/graph` response.**
- **PR 1 (Reading List).** `UserReadingItem` and `UserReadingProfile` have real FKs. There are customer-scoped endpoints, browser-side CSV parse and match, and client-side scoring (Taste Matches, Next Reads, provenance). The UI is split between the Recommendations page, a `/account` summary row, and a dedicated `/account/reading-list`. This PR also contains the auth return-path fixes, the soft-delete purge, the `match-index` endpoint, and the public `features.reading_list` envelope field.
- **PR 2 (Graph Focus).** A Focus toggle and pill strip on the galaxy, shape-coded markers, and a `pickNode` extension. It needs only `nodes[].uid` and PR 1's scoring output.
- **Patch S (hotfix, ships first).** `safeReturnTo` and login validation, closing an existing open redirect at `LoginPageClient.tsx:42-43` [V].
- **Live-deployment safety.** Every migration is additive. Deploy A runs with `recommendations.graph_source = dataset`, so live behaviour is identical to today. Cutover and rollback are a settings flip with no deploy. The pre-cutover rehearsal never publishes anything (8.6, 8.10), so no live content changes to satisfy a gate. PR 1 deploys with `recommendations.reading_list` unset (`off`), and the Recommendations page then renders exactly as today (see D14 and 9.9).

## 2. Goals

1. Give every graph node an immutable internal id that survives renames, merges, archival and re-adds.
2. Keep the public `/recommendations` page, its ISR (`revalidate: 300`), its 60 s micro-cache and its visibility gate unchanged for anonymous visitors.
3. Let a signed-in member record read books and ratings (manually or by Goodreads CSV) without exposing anything about unmatched books by default.
4. Produce explainable, deterministic, client-side recommendations with human-readable provenance.
5. Make the graph explorable in "my taste" terms on mobile (375 px) and desktop.
6. Give the owner safe wave publishing: explicit conflict decisions, no silent duplicates, no orphaned readers.
7. Ship behind kill switches, with a tested rollback at every step.

## 3. Non-Goals

- A `to_read`, DNF or review-text feature (the `status` column leaves room; v1 imports only the `read` shelf).
- A server-side recommender or any server-computed score.
- Staff access to any individual member's list (aggregate counts only).
- An `unmerge` action (merges are irreversible in v1).
- OAuth or social import, Goodreads API access, or a StoryGraph adapter without a real fixture.
- Embedding the return path in the verification email or any backend `returnTo` field.
- A global throttler, or a new capability (see D1).
- Changing public node ids from slugs to uids.
- Aggregate "most common unmatched titles" reporting (deferred; needs opt-in retention data).
- Dropping any old column or table (a later, separate deploy).

## 4. Architectural Doctrines (immutable rules)

1. **Immutable internal identity; lookup hints are not identity.** `recommendation_nodes.id` (uuid) is the only identity. Slugs, ISBNs, ASINs, Goodreads ids, title and name aliases are mutable lookup hints. Nothing user-owned or cross-table ever stores a slug or identifier as a foreign reference. Everything references `uid`.
2. **Postgres relational is the source of truth for the live graph, JSONB is for flexible metadata.** Typed columns hold what identity, picking or filtering uses. `metadata` JSONB holds the rest, and the public assembler emits only whitelisted keys.
3. **Datasets are immutable snapshots.** `payload` is never mutated after upload. A dataset is authoring input and audit history. After cutover the tables are live state, and the dataset is the diff baseline and the rollback source.
4. **Archive, never delete.** Nodes absent from a wave become `archived`. Duplicates become `merged` with `merged_into_id`. Edges become `retired`. Names, authors and identifiers stay on the row so a reader's list can always show the title. The only physical deletes are shortlist snapshots, alias rows released under an explicit `new_work_reclaim_slug` decision, per-user data on purge, and dataset drafts (today's behaviour).
5. **Additive-only schema and stable keys.** Per the Live Deployment Policy: new tables and nullable columns only, no enum shrinkage (statuses are `TEXT` plus `CHECK`), ISM key names are a stable API.
6. **Private by default.** Personalized data is never in HTML or in any publicly cached response.

## 5. Decisions & Assumptions

Boss can override any row. "Alt" is the alternative if overridden.

| # | Topic | Default (adopted) | Alt | Rationale |
|---|---|---|---|---|
| D1 | Access | Any signed-in member. Kill switch ISM key `recommendations.reading_list` = `off` \| `owner` \| `on` (code default `off` when unset or unrecognised). No new capability. The `owner` mode checks `req.user.role === 'owner'` (a rollout flag, not a permission; `role` is `user.role_name` per `jwt.strategy.ts:49` [V]). | Customer capability `reading_list.use` (64→65; edits to `capability-definitions.ts`, `seed-minimal.js`, `prisma/seed.ts`; an idempotent grant migration; custom-role gap incl. FR-004 default role). | Every query is scoped to `req.user.id`, so no cross-user surface exists. The kill switch gives owner-first QA with no `role_capabilities` writes. Custom roles just work. |
| D2 | Account surface | Summary row in the `/account` accordion that links to dedicated `/account/reading-list`. | Another accordion section. | `AccountPageClient.tsx` is 719 lines, and hundreds of rows in an accordion is poor at 375 px [V]. |
| D3 | Privacy | Server stores matched node ids and ratings only. Unmatched rows stay on the device (user-scoped IndexedDB, hygiene rules in D23 and 9.3) and are re-matched client-side. Opt-in server retention (`keep_unmatched`, default off, 18-month limit, purged on opt-out). | Always store unmatched rows server-side. | Keeps the earlier promise. Enforced server-side and by DB CHECKs. |
| D4 | Low-star weights | In "All Read" mode, 2★ = −0.25 and 1★ = −0.50. 3★ = **+0.15** (blueprint 4.5; v1 of this PRD said 0.10 without recording a deviation, now corrected), unrated = +0.40, 4★ = 0.75, 5★ = 1.0. Default filter is 4–5★, so the choice matters only in All Read. | Neutral: 1★, 2★ = 0 (3★ stays 0.15). | Boss endorsed weighting by star rating. The constants live in one `SCORING` object and tests run over both option sets, so a flip is one line. The negative set is the default in the constants (9.8), in worked examples 2 and 3, and in the tests. |
| D5 | `GET /recommendations/match-index` | **Authenticated** (`JwtAuthGuard`), `Cache-Control: private, no-cache` plus ETag with `If-None-Match` → 304. Subject to the same page gate and the D1 kill switch. **The endpoint ships in PR 1** (D24). | Public and cacheable behind `@PublicCache`. | See D5 rationale below. |
| D6 | ISBN identifier | One canonical `isbn` kind holding a checksum-valid ISBN-13. ISBN-10 is converted on write and the original goes in `value_raw`. | Separate `isbn10`/`isbn13` kinds. | One lookup key and no duplicates. Deviates from the original brief's list. |
| D7 | Publish blocking | After cutover, blocked on: `probable_rename`, `duplicate_work`, `slug_collision`, `uid_mismatch`, `mass_archive`, `identifier_conflict`, `kind_change_with_readers`, and all merges (`merge_requires_ack`). Nothing blocks in dataset mode (shadow apply). | Warn only. | Merges are irreversible in v1, and a truncated upload could archive most of the graph. |
| D8 | Return path | Browser-local key `aecms_return_to` = `{path, exp}`, 14-day TTL, across register → verify → login. | Backend `returnTo` embedded in the verification email. | No backend or email change. It survives approval waits on the same browser, but not a browser switch or an in-app mail browser. |
| D9 | Fuzzy matches | User-confirmed only, per user. Never written to global identifiers or aliases. | Auto-learn aliases. | Poisoning risk. Only Backstage curation writes global hints. |
| D10 | `graph_source` cutover | ISM key `recommendations.graph_source` = `dataset` (default) \| `tables`. Sequence: Deploy A, backfill, verify, rehearse, gate, flip, rollback by flipping back. After a rollback, re-cutover needs the whole gate to hold again (8.10 step 10). | Big-bang. | Reversible with no deploy. |
| D11 | Focus | Off by default, persisted per browser (`localStorage['rec.focus']`), enabled only when the viewer's **My Reads set** (active, in-graph, matched items) is non-empty. Caps 12 / 20 / 40. Shape markers (circle ✓ / diamond / square). | — | Mobile ergonomics and accessibility. An archived-only or unmatched-only list has nothing to highlight, so it does not enable the toggle. |
| D12 | CSV headers | Goodreads and StoryGraph headers are documented in **9.6** **from public documentation and memory [U]**. A PR 1 pre-flight step validates them against a real export fixture before any parser work. `detect()` depends only on a small required subset that excludes every optional column (9.6). | — | Column names were never verified in-repo (grep found no Goodreads/StoryGraph files). |
| D13 | Rate-limit mechanism | Module-local `ThrottlerModule` in `RecommendationsModule` (PR 1), reusing `UserThrottlerGuard`. | A global throttler. | Mirrors `digital-products.module.ts:24` [V]. No global throttler exists. |
| D14 | Public feature flag on the graph envelope (**revised**) | `page_path` is **dropped** (blueprint deviation). `recommendations_path` is returned by `GET …/me/reading-list`. **PR 1 only** adds top-level `features: { reading_list: 'off' \| 'owner' \| 'on' }` to the graph envelope (the normalised value of the key; missing or unknown means `off`). **PR 0 adds nothing to the envelope**, so PR 0 stays byte-identical in dataset mode. The page **reserves control slots whenever the value is not `off`**, for every visitor and from the first server-rendered paint. What the client then does per value is in 9.9.0. | `page_path` on the envelope; or a boolean flag with owner-only discovery after the overlay call. | A boolean would leave the owner's controls to appear only after the overlay call, which shifts layout (R12 in v1). The flag is the same for every caller, so the response stays cacheable. Exposing the word `owner` publicly reveals only that a feature is in QA. |
| D15 | `/account/*` reservation | **Not needed** (blueprint deviation). See 6.3. A unit test pins `account` in `RESERVED_SLUGS`. | Add an `account/*` reservation. | Existing check already makes the path unreachable via the CMS. |
| D16 | Search-engine exclusion of `/account*` | `metadata.robots = {index:false, follow:false}` on `/account` and `/account/reading-list`. No `robots.ts` change. | Disallow in `robots.ts`. | `robots.ts` does not disallow `/account` today (`robots.ts:13`) and `account/page.tsx:6` has only a title [V]. The blueprint's claim that `/account` is "excluded from indexing" was wrong. The sitemap does not list it [V by grep]. |
| D17 | Purge endpoint shape | `DELETE /recommendations/me/reading-list?confirm=true` (not a request body). | DELETE with body. | Some proxies drop DELETE bodies. |
| D18 | Flag admin | `GET/PUT /recommendations/admin/flags` gated by `recommendations.publish`, enum-validated, audited. PR 0 accepts `graph_source` only; PR 1 extends the body with `reading_list`. | Reuse `PATCH /settings/recommendations`. | That endpoint's sanitizer keeps only callout keys [V `callout-settings.ts`]. |
| D19 | Low-rating fallback | Default filter auto-falls back to "liked + unrated" when fewer than 2 in-graph liked books exist and the user has not explicitly chosen a filter. See **9.8**. | — | Blueprint said "auto-fallback" but did not define it. |
| D20 | Focus emphasis sets | Per pill, see **10.1**. | — | The blueprint left edge visibility per pill open. |
| D21 | Esc ordering (**restored to the agreed design**) | One Esc handler: an open overlay closes first, then Esc clears the pin, then the next Esc exits Focus to Ambient. See **10.3**. | Esc never exits Focus (PRD v1). | The agreed brief had this ordering and Boss did not object. v1's concern (a stray Esc losing the persisted mode) is handled by the editable-target guard, the aria-live "Focus off" announcement, and the fact that an exit needs an Esc with no overlay and no pin. |
| D22 | `verifyEmail` response | Add additive `approval_pending: boolean`. | Parse the message text. | Text matching is fragile. Additive field, no break. |
| D23 | IndexedDB hygiene | The store is cleared on `logout()` (`AuthContext.tsx:95` [V]), on every other path that removes `refresh_token` from `localStorage` (implementer greps for all), on account deletion, and **on any login by a different user id** (all records not prefixed by the current user id are purged). Records idle for more than 90 days are purged on the next load of the Recommendations or Account page. | Clear on sign-out only. | Covers shared devices where the previous user never signed out. The residual risk is stated in 11.2. |
| D24 | `match-index` placement | PR 0 **builds and verifies** the `match_index` row of `recommendation_published_graph`. The HTTP endpoint ships in **PR 1**, together with `ReadingListGateGuard` and the module-local throttler it depends on. | Endpoint in PR 0. | v1 put a route in PR 0 whose guard (the D1 kill switch) and throttle only exist in PR 1. Nothing consumes it before PR 1. |
| D25 | Rehearsal (**revised: no publish required**) | The pre-cutover rehearsal **never changes live content**. It is satisfied either by **publishing a real next wave** (if one exists) or by **`POST admin/datasets/:id/rehearse`** on a draft: resolve, then a strict apply of the draft against the real tables inside a transaction that is **rolled back**, with a round-trip check. The record is derived from existing columns (never set by hand) and is invalidated by any later backfill apply (see 8.6 and 8.10). | Publish a draft built from the export; or re-publish an identical copy of the current graph. | Blueprint wording ("rehearsed through resolve → publish") would change the public graph just to satisfy a gate. Re-publishing an identical copy is **not** a provable no-op: it changes `published_at` in the public envelope, archives the previous dataset row and regenerates the read model. A rolled-back apply exercises the same planner, binder, writer and assembler on real data with nothing left behind. It does not exercise the publish response path, which is covered by tests and by every real wave. |
| D26 | Archived items | A user **can remove** an archived item (`DELETE …/items/:id`) and **can re-rate or re-date an item they already have** for an archived node. They **cannot create** a new item for an archived node. See 9.4. | Block all edits to archived items. | The data is the user's own, and a reactivated book then keeps an accurate rating. |
| D27 | Import `source_key` trust | The server **derives** the key for matched items and **validates** the format (and, for `tk:`, recomputes the hash) for unmatched ones. See 9.4. | Trust the client's key. | A client could otherwise create duplicate rows for itself. |

**D5 rationale (match-index authenticated).** Only signed-in users import, so no anonymous caller needs it. One access policy (page gate plus D1 kill switch) then governs every reading-list-related endpoint, and `off` makes the endpoint a 404 consistent with the rest. A public endpoint would have to key the CDN on page visibility and could not honour `owner` mode. The identifiers are public bibliographic data, so secrecy is not the driver. The cost is that a logged-in request bypasses `PublicCacheInterceptor` (it bypasses any request with an `Authorization` header and sets `Vary: Authorization` [V `common/public-cache.interceptor.ts:25-33,61`]). With ETag/304 and a single-row read this is cheap, and it happens at most once per visit when the ETag differs from the stored one.

## 6. Verified facts and conclusions

### 6.1 Migrations and seed on deploy [V]

- `.github/workflows/deploy.yml:139` runs `sh /app/scripts/db-prepare.sh` once, before the new revision rolls out.
- `backend/scripts/db-prepare.sh` derives a direct Neon URL (`sed 's/-pooler\././'`, line 14) for `prisma migrate deploy` (line 17), because Prisma advisory locks fail on the pooler (see `docs/phases/PHASE_24_COMPLETION_REPORT.md`).
- It then runs `node scripts/seed-minimal.js` (line 20: capabilities, roles, default settings, the module page). So `seed-minimal.js` **does** run on every deploy.
- **Runtime** uses the pooled URL: `PrismaService` builds a `pg` `Pool` from `DATABASE_URL` and a `PrismaPg` adapter (`backend/src/prisma/prisma.service.ts:3-4,20`) [V]. Therefore:
  - use **transaction-scoped** advisory locks (`pg_advisory_xact_lock`) inside app transactions; session locks are unsafe on the pooler;
  - keep interactive transactions short, with explicit `timeout`/`maxWait`;
  - never open a session-level lock.
- The migration itself must remain DDL-only and fast, because it runs in CI against the direct URL.

### 6.2 Register, verify, login [V]

- `RegisterPageClient.tsx:84` calls `router.push('/')` after `register()` and ignores any `from`.
- `auth.service.ts` (~154–158) refuses login until email is verified, then applies the approval gate (`assertApproved`, `:1224`).
- `verifyEmail` (~583–619) clears the token and issues **no session**. If approval is required (`isApprovalRequired()`, `:1217`) it notifies approvers and returns "Email verified. Your account is awaiting admin approval…" (`:619`).
- `VerifyEmailPageClient.tsx` shows success text and links to plain `/auth/login` (~136–143).
- `LoginPageClient.tsx:42-43` does `const returnTo = searchParams?.get('from') ?? '/'; router.push(returnTo)` with no validation, so `/auth/login?from=//evil.example` redirects off-site. It is the **only** consumer of `from` in `frontend/app/auth`; the other `from=` references are links (`AccountPageClient.tsx`) [V by grep].
- **Verified:** `AuthContext.register()` (`AuthContext.tsx:85-93`) posts to `/auth/register`, discards the response (`void response`, comment "no tokens returned"), and stores nothing. A regression test asserts that `localStorage` and the in-memory token are unchanged after `register()`.
- `AuthContext.logout()` is at `AuthContext.tsx:95` [V]. It posts `/auth/logout`, clears the token, and is the hook for D23.

### 6.3 Reserved paths: can a CMS page produce `/account/reading-list`? **No.** [V]

- `RESERVED_SLUGS` in `backend/src/pages/pages.service.ts:16-23` includes `account` (line 18), `admin`, `auth`, `api`, `cart`, `checkout`, `get`, `confirm-delivery`, `order-confirmation`, `_home_` plus the content segments. The throw is at `:44-46`.
- The check runs on create (~43–45) and on slug change (~394–395) against the slug **regardless of parent**. Sibling uniqueness is then per `(parent_id, slug)`.
- Path resolution (`pages.service.ts` ~301) resolves `segments[0]` to a **root** page (`parent_id: null`). `/account/reading-list` would need a root page slugged `account`, which `create` and `update` both refuse.
- Static route precedence also protects it: an explicit `app/(site)/account/reading-list` segment outranks the `[...slug]` catch-all.
- **Residual cases, all out of band:**
  - rows created before `account` was reserved;
  - direct inserts by `setup.service.ts`, `seed-*.js`, `import-wp-migration.ts` and the sing-along seed, which do not use `PagesService`.
  - Even then the Next route wins. Pre-flight (PR 1 step 0): the implementer runs a one-off check `pages WHERE parent_id IS NULL AND slug='account' AND deleted_at IS NULL` on staging and production.
- **Conclusion:** no `account/*` reservation is added. A unit test asserts `PagesService.create({slug:'account'})` throws `ConflictException`.

### 6.4 Express and body parsing [V unless marked]

- `main.ts:30` creates the app with `bodyParser: false`. Raw parsers for `/payments/webhooks/stripe` and `/email/webhooks/resend` are registered at `:33-34`, then `express.json({ limit: '10mb' })` at `:37` and `urlencoded` at `:38`. The global `ValidationPipe({ whitelist: true, transform: true })` is at `:50`.
- **There is no `setGlobalPrefix`** in `main.ts`, and the controller is `@Controller('recommendations')` (`recommendations.controller.ts:17`). Route paths are therefore exactly `/recommendations/...`, which is what Express sees.
- The frontend reaches the backend either directly (`NEXT_PUBLIC_API_URL`, `lib/api.ts:8`, `lib/adminApi.ts:13`) or through `next.config.mjs:36-38`, which rewrites `/api-proxy/:path*` to `${backendUrl}/:path*`. The rewrite **strips** the `/api-proxy` prefix, so Express still sees `/recommendations/...`. Express never sees the frontend's public path.
- Installed versions per `backend/package-lock.json`: `express 5.2.1` (`:7943`), `body-parser 2.2.2` (`:6314`). `node_modules` is not installed in this worktree, so the parser source was not read.

## 7. Personas, user stories, journeys

### 7.1 Personas

| Persona | Needs |
|---|---|
| **Visitor** (signed out) | Browse `/recommendations`. When the feature is `on`, sees a non-intrusive teaser for tracking reads. |
| **Member** (reader) | Mark books read, rate them, import a Goodreads CSV, get Taste Matches and Next Reads with reasons, and manage or delete their data. |
| **Mobile member** | Same, at 375 px, touch-first, with Focus browsing. |
| **Owner / Admin** (Backstage, holds `recommendations.publish`) | Publish waves safely, resolve conflicts, curate identifiers, merge duplicates, flip flags, rehearse without publishing, and see aggregate reader counts only. |
| **Bot / MCP agent** (`recommendations.submit`) | Submit draft datasets. It cannot publish. |

### 7.2 User stories

- US1. As a visitor I see a "Track what you've read" prompt and can sign in or register and be returned to the exact place I was.
- US2. As a member I tap "I've read this" on any book card and optionally rate it 1–5★.
- US3. As a member I import my Goodreads CSV on desktop. My file never leaves the browser, and I confirm fuzzy matches.
- US4. As a member I see Taste Matches and Next Reads, each with "recommended by X & Y, who also recommended your favorites A & B".
- US5. As a mobile member I toggle Focus and tap highlighted stars with a 28 px forgiving radius.
- US6. As a member I manage, search, edit, remove, export and delete my list at `/account/reading-list`.
- US7. As an owner I publish a wave, see exactly what will rename, merge or archive (with reader counts), resolve conflicts, and roll back safely.
- US8. As an owner I curate identifiers and merge duplicates, knowing merges are irreversible.
- US9. As a member I delete my account and my reading data is purged with it.

### 7.3 End-to-end journeys

**J1. Signed-out teaser → register → verify → approval → login → return.**
1. Visitor taps "I've read this" on a card at `/recommendations`. A popover shows "Track what you've read and get personalized picks. Sign in or create a free account." The links are `/auth/login?from=<encoded path + #for-you>` and `/auth/register?from=<same>`.
2. `RegisterPageClient` on mount stores `safeReturnTo(from)` as `aecms_return_to = {path, exp: now+14d}`. After a successful `register()` it shows an inline "Check your email" state instead of `router.push('/')` (only when a validated `from` was present, see 9.5).
3. The user opens the verification link (`/auth/verify-email?token=…`). If the approval gate is on, the response has `approval_pending: true` and the page says "Your account is awaiting approval. You'll need to sign in once approved." If not, the page's Sign In button links to `/auth/login?from=<stored path>`.
4. On login, the target is the validated `from`, else the stored path (re-validated, unexpired), else `/`. The key is cleared on every successful login. Approval-gate users who log in days later on the same browser still land back at the recommendations page.
5. Known limit: a different browser or an in-app mail browser lands on `/`.

**J2. Desktop Goodreads CSV import → mobile Focus.**
1. On desktop, the member opens the import drawer and picks the CSV. The browser decodes it (UTF-8, Windows-1252 fallback), strips the BOM, detects the Goodreads adapter, and keeps only `Exclusive Shelf = read`.
2. It fetches `GET /recommendations/match-index`, runs the cascade, and shows a summary: N matched, M need review, K not in graph.
3. The member confirms fuzzy matches, then "Import". The browser sends only matched rows to `POST …/import` in chunks of ≤500. Unmatched rows go to user-scoped IndexedDB on this device only.
4. Later on the phone (same account), the reading list loads from the server. The unmatched books are not there (D3), and the Account page says so. The member turns on Focus, sees the pill strip, and taps nodes.

**J3. Manual "I've read this" on mobile.**
1. Card control, always rendered in a fixed-size slot (9.9.0). Signed in, one tap toggles read.
2. A 5-star control opens as a popover anchored to the button (no change to card height). A rating sets `rating_source='manual'`.
3. `PUT …/items/:nodeId` is optimistic with rollback on 4xx or 5xx. At least 2 in-graph books are needed before For You results appear.

**J4. `/account/reading-list` management.**
1. `/account` shows a summary row: "Reading list: 142 books · last import 12 Mar · Manage".
2. The subpage offers search, edit rating, remove, re-import, a list of books no longer in the graph (with wave numbers; remove and re-rate still work, D26), the "keep unmatched books" toggle, Export, "Open in Recommendations", and "Delete my reading list" (confirm).

**J5. Backstage wave publish, conflict resolution, merge.**
1. A bot or admin uploads a draft. The response includes `apply_plan`.
2. In tables mode, publish returns 409 `plan_blocked` with the plan until each blocking item has a decision or acknowledgement.
3. The owner opens the plan panel, picks per-item decisions (`bind`, `new`, `reclaim`, `reactivate`, …), ticks acknowledgements (merges, mass archive), and saves with `POST …/resolve`. Before publishing, the owner can press **Rehearse** on the draft: a strict apply that is rolled back and shows the counts and a round-trip check without touching live content.
4. Publish applies atomically, regenerates the read models, and audit-logs.
5. A merge via `POST admin/nodes/:id/merge` shows reader counts and "This cannot be undone in v1".

---

## 8. PR 0: Relational Graph Foundation

### 8.1 Architecture

```
Authoring (unchanged)                  Live state (new)                          Read side
Bot/MCP/Admin upload ─► recommendation_datasets (draft, payload JSON, immutable)
                            │ createDraft: validate + diff + reachability + apply_plan (dry run)
                            │ rehearse: strict apply in a ROLLED-BACK transaction (no live change)
                            │ publish: flag=tables → ONE transaction; flag=dataset → today's tx + shadow apply
                            ▼
                    applyDataset(tx, dataset, import_plan)
                            ▼
   recommendation_nodes / _node_slug_aliases / _identifiers / _edges /
   _shortlist_groups / _shortlist_items
                            ▼
   recommendation_published_graph:  key='graph' (public payload + uid)   key='match_index' (built here, served from PR 1)
                            ▼
              toPublicPayload()  ← mandatory strip on EVERY public read, in BOTH flag modes
```

1. **Materialized read model.** In tables mode the public graph is one single-row read from `recommendation_published_graph` (key `graph`), regenerated in the publish transaction. This matters for the scale-to-zero Neon DB. A missing or stale row (`dataset_id` ≠ published dataset id) self-heals by assembling and writing.
2. **`toPublicPayload()`** is applied in both modes by one seam, `getPublishedPayload()`. It deletes `identifiers`, `aliases`, `previous_ids`, `merges` from every node. It also deletes `uid` in `dataset` mode, because `uid` is trustworthy only when the assembler emits it. The retained optional dataset fields would otherwise be served from the raw stored `d.payload` into the HTML flight data. Unit test: a fixture containing all five fields.
3. **Frontend** must tolerate a missing `uid` and fall back to slug.

### 8.2 Prisma schema (PR 0)

All ids are TEXT uuids (`@default(uuid())`). Statuses and kinds are `TEXT` plus a DB `CHECK`, never Postgres enums.

```prisma
model RecommendationNode {
  id                String    @id @default(uuid())
  slug              String    @unique @db.VarChar(120)
  kind              String    @db.VarChar(16)                 // reviewer | author | book (CHECK); dataset field is `type`
  name              String    @db.VarChar(200)
  author_name       String?   @db.Text                        // books: dataset `author`
  publisher         String?   @db.Text
  genre             String?   @db.Text
  indie_status      String    @default("unknown") @db.VarChar(20)
  hop               Int       @default(0)
  url               String?   @db.VarChar(2048)
  public_note       String?   @db.VarChar(300)
  metadata          Json      @default("{}")                  // tone, cautions, first_seen + future keys
  match_key         String    @db.VarChar(400)
  is_seed           Boolean   @default(false)
  sort_order        Int       @default(0)
  status            String    @default("active") @db.VarChar(12)   // active | archived | merged (CHECK)
  merged_into_id    String?
  first_wave        Int
  last_wave         Int
  archived_in_wave  Int?
  archived_at       DateTime?
  merged_at         DateTime?
  created_at        DateTime  @default(now())
  updated_at        DateTime  @updatedAt

  merged_into       RecommendationNode?  @relation("NodeMerge", fields: [merged_into_id], references: [id], onDelete: Restrict)
  merged_from       RecommendationNode[] @relation("NodeMerge")
  slug_aliases      RecommendationNodeSlugAlias[]
  identifiers       RecommendationIdentifier[]
  edges_out         RecommendationEdge[] @relation("EdgeSource")
  edges_in          RecommendationEdge[] @relation("EdgeTarget")
  shortlist_items   RecommendationShortlistItem[]
  suggestions       RecommendationSuggestion[]
  // PR 1's schema.prisma edit adds here: reading_items UserReadingItem[]   (NOT part of PR 0: the model does not exist yet)

  @@index([status, kind])
  @@index([match_key])
  @@index([merged_into_id])
  @@map("recommendation_nodes")
}

model RecommendationNodeSlugAlias {
  slug            String   @id @db.VarChar(120)
  node_id         String
  retired_in_wave Int?
  created_at      DateTime @default(now())
  node            RecommendationNode @relation(fields: [node_id], references: [id], onDelete: Restrict)
  @@index([node_id])
  @@map("recommendation_node_slug_aliases")
}

model RecommendationIdentifier {
  id          String   @id @default(uuid())
  node_id     String
  kind        String   @db.VarChar(24)      // isbn | asin | goodreads_book_id | goodreads_author_id | title_alias | name_alias | url_domain | (open)
  value_norm  String   @db.VarChar(200)
  value_raw   String?  @db.VarChar(200)
  source      String   @default("dataset") @db.VarChar(16)   // dataset | manual | import
  created_by  String?
  created_at  DateTime @default(now())
  node        RecommendationNode @relation(fields: [node_id], references: [id], onDelete: Restrict)

  @@unique([node_id, kind, value_norm])
  @@index([kind, value_norm])                // lookup; deliberately NOT globally unique
  @@map("recommendation_identifiers")
}

model RecommendationEdge {
  id              String   @id @default(uuid())
  evidence_key    String   @unique @db.VarChar(64)   // sha256 hex of `${source_node_id}|${target_node_id}|${relation}|${source_url_key}` = edge IDENTITY
  public_id       String   @db.VarChar(100)          // latest dataset edge id; a mutable LABEL, not unique at DB level
  source_node_id  String
  target_node_id  String
  relation        String   @db.VarChar(24)
  edge_type       String   @db.VarChar(24)
  platform        String?  @db.Text
  source_url      String   @db.VarChar(2048)
  source_url_key  String   @db.VarChar(2048)         // normalizeUrlForCompare(source_url) from recommendations/url-hygiene.ts
  archive_url     String?  @db.VarChar(2048)
  source_status   String?  @db.VarChar(20)
  date_found      String   @db.Text                  // dataset value is an unbounded string
  public_note     String?  @db.VarChar(300)
  metadata        Json     @default("{}")
  sort_order      Int      @default(0)
  status          String   @default("active") @db.VarChar(12)   // active | retired (CHECK)
  first_wave      Int
  last_wave       Int
  retired_in_wave Int?
  created_at      DateTime @default(now())
  updated_at      DateTime @updatedAt
  source          RecommendationNode @relation("EdgeSource", fields: [source_node_id], references: [id], onDelete: Restrict)
  target          RecommendationNode @relation("EdgeTarget", fields: [target_node_id], references: [id], onDelete: Restrict)

  @@index([public_id])
  @@index([target_node_id, status])
  @@index([source_node_id, status])
  @@map("recommendation_edges")
}

model RecommendationShortlistGroup {      // per-publish SNAPSHOT: deleted and recreated; NO table may FK these ids
  id          String  @id @default(uuid())
  reader_type String  @db.VarChar(200)
  blurb       String? @db.VarChar(300)
  sort_order  Int     @default(0)
  items       RecommendationShortlistItem[]
  @@map("recommendation_shortlist_groups")
}

model RecommendationShortlistItem {
  id         String  @id @default(uuid())
  group_id   String
  node_id    String
  why        String  @db.VarChar(300)
  quote      String? @db.VarChar(500)
  source_url String? @db.VarChar(2048)
  sort_order Int     @default(0)
  group RecommendationShortlistGroup @relation(fields: [group_id], references: [id], onDelete: Cascade)
  node  RecommendationNode           @relation(fields: [node_id], references: [id], onDelete: Restrict)
  @@index([group_id])
  @@index([node_id])
  @@map("recommendation_shortlist_items")
}

model RecommendationPublishedGraph {
  key          String   @id @db.VarChar(24)       // 'graph' | 'match_index'
  dataset_id   String?
  wave         Int?
  etag         String   @db.VarChar(64)
  body         Json
  generated_at DateTime @default(now())
  @@map("recommendation_published_graph")
}
```

**Additive columns on existing models:**

```prisma
model RecommendationDataset {
  // ...existing fields...
  applied_at     DateTime?
  import_plan    Json?        // operator decisions, see 8.5
  import_report  Json?        // result of the last apply or rehearsal, see 8.6
}
model RecommendationSuggestion {
  // ...existing fields...
  matched_anchor_ref String?   // nullable node uid
  matched_anchor     RecommendationNode? @relation(fields: [matched_anchor_ref], references: [id], onDelete: SetNull)
}
```

The slug columns on suggestions (`matched_anchor_node_id`, `resulting_edge_id`) stay unchanged for the MCP and CSV contracts. `resulting_edge_id` is an advisory string that nothing resolves [V]: written by `updateSuggestion`, emitted in the CSV export and accepted by the MCP tool, and never joined. No `resulting_edge_ref` is added.

**Dataset schema changes** (`backend/src/recommendations/dataset.schema.ts`; `schema_version` stays `z.literal(1)`):

```ts
// NodeSchema additions, all optional
uid: z.string().uuid().optional(),
identifiers: z.array(z.object({ kind: z.string().max(24), value: z.string().max(60) })).max(20).optional(),
aliases: z.array(text(200)).max(10).optional(),
previous_ids: z.array(slug).max(5).optional(),
merges: z.array(slug).max(5).optional(),
// bounds added in the same PR
NodeSchema.id        → .max(120)
EdgeSchema.from/to   → .max(120)
EdgeSchema.date_found→ .max(120)
```

`z.object` strips unknown keys today. Retaining these keys means a graph export (which includes `uid` and `identifiers`) re-validates and re-uploads cleanly, and step 2 of the algorithm can hit. The `.max(120)` bounds only reject future uploads, and the backfill dry-run reports any already-published value over 120 characters before anything is written. Text fields keep the existing HTML-refusing `text()` helper.

### 8.3 Identifier policy

- **Kinds.** `isbn` is always a checksum-valid ISBN-13 (ISBN-10 converted on write, original in `value_raw`, invalid checksums rejected). `asin` is uppercased. `goodreads_book_id` is digits. `title_alias` is a normalized title (or title+author) key. `name_alias` covers pen names. The kind list is open text, so StoryGraph or LibraryThing ids need no migration.
- **Identifiers are lookup hints, never identity.** Uniqueness is per node `(node_id, kind, value_norm)` and not global, because aliases are legitimately shared and a merge needs temporary overlap.
- **Collision check.** For strong kinds (`isbn`, `asin`, `goodreads_book_id`), if the value is owned by a different **active** node, the importer raises a blocking `identifier_conflict` and the Backstage editor returns 409 `identifier_conflict`. The exits are merge, or reject the identifier. Alias kinds only warn. A client hitting two nodes through one identifier treats it as ambiguous and shows the confirm drawer, never an auto-match.
- **Dataset identifiers are add-only** (`source='dataset'`). A later wave omitting identifiers can never erase curated ones. Removal is a Backstage action.
- **Exposure.** Identifiers appear only in the match-index (served from PR 1), never in the page payload.

### 8.4 Shared normalizer

One pure module, duplicated in two languages and tested against shared golden vectors:
- `backend/src/recommendations/identity/normalize.ts` (PR 0)
- `frontend/lib/readingList/normalize.ts` (PR 1)
- `backend/src/recommendations/identity/golden-vectors.json` (PR 0), copied to `frontend/lib/readingList/__fixtures__/golden-vectors.json` (PR 1). Both jest suites load it. **The CI `diff` check that fails when the copies differ is added in PR 1**, when the second copy first exists.

Exports: `normTitle`, `normAuthor`, `matchKey`, `isbnTo13`. Rules:
- NFKD, strip diacritics, lowercase.
- `&`→`and`, strip punctuation.
- Drop leading articles ("the/a/an").
- Collapse initials ("J. R. R." → "jrr").
- Remove a trailing series parenthetical `(Series, #3)`.
- `Last, First` → `first last`.
- Author key is the last name plus first initial for fallbacks.
- `matchKey = book|titleKey|authorKey` or `p|nameKey` for people, truncated to 400.

### 8.5 Wave apply: identity algorithm

`planApply(dataset, import_plan)` is **pure and read-only** over (payload, current tables). `applyDataset(tx, …)` executes the same plan, and `createDraft` and `GET …/plan` return the same plan as `apply_plan`.

**`import_plan` JSON (stored on the dataset row):**

```json
{
  "version": 1,
  "saved_at": "2026-12-27T10:00:00.000Z",
  "saved_by": "<user id>",
  "nodes": {
    "<incoming slug>": {
      "action": "bind | new | merge | reclaim",
      "uid": "<uuid, for bind>",
      "merge_into": "<uid, for merge>",
      "slug_collision": "reactivate | new_work_reclaim_slug | new_work_rename",
      "rename_to": "<slug, for new_work_rename>"
    }
  },
  "ack": { "merges": ["<loser slug>"], "mass_archive": false, "reclaim_merged_alias": ["<slug>"] }
}
```

`saved_at` and `saved_by` are set by the server on every `resolve`; any client-supplied values are ignored. `resolve` validates the body with a zod schema: every `nodes` key must be a slug present in the dataset payload, every `uid` and `merge_into` must exist, enums are closed, and unknown keys are rejected (400).

**Per incoming node, in order:**

| Step | Rule | Outcome |
|---|---|---|
| 1 | `import_plan.nodes[slug]` exists | Binds as told |
| 2 | Incoming `uid` present | Binds to that node. If the bound node's `match_key` differs from the incoming `match_key`, it is a blocking `uid_mismatch`. |
| 3 | `slug` equals a node's current slug or an alias slug | Binds if the node is `active`, or corroborated (slug namespace rule below). `author`↔`reviewer` kind change is allowed in place (warning). `book`↔person is blocking (`kind_change_with_readers`) **only when** the hook `countReaders` reports readers for the node; with no hooks registered (PR 0) the count is 0, so the change is allowed in place with a warning. If the slug matched an alias, the node's slug swaps back to it and the current slug becomes an alias, so a rename reverses on rollback. |
| 4 | Declared `previous_ids` | Binds and moves the old slug to aliases |
| 5 | A strong identifier matches exactly one node and that node's slug is absent from the incoming set | Rename. Bound and logged. |
| 6 | A strong identifier matches a node whose slug is still present, or several nodes | Blocking `duplicate_work` |
| 7 | Normalized `match_key` equals exactly one unclaimed node | Blocking `probable_rename` (operator picks "same node" or "new") |
| 8 | Else | New node (new uuid), subject to the slug namespace rule |

**Slug namespace rule.** One namespace made of live slugs, archived-node slugs (archived nodes keep theirs) and alias slugs (including aliases of merged nodes). It is enforced under the publish lock, re-checked by `verify`, and each table's own unique key is the backstop. If an incoming slug equals an archived node's slug or a retired alias:

- If `match_key` equals the holder's, or an identifier agrees, it is a **reactivation**.
- Otherwise step 3 does not bind and the plan raises blocking `slug_collision`, showing both works. The operator chooses:
  - `reactivate`: it is the same work after all.
  - `new_work_reclaim_slug`: an archived holder's slug is rewritten to `<slug>~a<wave>` (row and readers survive), or an alias row is deleted. The new node takes the clean slug, and old deep links now resolve to the new work. The plan states this. Reclaiming an alias of a **merged** node additionally needs `ack.reclaim_merged_alias`.
  - `new_work_rename`: the operator supplies `rename_to`, and the bot is told to use it next wave.
- A live node renamed onto a slug held by an archived node or alias follows the same rule. A rename onto a slug held by another active node is an ordinary duplicate-slug error already caught inside the dataset by zod.

**Slug rename.** The node row keeps its id and takes the new slug. The old slug is inserted into `slug_aliases`. Edges, items and suggestions are unaffected.

**Merge** (`merges: ['dup-slug']` on the survivor, or Backstage). `mergeNodes(survivorId, loserId)` runs in one transaction **that first takes `pg_advisory_xact_lock(hashtext('recommendations_graph'))`**. A publish already holds that lock when it calls `mergeNodes`, and the Backstage merge endpoint takes it itself, so a merge and a publish can never interleave:
- Preconditions: the survivor is `active`, the loser is not the survivor, and the loser is not already `merged` (otherwise 409 `merge_invalid` on the Backstage endpoint). A loser with merged children has them flattened onto the survivor (`merged_into` depth is always 1).
- Loser: `status='merged'`, `merged_into_id`, `merged_at`. The loser's slug moves to the survivor's aliases.
- Identifiers move, deduped by `(kind, value_norm)`.
- Edges repoint and `evidence_key` is recomputed. A collision with an existing edge retires the duplicate. A survivor→survivor self-loop is retired.
- Shortlist items and `suggestions.matched_anchor_ref` repoint.
- **Extension hook.** PR 0 touches only PR 0 tables, but `mergeNodes` and `planApply` call an injectable provider token `RECOMMENDATION_NODE_HOOKS` (a multi-provider list). Each hook implements `countReaders(nodeIds): Promise<Map<string, number>>` (distinct users with a matched item) and `repointOnMerge(tx, loserId, survivorId): Promise<void>`. With no hooks registered, `countReaders` is 0 and `repointOnMerge` is a no-op. PR 1 registers the reading-list hook, with no raw SQL against a table that may not exist yet. **The exact repoint order and collision rules are specified in 9.1 ("Merge repoint order").**
- Audited via `AuditLogService` (event `recommendations.node_merged`), with metadata holding loser id, repointed edge ids and retired edge ids, enough for a future `unmerge`.
- Every merge, including one declared in a dataset, is a blocking `merge_requires_ack` until `ack.merges` lists it. The plan shows the loser's reader count. The Backstage endpoint's `acknowledge: true` is the equivalent acknowledgement for a direct merge.

**Removal.** Nodes absent from the dataset become `archived` (`archived_in_wave`, `archived_at`), and their edges become `retired`. Nothing is hard-deleted. **Mass-archive guard:** if a dataset would archive more than `max(20, 10% of active nodes)`, the plan raises blocking `mass_archive`, which needs `ack.mass_archive = true`.

**Re-add.** An incoming node matching an archived node (by slug with corroboration, alias, identifier or operator decision) is reactivated with the same uid. Retired edges whose `evidence_key` reappears are reactivated. `merged` nodes are never reactivated: an incoming reference to a merged node's slug binds to the survivor via the alias.

**Edges.**
- Incoming edges are bound to node uids via the binding map, then keyed by `evidence_key`.
- A key match updates in place and sets `public_id` to the incoming id. The producer may renumber edge ids freely. A reused id for a changed source or target is just a new tuple (old retired, new created).
- Two incoming edges with the same `evidence_key` are de-duplicated (first wins). The rest are listed in `import_report.deduped_edges`, and `verify` flags this because the assembled graph would differ from the stored blob. The operator fixes the dataset before cutover.
- `public_id` uniqueness among active edges is guaranteed by the dataset's own zod check, and `verify` re-checks it.

**Shortlist.** Per apply, inside the transaction: delete all items, delete all groups, then `createMany` the incoming ones with `sort_order` and node uids resolved through the binding map. A migration comment forbids any future FK to shortlist ids.

**Seeds.** `is_seed` is reset to false for all nodes, then set from the incoming `seeds`.

**Write strategy.** Load all current rows in a few queries, diff in memory, `createMany` new rows (chunks of 500), and `update` only changed rows. A typical wave touches few rows. The one-time backfill is mostly `createMany`.

**Rollback limits.** Re-publishing an older dataset reverses archivals (reactivation), renames (alias-slug swap) and edge changes (retire and reactivate by `evidence_key`). It does **not** reverse merges, and the old dataset's loser slug resolves to the survivor. `unmerge` is out of scope for v1, which is why merges always need acknowledgement.

### 8.6 Publish, apply and rehearsal behaviour by mode

**Apply modes.** Every apply records one of three modes in `import_report.mode`:
- `shadow`: blocking items take recorded defaults and never block (dataset-mode publish, and `reapply` while the flag is `dataset`).
- `strict`: an unresolved blocking item aborts with 409 `plan_blocked` and writes nothing (tables-mode publish, `backfill?apply=true`, and `reapply` while the flag is `tables`).
- `dry_run`: strict, and always rolled back (rehearsal).

**`import_report` shape** (stored on the dataset row after every apply or rehearsal; it holds the **last** one for that row):

```json
{ "kind": "publish | backfill | reapply | rehearsal", "mode": "shadow | strict | dry_run",
  "counts": { "created": 0, "updated": 0, "archived": 0, "merged": 0, "edges_added": 0, "edges_retired": 0 },
  "deduped_edges": [], "blocking_suppressed": false,
  "defaulted_decisions": [ { "code": "slug_collision", "slug": "ember-gate", "applied": "new_work_rename", "generated_slug": "ember-gate-w7" } ],
  "roundtrip_equal": null, "rehearsed_at": null, "last_backfill_at": null,
  "error": null, "duration_ms": 0 }
```

- `roundtrip_equal` and `rehearsed_at` are set only by a rehearsal.
- `last_backfill_at` is set to the current time by a backfill apply. A later `reapply` on the same dataset **carries it forward unchanged** (copied from the previous report), so a backfill is never forgotten when its report is overwritten. A publish of a different dataset starts with `null`.

**Mode `dataset` (Deploy A, the dual-write window).** Public behaviour equals today's.
1. **Warm-up.** Before the first transaction the service runs a trivial `SELECT 1` (up to 3 tries, 2 s apart) so a cold Neon compute wakes before any timeout clock starts.
2. Run today's exact `$transaction([archive previous, publish this])`. It succeeds or fails exactly as now.
3. After it commits, run the table apply in a **separate** transaction inside try/catch (shadow mode). It takes the same `pg_advisory_xact_lock`.
   - Blocking conflicts do **not** block. Unresolved decisions take recorded defaults: `probable_rename` → `new`; `duplicate_work` → `new` and the conflicting identifier is skipped; `identifier_conflict` → skip the identifier; `slug_collision` → `new_work_rename` (generation rule below); `uid_mismatch` → ignore the uid and continue with step 3 of the algorithm; `merge_requires_ack` → merge not performed; `mass_archive` → applied; `kind_change_with_readers` → in place with a warning (cannot occur before PR 1). `import_report.blocking_suppressed = true` and each default is listed in `import_report.defaulted_decisions`.
   - **Generated slug rule (defaulted `slug_collision`).** Candidates are tried in order: `<slug>-w<wave>`, then `<slug>-w<wave>-2`, `-3`, … up to `-20`. The base is truncated so the candidate is at most 120 characters. For each candidate: if a node already holds it **and** that node's `match_key` equals the incoming `match_key`, bind to it (this makes `reapply` idempotent instead of minting a new node each time); otherwise, if the candidate is free in the slug namespace, use it; otherwise try the next. If all 20 are taken the apply fails with `import_report.error = 'slug_default_exhausted'`, `table_apply: 'failed'`, and the publish response is unaffected.
   - **Cleanup of defaulted nodes.** In dataset mode these nodes are never public, because public reads use the stored payload. They are listed in `defaulted_decisions`, in the Datasets tab banner, and in `verify.defaulted_decisions` (a count). The cutover gate (8.10) requires the **latest apply of the published dataset to have zero defaulted decisions**, which means the owner records explicit decisions and re-applies (`reapply`, or backfill apply) first. A stray node created by an earlier default whose slug is absent from that dataset is **archived** by the explicit apply (never deleted, doctrine 4) and is reported in the counts.
   - An exception is caught, stored in `import_report.error`, and audit-logged. It never fails the publish response.
4. Response gains `table_apply: 'ok' | 'applied_with_defaults' | 'failed'`. The Datasets tab shows a banner with a retry button (`POST admin/datasets/:id/reapply`).
5. The resolve endpoint, the plan panel and the rehearse endpoint ship in Deploy A, so the owner can rehearse every decision on real drafts with no risk and no publish.

**Mode `tables` (after cutover).** The service runs the same warm-up, then one interactive `$transaction(async tx => …, {timeout: 60_000, maxWait: 10_000})`:
1. `SELECT pg_advisory_xact_lock(hashtext('recommendations_graph'))`.
2. Re-run `planApply`. Any unresolved blocking item → throw **409 `plan_blocked`** with the plan; nothing is written.
3. Archive the previously published dataset row and publish this one (existing semantics).
4. Apply to tables (write only what changed).
5. Regenerate both `recommendation_published_graph` rows.
6. Set `applied_at` and `import_report` (`kind: 'publish'`, `mode: 'strict'`).
7. Audit log: existing `recommendations.dataset_published` plus `apply` metadata.

If the transaction exceeds its timeout or cannot start within `maxWait` (Prisma `P2028`, for example a cold Neon that did not wake in time), the whole publish rolls back, nothing is written, the lock is released, and the endpoint returns **503 `publish_timeout`** with "The database was busy or waking up. Nothing was changed. Retry." The operation is safe to retry. A cold-start overrun inside the shadow step of dataset mode becomes `table_apply: 'failed'` with the retry banner.

**Rehearsal (`POST /recommendations/admin/datasets/:id/rehearse`, D25).** It exercises the real planner, binder, writer and assembler against the real tables and **changes nothing**. It works in both flag modes and only on a dataset whose `status` is `draft` (otherwise 409 `rehearse_invalid`).
1. If `import_plan.saved_at` is null (the owner never pressed Save decisions or Confirm plan), return 409 `plan_not_confirmed` before any database work.
2. Run the warm-up, then one interactive `$transaction` with the same `timeout` and `maxWait` as tables mode. Take `pg_advisory_xact_lock`.
3. Run `planApply` in strict mode. An unresolved blocking item → 409 `plan_blocked` with the plan.
4. Run `applyDataset(tx, …)` exactly as a tables-mode publish would, then run the assembler **on the same transaction** and compare `toPublicPayload(assembled)` with `toPublicPayload(draft.payload)` (excluding `uid`). The result is `roundtrip_equal`.
5. Throw an internal rollback sentinel carrying the counts. The transaction rolls back: no `recommendation_*` row, no read-model row, no dataset status, `published_at` or `applied_at` has changed, and the public graph bytes and ETag are untouched.
6. After the rollback, **outside** the transaction, write `import_report` on the draft row: `kind: 'rehearsal'`, `mode: 'dry_run'`, the counts, `roundtrip_equal`, `rehearsed_at = now`, `error: null`, `defaulted_decisions: []`. Audit-log `recommendations.graph_rehearsed`.
7. Response `200 { "rehearsal": { "dataset_id", "wave", "counts", "roundtrip_equal", "rehearsed_at" }, "import_report": {…} }`. A timeout returns 503 `publish_timeout` (same body: nothing was changed).

The draft is never published and may be deleted afterwards (today's `deleteDraft`). Deleting it deletes the rehearsal record with it, so the owner re-runs the rehearsal if the gate needs it. Rehearsal holds the advisory lock for its duration, so a concurrent publish waits behind it, bounded by the 60 s timeout.

### 8.7 SQL migration

File: `backend/prisma/migrations/20261227100000_recommendation_graph_tables/migration.sql`. The timestamp must sort after the latest existing migration (`20261225200000_add_sing_along_module` [V by listing]), so re-check `ls backend/prisma/migrations` at build time. It is purely additive and holds no long lock.

```sql
-- PR 0: relational recommendations graph (additive only; idempotent)
CREATE TABLE IF NOT EXISTS "recommendation_nodes" (
  "id" TEXT NOT NULL,
  "slug" VARCHAR(120) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "author_name" TEXT, "publisher" TEXT, "genre" TEXT,
  "indie_status" VARCHAR(20) NOT NULL DEFAULT 'unknown',
  "hop" INTEGER NOT NULL DEFAULT 0,
  "url" VARCHAR(2048), "public_note" VARCHAR(300),
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "match_key" VARCHAR(400) NOT NULL,
  "is_seed" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(12) NOT NULL DEFAULT 'active',
  "merged_into_id" TEXT,
  "first_wave" INTEGER NOT NULL, "last_wave" INTEGER NOT NULL,
  "archived_in_wave" INTEGER, "archived_at" TIMESTAMP(3), "merged_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "recommendation_nodes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_nodes_kind_chk" CHECK ("kind" IN ('reviewer','author','book')),
  CONSTRAINT "recommendation_nodes_status_chk" CHECK ("status" IN ('active','archived','merged')),
  CONSTRAINT "recommendation_nodes_merge_chk" CHECK (("status" = 'merged') = ("merged_into_id" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_nodes_slug_key" ON "recommendation_nodes"("slug");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_status_kind_idx" ON "recommendation_nodes"("status","kind");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_match_key_idx" ON "recommendation_nodes"("match_key");
CREATE INDEX IF NOT EXISTS "recommendation_nodes_merged_into_id_idx" ON "recommendation_nodes"("merged_into_id");
DO $$ BEGIN
  ALTER TABLE "recommendation_nodes" ADD CONSTRAINT "recommendation_nodes_merged_into_id_fkey"
    FOREIGN KEY ("merged_into_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "recommendation_node_slug_aliases" (
  "slug" VARCHAR(120) NOT NULL, "node_id" TEXT NOT NULL, "retired_in_wave" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_node_slug_aliases_pkey" PRIMARY KEY ("slug"),
  CONSTRAINT "recommendation_node_slug_aliases_node_id_fkey" FOREIGN KEY ("node_id")
    REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE INDEX IF NOT EXISTS "recommendation_node_slug_aliases_node_id_idx" ON "recommendation_node_slug_aliases"("node_id");

CREATE TABLE IF NOT EXISTS "recommendation_identifiers" (
  "id" TEXT NOT NULL, "node_id" TEXT NOT NULL, "kind" VARCHAR(24) NOT NULL,
  "value_norm" VARCHAR(200) NOT NULL, "value_raw" VARCHAR(200),
  "source" VARCHAR(16) NOT NULL DEFAULT 'dataset', "created_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_identifiers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_identifiers_node_id_fkey" FOREIGN KEY ("node_id")
    REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_identifiers_node_kind_value_key" ON "recommendation_identifiers"("node_id","kind","value_norm");
CREATE INDEX IF NOT EXISTS "recommendation_identifiers_kind_value_norm_idx" ON "recommendation_identifiers"("kind","value_norm");

CREATE TABLE IF NOT EXISTS "recommendation_edges" (
  "id" TEXT NOT NULL, "evidence_key" VARCHAR(64) NOT NULL, "public_id" VARCHAR(100) NOT NULL,
  "source_node_id" TEXT NOT NULL, "target_node_id" TEXT NOT NULL,
  "relation" VARCHAR(24) NOT NULL, "edge_type" VARCHAR(24) NOT NULL,
  "platform" TEXT, "source_url" VARCHAR(2048) NOT NULL, "source_url_key" VARCHAR(2048) NOT NULL,
  "archive_url" VARCHAR(2048), "source_status" VARCHAR(20), "date_found" TEXT NOT NULL,
  "public_note" VARCHAR(300), "metadata" JSONB NOT NULL DEFAULT '{}',
  "sort_order" INTEGER NOT NULL DEFAULT 0, "status" VARCHAR(12) NOT NULL DEFAULT 'active',
  "first_wave" INTEGER NOT NULL, "last_wave" INTEGER NOT NULL, "retired_in_wave" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "recommendation_edges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_edges_status_chk" CHECK ("status" IN ('active','retired')),
  CONSTRAINT "recommendation_edges_source_fkey" FOREIGN KEY ("source_node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "recommendation_edges_target_fkey" FOREIGN KEY ("target_node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS "recommendation_edges_evidence_key_key" ON "recommendation_edges"("evidence_key");
CREATE INDEX IF NOT EXISTS "recommendation_edges_public_id_idx" ON "recommendation_edges"("public_id");
CREATE INDEX IF NOT EXISTS "recommendation_edges_target_status_idx" ON "recommendation_edges"("target_node_id","status");
CREATE INDEX IF NOT EXISTS "recommendation_edges_source_status_idx" ON "recommendation_edges"("source_node_id","status");

CREATE TABLE IF NOT EXISTS "recommendation_shortlist_groups" (
  "id" TEXT NOT NULL, "reader_type" VARCHAR(200) NOT NULL, "blurb" VARCHAR(300),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "recommendation_shortlist_groups_pkey" PRIMARY KEY ("id"));
-- NOTE: shortlist rows are a per-publish snapshot (deleted and recreated). No table may FK them.
CREATE TABLE IF NOT EXISTS "recommendation_shortlist_items" (
  "id" TEXT NOT NULL, "group_id" TEXT NOT NULL, "node_id" TEXT NOT NULL,
  "why" VARCHAR(300) NOT NULL, "quote" VARCHAR(500), "source_url" VARCHAR(2048),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "recommendation_shortlist_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recommendation_shortlist_items_group_fkey" FOREIGN KEY ("group_id") REFERENCES "recommendation_shortlist_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "recommendation_shortlist_items_node_fkey" FOREIGN KEY ("node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE INDEX IF NOT EXISTS "recommendation_shortlist_items_group_id_idx" ON "recommendation_shortlist_items"("group_id");
CREATE INDEX IF NOT EXISTS "recommendation_shortlist_items_node_id_idx" ON "recommendation_shortlist_items"("node_id");

CREATE TABLE IF NOT EXISTS "recommendation_published_graph" (
  "key" VARCHAR(24) NOT NULL, "dataset_id" TEXT, "wave" INTEGER, "etag" VARCHAR(64) NOT NULL,
  "body" JSONB NOT NULL, "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_published_graph_pkey" PRIMARY KEY ("key"));

ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "applied_at" TIMESTAMP(3);
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "import_plan" JSONB;
ALTER TABLE "recommendation_datasets" ADD COLUMN IF NOT EXISTS "import_report" JSONB;
ALTER TABLE "recommendation_suggestions" ADD COLUMN IF NOT EXISTS "matched_anchor_ref" TEXT;
DO $$ BEGIN
  ALTER TABLE "recommendation_suggestions" ADD CONSTRAINT "recommendation_suggestions_matched_anchor_ref_fkey"
    FOREIGN KEY ("matched_anchor_ref") REFERENCES "recommendation_nodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
```

Notes:
- `ADD CONSTRAINT` has no `IF NOT EXISTS`, so FKs added to a pre-existing table are guarded with `DO $$ … EXCEPTION WHEN duplicate_object`. Constraints inside `CREATE TABLE IF NOT EXISTS` are covered by the table-level guard.
- **[U]** The guard style is not used in the other migrations: `grep -r duplicate_object backend/prisma/migrations` found no hits. It is still valid PostgreSQL, but the implementer must confirm the new migration passes `prisma migrate dev` drift detection. If Prisma's shadow-DB diff disagrees on constraint names, rename the SQL constraints to Prisma's defaults (R8).
- **Do not** run `prisma migrate dev` against production. Deploy runs `migrate deploy` via `db-prepare.sh` over the direct URL (6.1).
- A **migration lint test** (a jest spec that reads the new `migration.sql` files) fails if they contain `DROP`, `RENAME`, `ALTER COLUMN`, `SET NOT NULL`, `UPDATE`, `DELETE` or `TRUNCATE`, so "additive only" is machine-checked.

### 8.8 Assembler (read model) fidelity

The assembler produces the public payload so that, in `tables` mode, `toPublicPayload(assemble())` equals the stored dataset payload except for `uid`:
- Omit null and undefined fields.
- Preserve array order via `sort_order`.
- Take `schema_version`, `generated_at` (the original ISO string), `wave` from the published dataset row, and `seeds` from `is_seed` (ordered by `sort_order`).
- Include only `active` nodes, and `active` edges whose endpoints are both active.
- `id` = current slug, `type` = `kind`, `author` = `author_name`, edge `id` = `public_id`, edge `from`/`to` = current endpoint slugs.
- Emit `metadata.tone`, `metadata.cautions` and `metadata.first_seen` back as top-level keys. Other metadata keys are emitted only from the whitelist `PUBLIC_NODE_METADATA_KEYS`.
- Rebuild `shortlist` from the tables.
- Never emit identifiers, aliases, `previous_ids` or `merges`.
- `etag` is the sha256 of the canonical (stable key order) JSON.

**Match-index body** (key `match_index`, built and checked in PR 0, served only by `GET /recommendations/match-index` from PR 1, D5/D24):

```json
{ "etag": "9c1f…", "wave": 7,
  "books": [ { "uid": "…", "slug": "dragons-of-ash", "tk": "dragons of ash", "ak": "smith j",
               "isbn": ["9780756404741"], "asin": ["B00ABC1234"], "gr": ["123456"], "alias": ["dragons of ash a novel"] } ] }
```

Only active books. About 150 bytes per book, so 1,500 books is roughly 225 KB raw and about 50 KB gzipped.

### 8.9 API contracts (PR 0)

All admin routes: `JwtAuthGuard → BackstageGuard → CapabilityGuard` with `@RequiresCapability('recommendations.publish')`. Custom errors are thrown as Nest `HttpException`s with an object body `{ statusCode, code, message }` (plus extra fields such as `plan`); validation 400s from the global `ValidationPipe` keep Nest's default body. An unknown dataset or node id returns Nest's default 404 body (no `code`).

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/recommendations/graph` | `OptionalJwtAuthGuard`, `@PublicCache(60)` | **Existing. Unchanged in PR 0 apart from `nodes[].uid` in `tables` mode.** Same envelope `{published, dataset:{id,wave,generated_at,published_at,payload,stats}}`. In `dataset` mode the serialized bytes equal what base commit `1a9b29e` returns for the same stored row. The additive `features` field arrives in PR 1 (9.4). Header and gate logic unchanged. |
| POST | `/recommendations/suggestions` | Optional JWT + Turnstile | **Existing**, unchanged. It now matches anchors through `getPublishedPayload()` and populates `matched_anchor_ref`. |
| POST | `/recommendations/admin/datasets` | admin | **Existing.** Response gains `apply_plan`. |
| GET | `/recommendations/admin/datasets` | admin | **Existing.** Each row gains `plan_summary`. |
| GET | `/recommendations/admin/datasets/:id/plan` | admin | Fresh dry-run plan against current tables. |
| POST | `/recommendations/admin/datasets/:id/resolve` | admin | Body `{ import_plan }`, validated (8.5). Sets `saved_at`/`saved_by`. Returns the new plan. |
| POST | `/recommendations/admin/datasets/:id/rehearse` | admin | Rolled-back strict apply of a **draft** (8.6). 200 `{ rehearsal, import_report }`. 409 `plan_not_confirmed`, 409 `plan_blocked`, 409 `rehearse_invalid` (not a draft), 503 `publish_timeout`. Changes no live content. |
| POST | `/recommendations/admin/datasets/:id/publish` | admin | **Existing.** Dataset mode: unchanged plus `table_apply`. Tables mode: 409 `plan_blocked` if blocked, 503 `publish_timeout` on a transaction timeout. |
| POST | `/recommendations/admin/datasets/:id/reapply` | admin | Retry the apply of a **published** dataset. Mode `shadow` while the flag is `dataset`, `strict` while it is `tables` (409 `plan_blocked` if unresolved). Returns `{table_apply, import_report}`. |
| GET | `/recommendations/admin/graph/export` | admin | Live graph as a v1 dataset including `uid` and `identifiers` (the next wave starts from authoritative ids). |
| POST | `/recommendations/admin/graph/backfill?apply=true` | admin | Dry run by default. With `apply=true`, runs `applyDataset` in **strict** mode on the published dataset using its `import_plan` (unresolved blocking items → 409 `plan_blocked`, nothing written) and writes `import_report.kind = 'backfill'` and `last_backfill_at`. |
| GET | `/recommendations/admin/graph/verify` | admin | Verification report (8.10). Read-only. |
| GET | `/recommendations/admin/nodes` | admin | Query `status=active\|archived\|merged`, `kind`, `q`, `page`, `page_size≤100`. Includes `reader_count` (0 until PR 1). |
| GET | `/recommendations/admin/nodes/:id` | admin | Node detail (identifiers, aliases, merged children, reader count). |
| GET/PUT | `/recommendations/admin/nodes/:id/identifiers` | admin | PUT body `{kind, value}` adds one. 409 `identifier_conflict` for a strong kind owned by another active node. Normalizes the value (ISBN-13). |
| DELETE | `/recommendations/admin/nodes/:id/identifiers/:identifierId` | admin | Removes one. 204. |
| POST | `/recommendations/admin/nodes/:id/merge` | admin | `:id` is the survivor. Body `{ loser_id, acknowledge: true }`. 400 `acknowledge_required` otherwise. 409 `merge_invalid` if the survivor is not active, the loser equals the survivor, or the loser is already merged. Takes the publish advisory lock (8.5). |
| GET/PUT | `/recommendations/admin/flags` | admin | PR 0 body `{ graph_source?: 'dataset'\|'tables' }`. Audited (`recommendations.flags_changed`). Setting `graph_source=tables` is refused (409 `cutover_gate_failed`, with the failing checks listed) unless the cutover gate (8.10) passes at PUT time. |

`GET /recommendations/match-index` does **not** exist in PR 0 (404), see D24.

**Example: 409 on blocked publish (tables mode)**

```json
{ "statusCode": 409, "code": "plan_blocked", "message": "2 blocking items need a decision",
  "plan": { "blocking": true,
    "blocking_items": [
      { "code": "slug_collision", "slug": "ember-gate", "holder": { "uid": "…", "status": "archived", "name": "Ember Gate" },
        "incoming": { "name": "The Ember Gate (2024)" }, "options": ["reactivate","new_work_reclaim_slug","new_work_rename"], "readers": 14 },
      { "code": "merge_requires_ack", "slug": "dup-slug", "survivor_uid": "…", "readers": 3 } ],
    "summary": { "created": 12, "updated": 40, "renamed": 1, "reactivated": 0, "archived": 2, "merged": 1, "edges_added": 31, "edges_retired": 3 } } }
```

**Example: 200 on rehearsal**

```json
{ "rehearsal": { "dataset_id": "…", "wave": 8, "counts": { "created": 1, "updated": 3, "archived": 0, "merged": 0, "edges_added": 2, "edges_retired": 0 },
                 "roundtrip_equal": true, "rehearsed_at": "2026-12-27T11:00:00.000Z" },
  "import_report": { "kind": "rehearsal", "mode": "dry_run", "error": null, "defaulted_decisions": [] } }
```

**MCP.** `submit_recommendation_dataset`, `list_recommendation_suggestions` and `update_recommendation_suggestion` keep their contracts. `submit_recommendation_dataset` returns additive `apply_plan.summary` and `apply_plan.blocking`. Suggestion output resolves `matched_anchor_node_id` through aliases to the **current slug** on read. Bot-supplied `identifiers`, `aliases`, `previous_ids` and `merges` go through the same HTML-refusing `text()` validation. The MCP surface has no rehearse, resolve or publish tool.

#### 8.9.1 Admin and publish error codes (PR 0)

| Status | `code` | Raised by |
|---|---|---|
| 400 | `acknowledge_required` | merge without `acknowledge: true` |
| 400 | (none, Nest default) | DTO or zod validation, including `resolve` bodies |
| 404 | (none, Nest default) | unknown dataset or node id |
| 409 | `plan_blocked` | tables-mode publish, backfill apply, strict `reapply`, rehearse, with unresolved blocking items (body includes `plan`) |
| 409 | `plan_not_confirmed` | rehearse on a draft whose `import_plan.saved_at` is null |
| 409 | `rehearse_invalid` | rehearse on a dataset that is not a draft |
| 409 | `cutover_gate_failed` | `PUT admin/flags {graph_source:'tables'}` while any gate check fails (body lists the failing checks) |
| 409 | `identifier_conflict` | identifier PUT for a strong kind owned by another active node |
| 409 | `merge_invalid` | merge preconditions (8.5) |
| 503 | `publish_timeout` | publish or rehearse transaction timeout or `maxWait` overrun (`P2028`); nothing was changed |

`import_report.error = 'slug_default_exhausted'` is a stored string, not an HTTP code (8.6). Reading-list codes are in 9.4.

### 8.10 Backfill, verify, cutover and rollback runbook

Flag storage: `SettingsService` key `recommendations.graph_source` (PR 0) and `recommendations.reading_list` (PR 1), read through `getEffective()`. They are new keys, so there is no ISM stability issue. Code defaults (`dataset`, `off`) mean no seed change is needed.

**Runbook (every step is independently live-safe):**

1. **Deploy A.** The migration plus code run with the flag at its `dataset` default. Smoke test: `/recommendations` renders identically, and the HTML flight data contains no `identifiers`, `aliases`, `previous_ids`, `merges` or `uid`.
2. **Backfill dry run:** `POST /recommendations/admin/graph/backfill` (no `apply`). The report lists node and edge counts, ids over 120 characters, `deduped_edges`, and any blocking items with the decisions needed.
3. **Record decisions** via `POST …/datasets/:id/resolve` on the currently published dataset. Resolve every blocking item explicitly.
4. **Backfill apply:** `POST /recommendations/admin/graph/backfill?apply=true`. It is idempotent and strict (unresolved blocking items → 409 `plan_blocked`). It must run **before** step 6, so that the rehearsal is made against populated tables. Every backfill apply starts a new rehearsal epoch (see the rehearsal record below).
5. **Verify:** `GET /recommendations/admin/graph/verify` must be green. Response:

```json
{ "ok": true,
  "counts": { "nodes_active": 812, "nodes_archived": 0, "nodes_merged": 0, "edges_active": 2310, "seeds": 6, "shortlist_items": 24 },
  "payload_checksum": { "assembled": "ab12…", "stored": "ab12…", "equal": true },
  "slugs_equal": true, "edge_public_ids_equal": true,
  "edges_have_active_endpoints": true, "reachability_equal": true,
  "second_apply_changes": 0, "slug_namespace_ok": true, "active_public_id_unique": true,
  "match_index_present": true,
  "deduped_edges": [], "defaulted_decisions": 0,
  "last_shadow_apply": { "error": null, "dataset_id": "…", "matches_published": true },
  "rehearsal": { "recorded": true, "kind": "rehearsal", "dataset_id": "…", "wave": 8, "at": "2026-12-27T11:00:00.000Z" } }
```

   - The checksum compares the assembled payload and the stored payload, both after `toPublicPayload()` and excluding `uid`.
   - `second_apply_changes` is the change count of a **read-only dry-run plan** of the published dataset against the tables (verify is a GET and never writes).
   - `defaulted_decisions` here is a **count** (the length of `import_report.defaulted_decisions` of the latest apply of the published dataset).
   - `ok` is true when every check above passes and `defaulted_decisions` is 0. `rehearsal` is reported separately and is part of the gate, not of `ok`.
6. **Rehearse (no live change).** Two ways satisfy the rehearsal, and neither changes live content:
   - **(a) A real next wave exists.** Record decisions, then publish it normally. It counts when the response shows `table_apply: 'ok'` and the qualifying conditions below hold. If it shows `applied_with_defaults`, record explicit decisions and `reapply` until it does.
   - **(b) No wave is pending.** Upload a draft built from `GET admin/graph/export` with a small edit (for example a changed `public_note`, ideally plus a rename, merge or archive to exercise the decision controls). Open its plan panel, press **Save decisions** (or **Confirm plan** when there is nothing to decide), then press **Rehearse** (`POST …/rehearse`). The result must show `roundtrip_equal: true` and a non-zero change count. The draft is never published and can be deleted afterwards. If the response is 409 `plan_blocked`, record the missing decisions and run it again.

   The owner never publishes a draft only to satisfy the gate, and re-publishing an identical copy is not an option (D25).
7. **Shadow compare (optional, one day).** With the flag at `dataset`, log mismatches between assembled and stored.
8. **Cutover gate** (evaluated **inline by the PUT in step 9**; no stored "latest verify" state is trusted). All must hold:
   - `verify.ok` is true when computed at PUT time;
   - `planApply` of the published dataset has zero unresolved blocking items;
   - the latest apply of the published dataset has zero `defaulted_decisions`;
   - `rehearsal.recorded` is true (derived record below, satisfied by a real wave or by a rolled-back rehearsal).
9. **Cutover:** `PUT admin/flags {graph_source:'tables'}`. The call returns 409 `cutover_gate_failed` with the failing checks listed otherwise. From then on, blocking applies and a failed apply rolls the whole publish back. Re-verify the page and the suggestion form.
10. **Rollback:** `PUT admin/flags {graph_source:'dataset'}`. It is instant, needs no deploy, and no data is mutated (dataset rows were never touched). After a period on `tables`, the dataset rows and tables may disagree. **Before cutting over again, repeat steps 2–6** (backfill dry run, decisions, backfill apply, verify, rehearse) **so that every condition of the gate in step 8 holds again**: a green verify, zero blocking items, zero defaulted decisions and a fresh rehearsal. The PUT in step 9 re-evaluates the whole gate inline and returns 409 `cutover_gate_failed` otherwise. Because every backfill apply starts a new rehearsal epoch, a rehearsal recorded before the re-backfill no longer counts. Dropping tables is a later, separate deploy.

**Rehearsal record (D25).** `rehearsal.recorded` is **derived**, with no extra column. Let `T_backfill` be the maximum `import_report.last_backfill_at` over all dataset rows (a backfill apply sets it, and `reapply` carries it forward, 8.6). If no backfill has run, `T_backfill` is null and `rehearsal.recorded` is false. Otherwise it is true when there exists a dataset `D` such that all of the following hold:
- `D.import_plan.saved_at` is not null (the owner pressed Save or Confirm in the plan panel; the server sets it inside `resolve` only);
- `D.import_report.error` is null, `D.import_report.defaulted_decisions` is empty, and the sum of `D.import_report.counts` is at least 1 (the run actually changed or would have changed something);
- **and** one of:
  - **(R) rehearsal:** `kind = 'rehearsal'`, `roundtrip_equal = true` and `rehearsed_at` is later than `T_backfill`;
  - **(P) real wave:** `kind` is `'publish'` or `'reapply'`, `D.published_at` is not null, and `D.applied_at` is later than `T_backfill`. (`reapply` is included so that a publish that applied with defaults, followed by explicit decisions and a clean reapply, still qualifies.)

`verify.rehearsal` returns the `kind`, `dataset_id`, `wave` and time of the latest qualifying dataset. Because the record is derived from the dataset rows, deleting the rehearsed draft removes it.

**Not touched in PR 0:** `deleteDraft`, callouts, the suggestion CSV export, and the Turnstile suggestion path.

### 8.11 Backstage UI (PR 0)

In `/admin/recommendations` (`RecommendationsAdminClient.tsx`):
- **Datasets tab:** an `apply_plan` panel on each draft, showing summary counts, a blocking list with per-item decision controls and acknowledgement checkboxes, a "Save decisions" / "Confirm plan" button (`resolve`), a **Rehearse** button (disabled until the plan is confirmed) that shows the counts and the round-trip result and states "Nothing is published or changed", a `table_apply` banner with Retry that also lists `defaulted_decisions`, and the flag status.
- **New "Nodes" tab:** search and filter (active, archived, merged), node detail with identifiers (add, delete) and aliases, and a merge tool ("This cannot be undone in v1", reader count, acknowledgement checkbox).
- **Graph health card:** the Verify and Backfill buttons, the rehearsal status (from `verify.rehearsal`, with a note that a new backfill apply invalidates it), and the flags editor (`graph_source` only in PR 0).

### 8.12 File-by-file change list (PR 0)

```
backend/prisma/schema.prisma                                   — 7 new models; additive columns/relations on RecommendationDataset and RecommendationSuggestion (no reading_items relation yet)
backend/prisma/migrations/20261227100000_recommendation_graph_tables/migration.sql — 8.7
backend/src/recommendations/migration-lint.spec.ts             — additive-only lint over new migration.sql files (8.7)
backend/src/recommendations/dataset.schema.ts (+ .spec.ts)     — optional uid/identifiers/aliases/previous_ids/merges; .max(120) bounds
backend/src/recommendations/identity/normalize.ts (+ spec)     — shared normalizer
backend/src/recommendations/identity/golden-vectors.json       — shared fixture
backend/src/recommendations/identity/plan-apply.ts             — pure planner
backend/src/recommendations/identity/apply-dataset.ts          — executor (diff-and-write; strict/shadow modes; rollback-sentinel dry-run mode used by rehearse)
backend/src/recommendations/identity/merge.ts                  — mergeNodes + hook provider token
backend/src/recommendations/identity/assemble.ts               — tables → public payload and match index row
backend/src/recommendations/identity/public-payload.ts         — toPublicPayload()
backend/src/recommendations/__fixtures__/graph-envelope-1a9b29e.json — golden bytes captured from base commit 1a9b29e (byte-equality test)
backend/src/recommendations/graph-admin.service.ts             — export, backfill, verify (incl. derived rehearsal record), rehearse, flags, nodes, identifiers
backend/src/recommendations/recommendations.service.ts         — getPublishedPayload() seam; publish() two modes + warm-up; createDraft apply_plan; self-heal read; matchAnchor via seam; matched_anchor_ref
backend/src/recommendations/recommendations.controller.ts      — routes in 8.9 (no change to the public graph envelope)
backend/src/recommendations/dto.ts                             — resolve/merge/identifier/flags DTOs
backend/src/recommendations/recommendations.module.ts          — providers
backend/src/agent/backstage-tools.ts                           — additive apply_plan in submit result; alias-resolved suggestion output
frontend/lib/recommendations.ts                                — optional uid on RecNode
frontend/app/admin/recommendations/RecommendationsAdminClient.tsx — plan panel (incl. Rehearse), Nodes tab, health card
docs/                                                          — see 12.1 item 5
```

---

## 9. PR 1: Logged-in Reading List

### 9.0 Pre-flight (completed 2026-12-27)

1. **Goodreads fixture: done.** Boss supplied a real export (3 data rows, review and private-note columns blank). It is committed byte-identical as `frontend/lib/readingList/__fixtures__/goodreads-export.csv`. **No StoryGraph export was supplied, so only the adapter interface ships and the StoryGraph adapter is deferred.**
2. **Header test: done.** `frontend/__tests__/lib/readingList/goodreads.test.ts` asserts the real header row (23 columns, section 9.6) and that `detect()` accepts the fixture, accepts it with every optional column removed, rejects a StoryGraph-shaped header and rejects a header missing `Exclusive Shelf`.
3. **`/account` page-slug check: not done (no access to staging or production from the build environment).** The Next route `app/(site)/account` wins over the catch-all regardless, and `account` is already pinned in `RESERVED_SLUGS` tests (`backend/src/pages/pages.service.spec.ts`). **Boss or the deployer must still run `pages WHERE parent_id IS NULL AND slug='account' AND deleted_at IS NULL` on staging and production before deploy.**
4. ~~Confirm `AuthContext.register()` stores no tokens~~ Done; a regression test now guards it (`__tests__/contexts/AuthContext.readingList.test.tsx`).
5. **`refresh_token` removal paths: located.** The API client's refresh-failure handler (`frontend/lib/api.ts`) and `AuthContext.logout`; account deletion calls `logout()`. Both now call `clearReadingListDevice()`.

### 9.1 Prisma schema (PR 1)

```prisma
model UserReadingItem {
  id            String    @id @default(uuid())
  user_id       String
  node_id       String?                                        // matched book uid; NULL only for opted-in unmatched/dismissed rows
  source_key    String    @db.VarChar(80)                      // NOT NULL dedupe key (see rules)
  status        String    @default("read") @db.VarChar(12)     // read (room for to_read / dnf)
  rating        Int?                                           // 1..5, null = unrated
  rating_source String?   @db.VarChar(8)                       // manual | import | null
  read_at       DateTime? @db.Date
  source        String    @db.VarChar(16)                      // manual | goodreads | storygraph (first source)
  match_method  String?   @db.VarChar(20)                      // identifier | title_author | fuzzy_confirmed | manual
  match_state   String    @default("matched") @db.VarChar(12)  // matched | unmatched | dismissed
  // Populated ONLY for unmatched/dismissed rows of users with keep_unmatched = true; NULL on matched rows.
  title         String?   @db.VarChar(300)
  author        String?   @db.VarChar(200)
  identifiers   Json?
  created_at    DateTime  @default(now())
  updated_at    DateTime  @updatedAt

  user User               @relation(fields: [user_id], references: [id], onDelete: Cascade)
  node RecommendationNode? @relation(fields: [node_id], references: [id], onDelete: Restrict)

  @@unique([user_id, source_key])
  @@unique([user_id, node_id])        // Postgres: NULL node_id never collides
  @@index([user_id, match_state])
  @@index([node_id])
  @@map("user_reading_items")
}

model UserReadingProfile {
  user_id            String    @id
  keep_unmatched     Boolean   @default(false)
  consented_at       DateTime?
  last_import_at     DateTime?
  last_import_source String?   @db.VarChar(16)
  created_at         DateTime  @default(now())
  updated_at         DateTime  @updatedAt
  user User @relation(fields: [user_id], references: [id], onDelete: Cascade)
  @@map("user_reading_profiles")
}
// model User gets:  reading_items UserReadingItem[]   reading_profile UserReadingProfile?
// model RecommendationNode gets:  reading_items UserReadingItem[]
```

**Dedupe key rules:**
- `source_key` is NOT NULL. A matched row is `n:<node_id>` (a DB CHECK enforces `source_key = 'n:' || node_id` for matched rows, see 9.2). When an unmatched row later matches, its key is rewritten to `n:<node_id>` in the same statement. If a matched row already exists, the two merge by the import merge rule below.
- An unmatched row is `gr:<Goodreads Book Id>` if the export has one, else `tk:<sha256 hex of titleKey|authorKey>` (67 chars, fits in 80).
- Re-reads in one export collapse to one row (the later `read_at` wins).
- Upserts use `(user_id, source_key)`, never the nullable compound unique.

**Import merge rule (uses `rating_source`):**
- A **manual** rating is never overwritten by an import, even if the row originated from Goodreads.
- An import rating (1–5; `0` means unrated) fills a null rating, or replaces a rating whose `rating_source='import'`.
- A blank or zero import rating never clears anything.
- The drawer has a default-off checkbox "Replace my edited ratings with Goodreads ratings". Only it lets an import overwrite a manual rating (request flag `replace_edited_ratings`), and the confirm step shows how many ratings it would change.
- `read_at` is filled only when null. `source` stays the first source.
- Setting a rating in the UI sets `rating_source='manual'`. Clearing sets both `rating` and `rating_source` to null.

**Merge repoint order (PR 1 hook `repointOnMerge(tx, loserId, survivorId)`).** It runs inside `mergeNodes`' transaction, which already holds the publish advisory lock (8.5), and is implemented with the Prisma client (no raw SQL, per CLAUDE.md), in batches of 500 users. The order is what keeps `unique(user_id, source_key)` and `unique(user_id, node_id)` satisfied:
1. Select the loser's matched rows `L`. If there are none, return (this also makes a re-run a no-op).
2. Select the survivor's matched rows `S` for the same users. Collision users `C` are the users present in both.
3. **For each user in `C`:** compute the merged values and **update the survivor row** (its `source_key` is already `n:<survivor>`, so it does not change). Merge rule: a manual rating beats an import rating; if both are manual, the one with the later `updated_at` wins; if neither is manual, the higher rating wins (null loses to non-null); `rating_source` follows the chosen rating, and both are null if neither row has a rating. `read_at` is the later non-null date. `source`, `match_method` and `created_at` come from the older row (first source).
4. **Delete the loser rows of users in `C`.** This must happen before step 5, so no key is ever rewritten onto an existing key.
5. **Update the remaining loser rows** (users not in `C`) in a single `updateMany`: `node_id = survivorId`, `source_key = 'n:' || survivorId`. Both columns change in the same statement, so the CHECK `source_key = 'n:' || node_id` holds throughout.

Flattened children (loser had merged children) run the same hook once per child, in order. `countReaders` counts distinct users with a matched item.

### 9.2 SQL migration (PR 1)

File: `backend/prisma/migrations/20261228120000_user_reading_items/migration.sql` (re-check that the timestamp sorts after PR 0's, and that PR 0 is deployed first because of the FK to `recommendation_nodes`). New tables only, with no `role_capabilities` writes (D1). The migration lint test from 8.7 applies.

```sql
CREATE TABLE IF NOT EXISTS "user_reading_profiles" (
  "user_id" TEXT NOT NULL,
  "keep_unmatched" BOOLEAN NOT NULL DEFAULT false,
  "consented_at" TIMESTAMP(3),
  "last_import_at" TIMESTAMP(3),
  "last_import_source" VARCHAR(16),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_reading_profiles_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "user_reading_profiles_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "user_reading_items" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "node_id" TEXT,
  "source_key" VARCHAR(80) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'read',
  "rating" INTEGER,
  "rating_source" VARCHAR(8),
  "read_at" DATE,
  "source" VARCHAR(16) NOT NULL,
  "match_method" VARCHAR(20),
  "match_state" VARCHAR(12) NOT NULL DEFAULT 'matched',
  "title" VARCHAR(300), "author" VARCHAR(200), "identifiers" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "user_reading_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_reading_items_rating_chk" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5),
  CONSTRAINT "user_reading_items_rating_source_chk" CHECK ("rating_source" IS NULL OR "rating_source" IN ('manual','import')),
  CONSTRAINT "user_reading_items_rating_pair_chk" CHECK (("rating" IS NULL) = ("rating_source" IS NULL)),
  CONSTRAINT "user_reading_items_state_chk" CHECK ("match_state" IN ('matched','unmatched','dismissed')),
  CONSTRAINT "user_reading_items_node_chk" CHECK (("match_state" = 'matched') = ("node_id" IS NOT NULL)),
  CONSTRAINT "user_reading_items_matched_key_chk" CHECK ("match_state" <> 'matched' OR "source_key" = 'n:' || "node_id"),
  CONSTRAINT "user_reading_items_unmatched_title_chk" CHECK ("match_state" = 'matched' OR "title" IS NOT NULL),
  CONSTRAINT "user_reading_items_minimized_chk" CHECK ("match_state" <> 'matched' OR ("title" IS NULL AND "author" IS NULL AND "identifiers" IS NULL)),
  CONSTRAINT "user_reading_items_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "user_reading_items_node_fkey" FOREIGN KEY ("node_id") REFERENCES "recommendation_nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_reading_items_user_source_key_key" ON "user_reading_items"("user_id","source_key");
CREATE UNIQUE INDEX IF NOT EXISTS "user_reading_items_user_node_key" ON "user_reading_items"("user_id","node_id");
CREATE INDEX IF NOT EXISTS "user_reading_items_user_state_idx" ON "user_reading_items"("user_id","match_state");
CREATE INDEX IF NOT EXISTS "user_reading_items_node_id_idx" ON "user_reading_items"("node_id");
```

`rating_pair_chk` (rating and rating_source null together) and `matched_key_chk` (matched key always `n:<node_id>`) are added in this PRD beyond the blueprint, so the provenance column and the dedupe key cannot drift. For a matched row `node_id` is non-null by `node_chk`, so the concatenation is never NULL.

### 9.3 Privacy model (D3)

- **Default:** the server stores only matched rows (`node_id`, rating, `rating_source`, `read_at`, `source`, `match_method`). No title, author or identifier is stored for a matched row, enforced by `user_reading_items_minimized_chk`.
- **Unmatched rows (default, `keep_unmatched = false`)** live in IndexedDB database `aecms-reading-list`, object store `unmatched`, key `<user_id>:<source_key>`. Hygiene (D23): the store is cleared on `logout()`, on every other `refresh_token`-clearing path, on account purge, and on any login by a different user id (all records not prefixed by the current user id are purged); records idle for more than 90 days are purged on the next load of the Recommendations or Account page. When the match-index `etag` differs from the stored one, the client re-runs cascade steps 1–2 on those rows and uploads only newly matched rows. Fuzzy candidates are queued for review in the For You tab.
- **Opt-in retention** (`PUT …/profile {keep_unmatched:true}`): the profile records `consented_at`, the client uploads its unmatched rows, and the server runs `rematchUnmatched()` at publish time for that user (identifier, then `match_key`, never fuzzy). **Opt-out deletes all of the user's unmatched and dismissed rows.** Unmatched retention is capped at 5,000 rows per user (`retention_limit`). Rows with `updated_at` older than 18 months are deleted lazily (on that user's `GET`/import, and in a sweep at publish time). While `keep_unmatched` is true the client does not rematch locally (the server does, and the client sends fuzzy confirmations with `replaces_source_key`, see 9.4).
- **Server-side enforcement.** The import endpoint rejects any item with `match_state != 'matched'` when `keep_unmatched` is false, reporting `rejected: 'retention_off'` per item. This holds against a buggy or malicious client.
- **Never uploaded or stored in any mode:** review text, private notes, shelves other than `read`, the raw CSV. A fuzzy confirmation is never written to global identifiers or aliases.
- **Privacy statement** (shown on `/account/reading-list` and in the import drawer, with both states): "We store which books in this graph you've read and your ratings. Books we can't match stay in this browser unless you choose to keep them on our servers. We never store your reviews or notes, and we never see your file."

**Account deletion purge.** `AuthService.deleteAccount` (`auth.service.ts:856-872`, the `deleted_at` write is at `:867`) currently only sets `deleted_at`, so FK cascade never fires. It becomes `$transaction([user.update({deleted_at}), userReadingItem.deleteMany({where:{user_id}}), userReadingProfile.deleteMany({where:{user_id}})])` using `PrismaService` directly (no circular module dependency). The reject-registration soft-delete (`:1323`) never has items. The client clears IndexedDB on the delete response. A test asserts zero rows after deletion.

### 9.4 API contracts (PR 1)

**Guards for every `/me/*` route and the match-index:** `@UseGuards(JwtAuthGuard, ReadingListGateGuard, UserThrottlerGuard)` in that order. `ReadingListGateGuard` reads `recommendations.reading_list` through `getEffective()` and also applies the backing-page visibility gate (reusing the controller's `gate()` logic, moved into the service). `off` → **404 `reading_list_disabled`**. `owner` → allowed only if **`req.user.role === 'owner'`** (`jwt.strategy.ts:46-49` returns `{ id, email, role: user.role_name, … }` [V]; a customer session of the owner qualifies), otherwise the same 404. `on` → allowed. Every query uses `where: { user_id: req.user.id }`, and no endpoint accepts a `user_id`. The gate is a role-identity rollout check, not a permission, consistent with CLAUDE.md's own `user.role === 'owner'` rule for backstage access.

**Public flag on the graph envelope (PR 1).** `GET /recommendations/graph` gains top-level `features: { reading_list: 'off' | 'owner' | 'on' }`, the normalised value of the key (missing or unknown → `off`), added by the controller to whichever envelope `getPublicGraph()` returns, including the `published: false` one. It does not depend on the caller, so `@PublicCache(60)` and the existing `gate()` header logic are unchanged. A change to the key reaches the public page after the ISR window plus micro-cache (up to about 6 minutes, R14). HTML cached before PR 1 has no `features`, which the client treats as `off`.

**Throttling (D13).** `ThrottlerModule.forRoot([{ name:'default', ttl:60_000, limit:60 }])` is registered **module-locally** in `RecommendationsModule`, mirroring `digital-products.module.ts:24` [V]. There is no global throttler and no `APP_GUARD` [V]. `UserThrottlerGuard` moves to `backend/src/common/user-throttler.guard.ts`, with a re-export file left at the old path (`digital-products/user-throttler.guard.ts`) so existing imports and `user-throttler.guard.spec.ts` keep working. Counters are per instance (accepted, as for Kindle).

| Method | Path | Throttle (per user) | Body cap |
|---|---|---|---|
| GET | `/recommendations/me/reading-list` | 60/min | — |
| GET | `/recommendations/me/reading-list/summary` | 60/min | — |
| PUT | `/recommendations/me/reading-list/items/:nodeId` | 120/min | default |
| DELETE | `/recommendations/me/reading-list/items/:id` | 120/min | — |
| POST | `/recommendations/me/reading-list/import` | **10/hour** | **1 MB** |
| PUT | `/recommendations/me/reading-list/profile` | 10/hour | default |
| DELETE | `/recommendations/me/reading-list?confirm=true` | 5/hour | — |
| GET | `/recommendations/match-index` | 60/min | — |

**Body cap mechanism.** Because there is no `setGlobalPrefix` and the controllers are mounted at `recommendations` (6.4), the Express path of the import route is exactly `/recommendations/me/reading-list/import`. In `main.ts`, register `app.use('/recommendations/me/reading-list/import', express.json({ limit: '1mb' }))` **immediately before** the global `express.json({ limit: '10mb' })` (`main.ts:37`). Nest registers its routes later, at `listen`, so a middleware added in `bootstrap` precedes them.
- **Why the later global parser does not re-parse or break the body.** The same ordering already works today for the webhook routes: `express.raw` is registered at `main.ts:33-34` before the global `express.json`, and the Stripe signature check depends on the global parser leaving that body alone [V in code; behaviour assumed working]. The installed body-parser is `2.2.2` [V `package-lock.json:6314`], not 1.x, so the old `req._body` flag is **not** the mechanism to rely on. Body-parser 2.x skips a request whose stream was already consumed. The exact skip mechanism in 2.2.2 is **[U]** (source not readable in this worktree), so a test pins the behaviour: a jest e2e posts a valid 600 KB body to the import route and asserts the handler receives the parsed object once (status not 500, `req.body.items.length` as sent), and a second test posts 1 MB + 1 byte and expects 413.
- **Path matching.** `app.use(path, fn)` is a prefix match on the same Express app Nest routes on, and is case-insensitive like Nest's routing, so matching is consistent with the route. `/recommendations/me/reading-list/import/anything` would also match the prefix but has no handler.
- **If the route is mounted differently.** What matters is the path **Express receives**. The `/api-proxy` rewrite strips its prefix (6.4), so it does not matter. A reverse proxy that forwards with an extra prefix and does not strip it (or a future `setGlobalPrefix`) would stop the scoped parser matching. The failure mode is safe: the global 10 MB parser applies, and the DTO caps still bound the request (≤500 items, string lengths). To make this impossible to miss, `main.ts` body-parser setup moves into an exported `configureBodyParsers(app)` used by both `main.ts` and the e2e test bootstrap, and the 413 test above runs against it. The import path is declared as a single exported constant (`reading-list.constants.ts`) used by both the controller decorator and `main.ts`.
- **Size check.** A matched item is about 200 bytes. The worst unmatched item (title 300, author 200, 8 identifiers × 20, keys) is under 1 KB. 500 items is therefore at most about 0.5 MB, so the 1 MB cap does not reject legitimate chunks.
- **Oversize response.** The 413 is raised by the parser before Nest's router, so it does **not** use the `{statusCode, code, message}` body; the frontend keys on the status code only. The same holds for a malformed-JSON 400 from the parser.

**Validation.** The global `ValidationPipe({ whitelist: true, transform: true })` [V `main.ts:50`] already strips unknown properties silently. A method-level `forbidNonWhitelisted` would never fire, because Nest runs the global pipe first and the local pipe then sees the stripped object, so it is **not** used. Nested items use `@ValidateNested({ each: true })` with `@Type(() => ImportItemDto)`. DTO validation 400s keep Nest's default body (`message: string[]`).

**Error codes (reading-list endpoints; the admin and publish codes are in 8.9.1):** 400 `not_a_book`, `confirmation_required`; 401 (no session); 404 `reading_list_disabled`, `item_not_found`; 409 `node_changed`; 413 (body too large, parser body); 429 (throttled; Nest's default body, and the frontend keys on the status). 400 from DTO validation has no `code`. `retention_limit`, `retention_off`, `node_missing`, `invalid`, `not_a_book` and `node_changed` also appear as **per-item** import reasons, never as a request-level 400 (except as listed above for the single-item routes).

**GET `/recommendations/me/reading-list`** (`?include_unmatched=true` optional). `Cache-Control: private, no-store`. Doubles as the data export.

```json
{ "items": [
    { "id": "…", "node": { "id": "<uid>", "slug": "dragons-of-ash", "name": "Dragons of Ash", "author": "J. Smith",
        "status": "active", "archived_in_wave": null },
      "rating": 5, "rating_source": "manual", "read_at": "2023-05-14", "source": "goodreads",
      "match_method": "identifier", "created_at": "2026-12-27T10:00:00.000Z", "updated_at": "…" } ],
  "unmatched": [ { "id": "…", "match_state": "unmatched", "title": "…", "author": "…", "rating": 4, "read_at": null, "source": "goodreads" } ],
  "counts": { "matched": 142, "archived": 3, "unmatched": 0 },
  "profile": { "keep_unmatched": false, "consented_at": null, "last_import_at": "2026-12-27T10:00:00.000Z", "last_import_source": "goodreads" },
  "recommendations_path": "/recommendations" }
```

Merged nodes resolve to the survivor (`node.id` is the survivor uid, and the display shows the survivor's name and author). Archived nodes return `status:'archived'`, `archived_in_wave`, and their retained `name`/`author_name`. `unmatched` is present only when `include_unmatched=true` and the profile has `keep_unmatched`.

**GET `…/summary`**: `{ "enabled": true, "total": 142, "archived": 3, "last_import_at": "…", "recommendations_path": "/recommendations" }` (404 `reading_list_disabled` hides the Account row).

**PUT `…/items/:nodeId`** (`:nodeId` is the node uid). Body (both optional): `{ "rating": 1-5 | null, "read_at": "YYYY-MM-DD" | null }`. Omitted keys are unchanged.
- The node id is first resolved through `merged_into_id` to the survivor; every rule below applies to the resolved node.
- A missing item for an **active book** is created with `status='read'`, `source='manual'`, `match_method='manual'`, `match_state='matched'`, `source_key='n:<uid>'`.
- A rating sets `rating_source='manual'`. `null` clears both.
- Response `200 { "item": {…as in GET…}, "resolved_node_id": "<uid>" }`.
- **Archived node (D26).** If the user **already has an item** for it, the update is applied normally and the response item carries `node.status:'archived'`. If the user has **no item**, the request is refused with **409 `node_changed`** `{ "statusCode": 409, "code":"node_changed", "message": "This book is no longer in the graph", "status":"archived", "archived_in_wave": 5, "has_item": false }`.
- A non-book node → 400 `not_a_book`. An unknown id → 404 `item_not_found`.
- Idempotent.

**DELETE `…/items/:id`** (`:id` is the item id, scoped to `user_id`). 204, or 404 `item_not_found`. It works for **any** of the user's items, including those whose node is archived or merged, so a user can always remove an archived book from `/account/reading-list`.

**POST `…/import`**

```json
{ "replace_edited_ratings": false,
  "items": [
    { "source_key": "n:6f3c…", "node_id": "6f3c…", "match_state": "matched", "match_method": "identifier",
      "rating": 5, "read_at": "2023-05-14", "source": "goodreads" },
    { "source_key": "gr:98765", "match_state": "unmatched", "match_method": null, "title": "Obscure Book",
      "author": "A. Writer", "identifiers": { "isbn": ["9780000000002"] }, "rating": 4, "read_at": null, "source": "goodreads" },
    { "node_id": "6f3c…", "match_state": "matched", "match_method": "fuzzy_confirmed", "replaces_source_key": "tk:9d…", "rating": 3, "source": "goodreads" } ] }
```

DTO caps: `items` `@ArrayMaxSize(500)`; `source_key` and `replaces_source_key` ≤80; `title` ≤300; `author` ≤200; `identifiers` ≤8 entries of ≤20 chars; `rating` 0–5 (`0` = unrated, stored as null); `node_id` `@IsUUID()`; `source`, `match_state`, `match_method` are closed enums.

**Server-side `source_key` trust rules (D27).** Applied per item before any write; a failing item is `rejected` with `reason: 'invalid'` and the rest of the chunk proceeds:
- **Matched items.** `node_id` is required. `title`, `author` and `identifiers` must be absent. The server resolves the node (following `merged_into_id`), then **derives** the stored key `n:<resolved uid>`. If the client sent a `source_key`, it must equal `n:<node_id as sent>`, otherwise `invalid` (this catches malformed clients; a merged id legitimately differs from the resolved one). The response echoes the **stored** key. Unknown node → `node_missing`; non-book → `not_a_book`; archived with no existing item → `node_changed` (an existing item is updated, D26).
- **Unmatched and dismissed items.** `node_id` must be absent. `source_key` is required and must match `^gr:[0-9]{1,20}$` or `^tk:[0-9a-f]{64}$`. For `tk:` the server recomputes `sha256(titleKey|authorKey)` from the supplied `title` and `author` with the backend normalizer (same golden vectors) and rejects a mismatch; `gr:` can only be format-checked. `title` is required. `keep_unmatched` must be true (`retention_off`) and the user's retained count must stay ≤5,000 (`retention_limit`). Control characters are stripped from `title` and `author`.
- **`replaces_source_key` (optional, matched items only).** It must match the same formats. If the user has that unmatched row, the server converts it in the same transaction: when no matched row exists, set `node_id`, `source_key='n:<uid>'`, `match_state='matched'`, and null `title`/`author`/`identifiers`; when a matched row exists, merge by the import rule and delete the unmatched row. If the row does not exist, the field is ignored.
- **Duplicates inside one request** (same stored key) are collapsed in order by the import merge rule and reported as `merged`/`unchanged`.
- **Threat model.** A client that invents `gr:` ids can only create extra rows in its own list, bounded by the 500-item chunk, the 10/hour throttle and the 5,000-row retention cap. It cannot affect any other user.

Response (always 200 when the envelope is valid; per-item status inside):

```json
{ "results": [ { "source_key": "n:6f3c…", "result": "created" },
               { "source_key": "gr:98765", "result": "rejected", "reason": "retention_off" } ],
  "totals": { "created": 120, "updated": 8, "unchanged": 3, "merged": 1, "rejected": 2 } }
```

Result values: `created | updated | unchanged | merged | rejected`. Reasons: `retention_off | retention_limit | node_missing | node_changed | not_a_book | invalid`. One stale item never fails the chunk. Merged node ids resolve to the survivor, and a `(user_id, node_id)` collision applies the merge rule. The profile's `last_import_at` and `last_import_source` are updated. The audit event `recommendations.reading_list_imported` records counts only. A re-import with identical data returns all `unchanged`.

**PUT `…/profile`** body `{ "keep_unmatched": true|false }` → `200 { "profile": {…}, "deleted_unmatched": 0 }`. Turning it off deletes unmatched and dismissed rows (`deleted_unmatched` is the count). Turning it on records `consented_at` (idempotent). The audit event is `recommendations.reading_list_profile_changed`.

**DELETE `…/reading-list?confirm=true`** → `200 { "deleted_items": 142 }`, and the profile is deleted too. Without `confirm=true` → 400 `confirmation_required`. The audit event is `recommendations.reading_list_purged`.

**`GET /recommendations/match-index`** (PR 1): body defined in 8.8. Guards as above. `ETag` header, `Cache-Control: private, no-cache`; `If-None-Match` match → 304 with an empty body. 404 `reading_list_disabled` when the page gate denies, the key is `off`, or it is `owner` and the caller is not the owner. If the `match_index` row is missing or stale it self-heals like the graph row.

### 9.5 Auth return-path fixes

**Patch S (ships first, standalone).** Files: `frontend/lib/safeReturnTo.ts` (+ test), `frontend/app/auth/login/LoginPageClient.tsx`.
- New `frontend/lib/safeReturnTo.ts`: returns the input only if it starts with a single `/`; does not start with `//` or `/\`; has no scheme (`:` before the first `/`); has no control characters (checked after **repeated** percent-decoding, up to 3 passes); and is ≤512 chars. Otherwise it returns `/`.
- `LoginPageClient.tsx:42-43` becomes `router.push(safeReturnTo(searchParams?.get('from')))`.
- Tests: `//evil.example`, `/\evil`, `javascript:alert(1)`, `%2F%2Fevil`, `%252F%252Fevil`, `/ok/path?x=1#for-you` (allowed), 513-char input, `\n`/`\t` injected.

**PR 1 return path (D8).** Files: `frontend/lib/returnPath.ts`, the three auth page clients, `auth.service.ts` (9.10).
- Storage helper `frontend/lib/returnPath.ts`: `setReturnPath(path)`, `consumeReturnPath()`, key `aecms_return_to`, value `{path, exp}`, TTL 14 days. The stored path is re-validated with `safeReturnTo` on read and cleared on use. It is **never** used by the backstage login (a separate page and flow).
- `RegisterPageClient.tsx`: reads `from` on mount and, **only when `safeReturnTo(from)` is not `/`**, stores it and switches the post-register behaviour: after a successful `register()`, show an inline "Check your email to verify your account" state and **do not** `router.push('/')`. **When no usable `from` is present, today's behaviour (`router.push('/')`) is unchanged**, which keeps PR 1 invisible while the reading list is `off` (no teaser exists to produce a `from`). The "already have an account" link carries `from`.
- `LoginPageClient.tsx`: the "Register" link carries `from`. After login the target is `safeReturnTo(from)` if `from` is present, else `consumeReturnPath()`, else `/`. **Every successful customer login clears the stored key**, so a stale key can never redirect a later login.
- `backend/src/auth/auth.service.ts`: `verifyEmail` returns additive `approval_pending: boolean` (true when `isApprovalRequired()`). The message strings are unchanged (D22).
- `VerifyEmailPageClient.tsx`: when `approval_pending`, say "Your account is awaiting approval. You'll need to sign in once it's approved" and link plain `/auth/login`. Otherwise the Sign In button links to `/auth/login?from=<stored path>` when a stored path exists, else `/auth/login`. The same stored-path link is used for "Back to Login".
- **Ungated changes in PR 1** (visible whatever `recommendations.reading_list` says, listed so none is a surprise): the verify page's approval-pending copy (only when the approval gate is on), the additive `approval_pending` field, the soft-delete purge (a no-op without rows), and the one `GET …/summary` call on `/account` (404 when off). Patch S is separate and earlier. Everything else on the Recommendations page and the auth pages is unchanged while the key is `off`.
- **Known limit:** a different browser or in-app mail browser loses the local key, and the user lands on `/`.

### 9.6 CSV import (browser-side)

**Parser** (`frontend/lib/readingList/csv.ts`): own ~60-line RFC 4180 parser with unit and fuzz tests. It handles CRLF and LF, quoted fields with embedded newlines and doubled quotes, and trailing blank lines.
- **Encoding.** Read the file as an `ArrayBuffer`. Decode with `new TextDecoder('utf-8', { fatal: true })`. If that throws, retry with `windows-1252`. Never use `file.text()`.
- **BOM.** Strip a leading U+FEFF from the decoded text **before** header detection. Trim every header cell.
- **Limits.** ≤5 MB, ≤10,000 rows, `.csv` or `text/csv` only. The headers must match an adapter. Everything else gets a clear error. The raw file never leaves the device.

**Adapter interface:**

```ts
interface ReadingListAdapter {
  id: 'goodreads' | 'storygraph'; label: string;
  detect(headers: string[]): boolean;
  parse(rows: Record<string, string>[]): ImportedBook[];
}
interface ImportedBook {
  external_id?: string; title: string; author: string; isbns: string[]; asin?: string;
  rating: 0 | 1 | 2 | 3 | 4 | 5; read_at?: string; shelf: string;
}
```

**Goodreads header is verified [V]; StoryGraph is not (D12).** The Goodreads row below was checked against a real export (`frontend/lib/readingList/__fixtures__/goodreads-export.csv`: UTF-8, no BOM, LF line endings, 3 data rows). The fixture wins over any earlier text. The StoryGraph list stays **[U]** and its adapter is deferred until a fixture exists.

*Goodreads library export* header row (**verified [V]**), 23 columns in this order:

`Book Id, Title, Author, Author l-f, Additional Authors, ISBN, ISBN13, My Rating, Publisher, Binding, Number of Pages, Year Published, Original Publication Year, Date Read, Date Added, Bookshelves, Bookshelves with positions, Exclusive Shelf, My Review, Spoiler, Private Notes, Read Count, Owned Copies`

Findings: the real export has **no** `Average Rating`, `Recommended For`, `Recommended By`, `Original Purchase Date`, `Original Purchase Location`, `Condition`, `Condition Description` or `BCID` columns (the earlier list from memory had them). All four required and all five optional columns match verbatim. Raw ISBN cells appear as `"=""0999571222"""` and `"="""""` (empty); one row has an empty ISBN and ISBN13, and one has a 979- ISBN-13 with no ISBN-10. `My Review`, `Spoiler` and `Private Notes` were blank in the sample, and the `Bookshelves` columns carry tag-like text, not review text. Series suffixes seen in titles: `(After Moses #1)` (no comma) and `(The Shadows of Time Book 1)`; the `(Series, #3)` shape is covered by synthetic vectors. The normalizer's series rule is now `\s*\([^()]*(?:#\s*\d+|\bBook\s+\d+)[^()]*\)\s*$` (i), which strips all three shapes.

- **`detect()` required subset: `Title`, `Author`, `My Rating`, `Exclusive Shelf`** (order-independent, trimmed, case-sensitive match; unknown extra columns are ignored). These four are the minimum needed to import the `read` shelf, and they tell a Goodreads file apart from a StoryGraph file (StoryGraph has `Authors` and `Read Status`, and neither `Author` nor `Exclusive Shelf`).
- **`detect()` must not depend on any optional column.** The columns the adapter reads but tolerates being absent are `Book Id`, `ISBN`, `ISBN13`, `Additional Authors` and `Date Read`. When one is missing it is treated as empty: no `Book Id` → unmatched rows use a `tk:` key instead of `gr:`; no ISBN columns → matching falls to title and author; no `Date Read` → `read_at` is null. Pre-flight may adjust the required subset only by replacing a column with another one the real export always contains, and **never by adding a column the adapter treats as optional**.
- Columns read by the adapter: required `Title`, `Author`, `My Rating`, `Exclusive Shelf`; optional `Book Id`, `ISBN`, `ISBN13`, `Additional Authors`, `Date Read`. `My Review`, `Private Notes`, `Spoiler`, `Recommended For` and `Recommended By` are discarded in the parser and never reach state.
- Tests: `detect()` is true on the real fixture; true on the same fixture with every optional column removed; false on a StoryGraph-shaped header; false on a header missing `Exclusive Shelf`.
- **ISBN quirk.** Goodreads writes ISBN cells as Excel text formulas. The raw file shows `"=""0756404746"""` for a value and `"="""""` for an empty cell. After the RFC 4180 parse the value is `="0756404746"` (or `=""`). The adapter then applies `value.replace(/^="?/, '').replace(/"$/, '')`, strips spaces and hyphens, validates the checksum and converts ISBN-10 to ISBN-13. An empty result means no ISBN. Fixtures cover the raw forms `="0756404746"`, `=""`, a bare `0756404746`, a hyphenated value, and a row with both ISBN and ISBN13 empty.
- Only `Exclusive Shelf = read` is imported. Other values (`to-read`, `currently-reading`, custom shelves) are skipped and counted as "skipped (other shelves)".
- `My Rating` `0` means unrated. `Date Read` `2023/05/14` → `2023-05-14`, and empty → null.
- Title: strip a trailing series suffix `(Series, #3)` for the match key and keep the raw title for display. Author: use `Author` (First Last), not `Author l-f`. `Additional Authors` is stored for a secondary author match only.

*StoryGraph export* header row (**unverified [U]; adapter deferred, no fixture supplied**):

`Title, Authors, Contributors, ISBN/UID, Format, Read Status, Date Added, Last Date Read, Dates Read, Read Count, Moods, Pace, Character- or Plot-Driven?, Strong Character Development?, Loveable Characters?, Diverse Characters?, Flawed Characters?, Star Rating, Review, Content Warnings, Content Warning Description, Tags, Owned?`

- The same rule applies: its `detect()` requires only `Title`, `Authors`, `Read Status` and `Star Rating` (fixture permitting), and no optional column such as `ISBN/UID` or `Last Date Read`.
- Import only `Read Status = read`. `Star Rating` may be fractional, and v1 rounds to the nearest integer with .5 rounding up (documented, since the fixture may show otherwise). `ISBN/UID` is validated as an ISBN, else treated as a non-ISBN id and ignored. `Last Date Read` is the date source.

### 9.7 Matching cascade

Per row, using the lazily loaded match-index:
1. **Exact identifier.** Any ISBN-13, ASIN or Goodreads id hits. Exactly one node → `matched`/`identifier`. More than one distinct node → ambiguous → confirm drawer.
2. **Normalized (title, author)** exact `(tk, ak)` hit, including `title_alias` keys. One node → `matched`/`title_author`.
3. **Fuzzy, review only.** Candidates share the author key and have title token-set similarity ≥0.8, or match the part before a colon or dash. A drawer ("Is this the same book?") offers Confirm / Not this / Skip per row. Confirmed → `matched`/`fuzzy_confirmed`. "Not this" → `dismissed` (stored on-device, or server-side only with `keep_unmatched`). Nothing applies without a click.
4. Else **unmatched**: "N books aren't in the graph yet", stored on-device only by default (9.3).

**Client-side rematch on later visits** is described in 9.3. Large imports are processed in `requestIdleCallback` chunks with a progress bar. The drawer groups: matched (collapsed, with a count), needs review, not in graph.

### 9.8 Scoring (client-side, pure, tested)

Location: `frontend/lib/readingList/scoring.ts`. Inputs: the public payload (nodes and edges already on the page), the user's items from `GET …/me/reading-list`, and constants. Join items to payload nodes by **`uid`** (fallback to slug). Items whose uid is absent from the cached payload are ignored until the payload catches up (the ISR window is up to 300 s plus the 60 s micro-cache). Cost is O(edges). Memoize on `(items, payload, filter)`.

**Constants (one `SCORING` object):**

```
EDGE_STRENGTH = { 'full-review': 1.0, 'explicit-recommendation': 1.0, 'blurb': 0.6, 'passing-mention': 0.4 }   // authorship excluded
RATING_WEIGHT = { 5: 1.00, 4: 0.75, 3: 0.15, 2: -0.25, 1: -0.50, unrated: 0.40 }                              // D4 default (negative low-star set)
RATING_WEIGHT_NEUTRAL = { …same…, 2: 0, 1: 0 }                                                               // alternative; tests run over both
rarity(b)   = indeg(b) ^ -0.5          // indeg = distinct non-authorship recommenders of b, min 1
conf(m)     = m / (m + 1)              // m = distinct working-set books with w > 0 that p recommended
damp(p)     = 1 / (1 + 0.25 · ln(max(1, out(p) / 10)))    // out = books p recommends
MIN_MATCH_SCORE = 0.30
CAPS = { matches: 12, nextReads: 20, myReads: 40 }         // Focus sets and default list length
MATCHES_EXPANDED = 30                                      // "Show more" in the For You list only; Focus markers stay at CAPS.matches
```

**Filters and fallback (D19).** Filter values: `liked` (default, rating ≥4, unrated excluded), `all` (every read item; 3★ and below and unrated at their weights), `unrated` (only unrated items, at 0.40). Persist in `localStorage['rec.readingFilter']`; the key being **absent means the user has not chosen explicitly**.
- **Auto-fallback** applies only while that key is absent. If `liked` yields fewer than 2 in-graph working books but unrated plus liked in-graph books total ≥2, the effective set becomes "liked + unrated" (`effective_filter: 'liked_plus_unrated'`) and a banner explains it with a "Change" button.
- If fewer than 2 of the user's books are in the graph at all, show "Mark a few more books you've read" and no results. An explicit choice never auto-changes. The empty state suggests the other filters.

**Taste Match score for person `p`** (reviewer or author node):

`TM(p) = conf(m) · damp(p) · Σ_{b ∈ R, p→b} w(b) · e(p,b) · rarity(b)`

- Only edges with `edge_type ≠ authorship` and `relation ≠ 'co-publishes'` count.
- Self-promotion is excluded: skip `p→b` when `p` also has an authorship edge to `b`.
- Keep `p` if `TM(p) ≥ MIN_MATCH_SCORE` (this also drops any negative score; if `m = 0`, `conf = 0` and `TM = 0`). Rank by `TM` descending, then name. Cap at 12 (30 when expanded).

**Next Read score for unread book `c`:** for each Taste Match `p` recommending `c` (non-authorship edge), `v_p = s_p · e(p,c)` with `s_p = TM(p) / (TM(p) + 1)`. Sort `v` descending, then `score(c) = Σ v_i · 0.5^(i−1)`. Candidates exclude every book in the user's list (any rating or state, including merged and archived). Cap at 20.

**My Reads (Focus set):** the user's in-graph read books, ordered by weight then `read_at` descending, capped at 40.

**Provenance (always human-readable).** "Recommended by **X** & **Y**, who also recommended your favorites **A** & **B**." X and Y are the top two vouchers by `v_p`. A and B are the highest-weighted of the user's books **that both vouchers recommended** (the books they share). The link goes to the strongest edge's source page via the existing `sourceLinkModel`. With one voucher or one shared book the sentence drops the second name.

**Worked example 1 (default filter `liked`).** Graph: R1 recommends b1 (full-review), b2 (blurb), b3 (explicit), b4 (passing-mention), b7 (blurb). R2 recommends b1 (explicit), b5 (full-review), b7 (explicit). A3 recommends b2 (explicit) and b6. Distinct recommenders: indeg b1=2, b2=2 (R1, A3), b3=1, b4=1, b5=1, b6=1, b7=2. out(R1)=5, out(R2)=3, out(A3)=2, so damp = 1 for all (ln of a value ≤1 is 0). The user read b1 (5★) and b2 (4★). rarity(indeg 2) = 0.7071.
- R1: b1 = 1.0·1.0·0.7071 = 0.7071; b2 = 0.75·0.6·0.7071 = 0.3182; Σ = 1.0253; m=2 so conf = 0.6667. **TM(R1) = 0.683.**
- R2: b1 = 0.7071; m=1 so conf = 0.5. **TM(R2) = 0.354.**
- A3: b2 = 0.75·1.0·0.7071 = 0.5303; conf 0.5. **TM(A3) = 0.265 < 0.30, filtered out** (MIN_MATCH_SCORE at work).
- s: R1 = 0.683/1.683 = 0.406; R2 = 0.354/1.354 = 0.261.
- Next reads: b3 = 0.406·1.0 = **0.406**. b7 has contributions R1 0.406·0.6 = 0.244 and R2 0.261·1.0 = 0.261, sorted 0.261 then 0.244, so 0.261 + 0.5·0.244 = **0.383**. b5 = **0.261**. b4 = 0.406·0.4 = **0.162**. b6 is excluded (A3 is not a match).
- Ranking: b3 (0.406), b7 (0.383), b5 (0.261), b4 (0.162). b7's provenance: "Recommended by R2 & R1, who also recommended your favorite b1." (b1 is the only user book both vouchers recommended, so the second name is dropped.)

**Worked example 2 (`all` filter, shows D4).** Same graph. The user read b1 (5★), b2 (4★) and b3 (1★). Recomputed and confirmed.
- **Default weights (b3 = −0.50):** R1's Σ = 0.7071 + 0.3182 + (−0.50·1.0·rarity(b3)=1.0) = 0.5253. m counts only books with w>0, so m=2 and conf = 0.6667. **TM(R1) = 0.350**, kept (≥0.30) but down from 0.683. R2 stays **0.354** and A3 stays filtered. s: R1 = 0.350/1.350 = 0.259; R2 = 0.261.
  - Next reads: b3 is in the user's list, so it is never recommended. b7: R1 0.259·0.6 = 0.156, R2 0.261, so 0.261 + 0.5·0.156 = **0.339**. b5 = **0.261**. b4 = 0.259·0.4 = **0.104**. Ranking: b7 (0.339), b5 (0.261), b4 (0.104).
- **Neutral weights (b3 = 0):** Σ = 1.0253 and **TM(R1) = 0.683**. b3 has w = 0 so it does not count toward m. Next reads are example 1 without b3: b7 0.383, b5 0.261, b4 0.162. This is the whole D4 difference, and it applies only in `all` mode.

**Worked example 3 (pins the 3★ weight).** Same graph, `all` filter, the user read b1 (5★) and b2 (3★). b2 term for R1 = 0.15·0.6·0.7071 = 0.0636. Σ = 0.7071 + 0.0636 = 0.7707, conf = 0.6667, so **TM(R1) = 0.514** under both weight sets (3★ is the same in each). R2 = 0.354. A3: b2 = 0.15·1.0·0.7071 = 0.1061, conf 0.5, **TM = 0.053**, filtered. (With the v1 value 0.10 this would have been 0.500.)

### 9.9 UI/UX specs

#### 9.9.0 Visibility and layout contract (D14)

The HTML is identical for everyone (ISR with an anonymous fetch). Auth is known only after hydration (`AuthContext.isLoading`). The server component passes `features.reading_list` from the cached envelope to the client. **Controls occupy reserved, fixed-size slots from the first server-rendered paint whenever the value is not `off`**, so nothing moves when auth or the overlay call resolves.

| Public flag | Server-rendered HTML | Signed out (after hydration) | Signed in (after hydration) | Network (Recommendations page) |
|---|---|---|---|---|
| missing / `off` | **Exactly today's markup**: no slots, no For You tab, no Focus toggle, no extra attributes | nothing | nothing | none for the reading list |
| `owner` | Slots reserved and empty (`aria-hidden`, `inert`, `visibility:hidden`, fixed size); For You tab and Focus toggle reserved the same way | slots stay empty, no teaser | overlay call `GET …/me/reading-list`: **200** (the owner) → control rendered inside its slot; **404** (anyone else) → slot stays empty and the 404 is remembered for up to 10 minutes in `sessionStorage['rl.off:<user id>']` (rules below) | one call per page view for a signed-in user, except that a remembered, unexpired 404 suppresses the call |
| `on` | Slots reserved and empty | teaser control inside the slot | overlay call: **200** → control; **404** (for example a stale page right after the key flipped to `off`) → slot goes empty. A 404 is **not** remembered. | one call per page view for a signed-in user |

- While `AuthContext.isLoading` is true the slot content stays hidden (`visibility:hidden`), so a signed-in user never sees the signed-out teaser flash. Reveal happens inside the already-reserved box.
- A slot is a fixed `44×44 px` box in the card's existing action row. The 1–5★ rating control opens as a popover anchored to the button, so marking a book read never changes card height.
- The For You tab and Focus toggle are the **last** items of their strips, rendered hidden-but-sized in `owner` mode until eligible.

**Remembered-404 memory (`sessionStorage['rl.off:<user id>']`).** It exists only to save repeat calls from non-owners during `owner` QA, and it must never keep controls hidden after the key changes.
- **Value:** `{ "flag": "owner", "at": <epoch ms> }`. It is written only when the page was rendered with `features.reading_list === 'owner'` and the overlay call returned 404.
- **Honoured only when all three hold:** the current page was rendered with `features.reading_list === 'owner'`, the stored `flag` is `'owner'`, and `Date.now() - at < 10 minutes`. The 10-minute expiry is longer than the maximum flag propagation delay (about 6 minutes, R14), so a stale memory cannot outlive a flip that has already reached the page.
- **Otherwise it is ignored and deleted, and the overlay call is made.** In particular, if the page is rendered with `on` (the owner switched the key to `on` in the same tab session), the memory is ignored, removed, and the call proceeds, so the controls appear normally. A reload or client navigation that carries a new `features` value applies the same rule. In `off` mode no reading-list code runs, so nothing reads the key; it simply expires, or is dropped when the tab closes.
- The memory is per tab (`sessionStorage`) and per user id. It is also removed on `logout()`.

**Owner-mode gap (justified, bounded).** In `owner` mode every visitor sees a blank 44×44 gap per card and at the end of the tab strip. It is kept deliberately:
- The page is identical HTML for everyone, so eligibility is unknown at first paint. Reserving space only for the owner is impossible, and collapsing the slot to zero width for ineligible visitors **after** hydration would itself move content for the public (a post-load layout shift for them), which is worse than a static gap. Collapsing it up front would shift the layout for the eligible owner instead.
- **Scope and lifetime.** The gap exists only while the key is `owner`. When the owner switches the key to `on` (slots then hold the teaser) or `off` (markup returns to exactly today's), the gap disappears after the ISR window and micro-cache have passed (up to about 6 minutes, R14). The owner-QA window should therefore be kept short.
- **Guarantee kept.** Users who can use the feature see no layout shift in any mode, and nobody sees a shift caused by auth or overlay resolution.
- **Alternative (Boss's call).** Boss can avoid any public gap by QA-ing on a staging instance with the key set to `on`, then enabling `on` in production directly.

- The `/account` row and `/account/reading-list` ignore the public flag and rely on `GET …/summary` (404 hides the row; the subpage then shows "This page isn't available").
- **The public flag is only a rendering hint.** Every endpoint enforces the key server-side regardless of what the page was rendered with.

**A. Recommendations page**
- **Book cards** (and the pinned panel): "I've read this" button (check icon, `aria-pressed`) plus a 1–5★ control (popover, see above). It lives in the reserved slot. Touch targets ≥44 px.
- **For You tab** in the Catalogue tablist (`Catalogue.tsx`): sections Taste Matches (≤12, "Show more" up to 30), Next Reads (≤20), My Reads. Each row has provenance text and the existing Pin button. The filter control (Liked 4–5★ / All read / Unrated) and the import button sit in the tab header. The "needs review" fuzzy queue appears here. While `isLoading` its panel shows a skeleton with reserved `min-height`.
- **Import drawer:** a full-screen sheet below 640 px, a side drawer above. Steps: choose file → parse summary → match summary (matched / needs review / not in graph) → fuzzy review → "Replace my edited ratings" checkbox (default off, with the count) → Import with progress → done. The privacy statement is visible throughout.
- **Signed-out teaser** (`on` mode only): popover and For You panel copy: "Track what you've read and get personalized picks. Sign in or create a free account." The links are `/auth/login?from=<encoded current path + #for-you>` and the matching register link.
- **Empty states** (UX table 11.6).

**B. `/account` summary row.** Add `'reading-list'` to the `activeSection` union (`AccountPageClient.tsx:36`). The row is hidden when `GET …/summary` returns 404. Expanded content shows the count, last import and a "Manage" link to `/account/reading-list`. It shows a skeleton while loading.

**C. `/account/reading-list`** (new `app/(site)/account/reading-list/page.tsx` + client component; `export const dynamic = 'force-dynamic'`; `metadata = { title: 'My Reading List', robots: { index: false, follow: false } }` per D16; `/account/page.tsx` gets the same `robots`).
- Replicates the parent's signed-out handling (Sign In link `/auth/login?from=/account/reading-list`) and `isLoading` skeleton.
- Sections: header with count and "Open in Recommendations" (`recommendations_path`); search box; rating editor and remove per row (list virtualised above 200 rows); "No longer in the graph" group with "Removed in Wave N" (archived items stay in the list and out of scoring; **remove and re-rate remain available**, D26); Import / Re-import; the "keep unmatched books" toggle with both-state privacy statement; "Export my list" (client-side CSV from the GET payload, using the existing `csvField` formula-injection guard from `recommendations.service.ts`); "Delete my reading list" (confirm dialog, then the purge call, then clear IndexedDB).
- The page notes that unmatched books are visible on this device only unless retention is on.

**D. Backstage curation (adds to PR 0's tabs).** Reader counts in the Nodes tab and in each plan item (aggregate only, via the PR 1 hook `countReaders`). An archived-with-readers list. **No endpoint or screen lists any individual user's items.**

### 9.10 File-by-file change list (PR 1)

Patch S ships separately and first; its files are listed in 9.5 (`frontend/lib/safeReturnTo.ts` + test, `LoginPageClient.tsx`). The list below is PR 1 only.

```
backend/prisma/schema.prisma                                       — UserReadingItem, UserReadingProfile; User relations; RecommendationNode.reading_items
backend/prisma/migrations/20261228120000_user_reading_items/migration.sql
backend/src/common/user-throttler.guard.ts                         — moved from digital-products (re-export left at old path)
backend/src/recommendations/reading-list/reading-list.controller.ts— routes in 9.4 (+ match-index)
backend/src/recommendations/reading-list/reading-list.constants.ts — exported import-route path constant (controller + main.ts)
backend/src/recommendations/reading-list/reading-list.service.ts   — upsert/merge rules, source_key derivation, retention, purge, rematchUnmatched
backend/src/recommendations/reading-list/reading-list.gate.guard.ts— kill switch + page gate
backend/src/recommendations/reading-list/dto.ts                    — import/profile/item DTOs
backend/src/recommendations/reading-list/reading-list.hooks.ts     — RECOMMENDATION_NODE_HOOKS implementation (countReaders, repointOnMerge per 9.1)
backend/src/recommendations/recommendations.controller.ts          — features.reading_list on the graph envelope
backend/src/recommendations/recommendations.module.ts              — ThrottlerModule.forRoot module-local; providers
backend/src/recommendations/dto.ts                                 — flags DTO accepts reading_list
backend/src/recommendations/graph-admin.service.ts                 — flags accept reading_list
backend/src/auth/auth.service.ts                                   — deleteAccount purge transaction; verifyEmail approval_pending
backend/src/main.ts                                                — configureBodyParsers(app): route-scoped 1 MB json parser for the import route, before the global parser
frontend/lib/returnPath.ts                                         — return-path storage helper (safeReturnTo itself is Patch S)
frontend/lib/readingList/{normalize,csv,adapters/goodreads,adapters/storygraph,matcher,scoring,localStore,offMemory,api}.ts (+ tests, __fixtures__)
frontend/components/recommendations/{ReadControl,ReservedSlot,ForYouPanel,ImportDrawer,TeaserPopover}.tsx
frontend/components/recommendations/{RecommendationsExplorer,Catalogue}.tsx — wire controls, For You tab, filter state
frontend/contexts/AuthContext.tsx                                  — clear IndexedDB on logout(); purge other users' records on login (D23)
frontend/lib/api.ts                                                — clear IndexedDB in the refresh-failure handler and any other refresh_token-clearing path found in pre-flight 9.0 step 5
frontend/app/(site)/account/AccountPageClient.tsx                  — 'reading-list' summary row; clear IndexedDB after account deletion
frontend/app/(site)/account/page.tsx                               — robots noindex
frontend/app/(site)/account/reading-list/{page,ReadingListClient}.tsx
frontend/app/auth/{login/LoginPageClient,register/RegisterPageClient,verify-email/VerifyEmailPageClient}.tsx
frontend/lib/recommendations.ts                                    — types for features, match-index
frontend/app/admin/recommendations/RecommendationsAdminClient.tsx — reader counts, reading_list flag control
backend/src/pages/pages.service.spec.ts                            — pin 'account' reserved
.github/workflows (or package.json test script)                    — CI diff of the two golden-vector copies
```

---

## 10. PR 2: Graph Focus mode and picking

### 10.1 Modes

- **Ambient** (Focus off). The galaxy renders as today. The user's personalized nodes (the capped match, next and read sets) get a subtle shape marker at reduced opacity with **no dimming**. Picking is the existing `pickNode`. Signed-out users get no markers.
- **Focus** (on). The emphasized set (below) is fully lit and everything else dims to the existing alpha `depthFade*0.22` (`GalaxyCanvas.tsx` ~305). Edges are drawn only between emphasized nodes.

**Toggle.** In the sticky drawer header next to "Tall view" and "Hide 3D Web", a `button` with `aria-pressed`, in the reserved slot of 9.9.0. It is **enabled only when signed in and the My Reads set (active, in-graph, matched items) is non-empty**. Otherwise a click opens the teaser (signed out) or an "Import to start" prompt (signed in, empty set; the copy says so when the list holds only archived or unmatched books). The state persists in `localStorage['rec.focus']` (`'1'`/absent), and a stored `1` is not applied while the toggle is ineligible. With the public flag `off` the toggle does not exist.

**Pill strip.** `role="radiogroup"` with **All | Taste Matches | Next Reads | My Reads**, each showing its primary-role count. It is visible only when Focus is on. Selection persists in `localStorage['rec.focusPill']`. On <640 px the labels shorten (Matches / Next / Mine) and the strip scrolls horizontally inside the drawer. Zero-count pills are disabled. Caps are 12 / 20 / 40 (an `All` union has at most 72 distinct nodes, and the roles are disjoint because Next Reads exclude read books, and only people are matches). A user with ≥1 in-graph read book but **0 Taste Matches** can still enable Focus: Matches and Next Reads are disabled at 0, and My Reads and All work.

**Emphasized set per pill (D20):**

| Pill | Emphasized (and pickable via `focus`) | Edges drawn |
|---|---|---|
| All | matches ∪ next ∪ read | vouching edges (match → next, match → read) between emphasized nodes |
| Taste Matches | matches ∪ the read books they vouch for | match → read |
| Next Reads | next ∪ their top-2 vouchers (matches) | match → next |
| My Reads | read | none |

**Drawer height budget (mobile).** The strip adds about 40 px (44 px tap height). When the drawer is collapsed ("Hide 3D Web") the strip hides too. Verify the combined sticky height at 375×667 (`--rec-scroll-offset` is already measured by a `ResizeObserver`).

### 10.2 Markers (shape-distinct, not color-only)

Node colors by type are unchanged (`NODE_COLORS`: reviewer amber, author purple, book blue). The role is a shape drawn around the dot: **My Read** is a circle ring with a small ✓, **Taste Match** is a diamond ring, **Next Read** is a square ring. The pinned node keeps its existing yellow glow and white outline. Ring radius is `max(nodeRadius + 6, 9)` px. The in-canvas legend (`showLegend`) gets three new entries. At most about 72 markers draw per frame. With `prefers-reduced-motion` markers are static (no pulse).

### 10.3 State machine

State variables: `focusEnabled`, `focusPill`, `lockedId` (the pin). Focus and the pin are separate.

| State | Event | Next state |
|---|---|---|
| Ambient | Toggle on (eligible) | Focus(pill), pin kept as is |
| Ambient | Toggle (ineligible) | Ambient + teaser or import prompt |
| Focus, no pin | Tap a highlighted node | Focus, pinned(n): neighbourhood lit, provenance in the readout |
| Focus, no pin | Tap empty space | Focus, no pin (no-op) |
| Focus, pinned(n) | Tap n again | Focus, no pin (existing toggle in `onCanvasClick`) |
| Focus, pinned(n) | Tap another node (any, including a dimmed one that passes the tight rule) | Focus, pinned(m) |
| Focus, pinned(n) | Tap empty space | **Focus, no pin** (clears the pin, stays in Focus) |
| Focus (any) | Toggle off | Ambient; the pin is kept (existing pinned behaviour) |
| Focus (any) | Pill change | The pin clears if the pinned node is not in the new emphasized set |
| Focus (any) | Reading list becomes empty / sign-out | Ambient |
| Any | `Unpin` button | Pin cleared; Focus unchanged |
| Focus, pinned(n), no overlay | **Esc** | **Focus, no pin** |
| Focus, no pin, no overlay | **Esc** | **Ambient** (same as toggle off; `rec.focus` is removed) |
| Ambient | Esc | Unchanged from today (only an open overlay reacts) |

**Esc ordering (D21, restored to the agreed design).** The existing `RecommendationsExplorer.tsx:81-83` registers a window `keydown` listener that only closes the suggest form [V]. Adding a second listener would make one keypress close the form *and* clear the pin, so the two are **merged into one handler**, evaluated top to bottom, stopping at the first rule that applies:
0. Ignore the event if `defaultPrevented`, `isComposing`, or the target is an `input`, `textarea`, `select` or `contenteditable` element (those own Esc; for example `Catalogue.tsx:225` clears the search box).
1. If an overlay is open (suggest form, import drawer, teaser popover, confirm dialog, "Is this the same book?" drawer), close the topmost one only.
2. Else if Focus is on and `lockedId` is set, clear the pin.
3. Else if Focus is on, exit Focus to Ambient (identical to the toggle: `focusEnabled=false`, `rec.focus` removed) and announce "Focus off" in the aria-live region.
4. Else do nothing.

Rules 2 and 3 apply only while Focus is on, so the handler changes nothing when the feature is `off` or Focus is off. The v1 worry that a stray Esc loses the persisted mode is mitigated by rule 0, by the announcement, and by the fact that the exit needs an Esc with no overlay and no pin; re-enabling is one click.

`RecommendationsExplorer.onCanvasClick` already sets `lockedId=null` on an empty tap and touches nothing else, so "back to Focus, not out of it" holds provided Focus state lives separately. The new work there is the focus state and the `roles` map.

### 10.4 `pickNode` extension

Add an optional `focus?: ArrayLike<number>` to `PickInput` (non-zero = emphasized, index-aligned like `nb`). Radii are the existing `PICK_NEIGHBOUR_RADIUS = { touch: 28, pen: 22, mouse: 18 }` [V `recommendationsGalaxy.ts:190`].

Order of resolution in `pickNode`:
1. If a node is selected and the tight hit lands on it, it wins (unchanged).
2. If a node is selected, the nearest highlighted neighbour (`nb`) within the widened radius (unchanged). **Neighbours take precedence over focus nodes.**
3. **New.** If `focus` is provided: the nearest `focus` node within the widened radius for the pointer kind, ranked by `distance / radius` (ties → larger `sz`). It applies whether or not a node is selected, and runs only if step 2 found nothing.
4. The tight rule across all nodes, including dimmed ones, so a clean hit on a dimmed star still works (unchanged).

Compatibility: with `focus` omitted, behaviour is byte-identical to today, so every case in `recommendationsGalaxy.test.ts` keeps passing. New cases: a focus node beats a nearer dimmed star; a dimmed star is still pickable on a tight hit; each pointer kind's radius is respected (touch 28, pen 22, mouse 18, exclusive upper bound); neighbour vs focus precedence; ties by `sz`; empty `focus` equals omitted.

`GalaxyCanvas` builds a `Uint8Array` `emph` from the `focusRoles` prop (index-aligned to nodes by slug) and passes it to `hitTest` (`GalaxyCanvas.tsx:410-412`). New props: `focusEnabled: boolean`, `focusRoles?: Map<string, 'read' | 'match' | 'next'>`.

### 10.5 Ergonomics and accessibility

- **Touch.** No hover. A first tap on a highlighted node pins it (28 px radius). Pills and toggles are ≥44 px tall.
- **Desktop.** The hover ring stays (not on touch). The 18 px mouse radius is a modest widening.
- **375 px.** The legend, strip and drawer fit within `--rec-scroll-offset`. The strip scrolls horizontally. Cards stack.
- **Keyboard.** The canvas is not itself operable, so parity comes from the For You tab, which lists exactly the matches and next reads with the existing Pin buttons (`Catalogue.tsx` `pinButton`). The Focus toggle is a button (`aria-pressed`). The pills are a radiogroup with roving tabindex and arrow-key navigation. Esc follows 10.3.
- **Screen readers.** The existing `aria-live` region announces the pin. It also announces "Focus on: 12 taste matches, 20 next reads" on toggle and on pill change, and "Focus off" on exit.
- **Not color alone.** Roles are conveyed by shape, text legend and list membership.

### 10.6 Data needs and file list (PR 2)

PR 2 needs only `nodes[].uid` (with slug fallback) and the PR 1 scoring output: `roles: Map<slug, 'read'|'match'|'next'>`, per-pill counts and provenance. It adds no server work and no migration.

```
frontend/lib/recommendationsGalaxy.ts (+ recommendationsGalaxy.test.ts) — focus param, step 3
frontend/components/recommendations/GalaxyCanvas.tsx                 — emph array, marker drawing, legend entries, focus props
frontend/components/recommendations/RecommendationsExplorer.tsx      — focusEnabled/focusPill state, roles from scoring, merged Esc handler, aria-live
frontend/components/recommendations/FocusToggle.tsx, FocusPills.tsx  — new
frontend/components/recommendations/Catalogue.tsx                    — sync pills with For You list (optional)
frontend/lib/readingList/focusSets.ts (+ test)                       — emphasized set per pill, caps
```

---

## 11. Cross-cutting concerns

### 11.1 Security
- **Open redirect** closed by `safeReturnTo` (Patch S) and applied at login, register and verify.
- **AuthZ / IDOR.** Every reading-list query is scoped to `req.user.id`, no endpoint takes a `user_id`, and node ids in bodies are validated against existing active book nodes (or resolved through merges). Tests: user A cannot read, modify or delete user B's items by guessing ids (404).
- **Input safety.** DTO caps and global `whitelist`, titles clamped to 300 and stripped of control characters, server-side `source_key` validation (D27), all text rendered through React escaping, and no HTML is ever rendered. CSV export uses the `csvField` guard.
- **Dataset-only fields never public** (`toPublicPayload()` in both modes, with a leak test).
- **Bot `uid` re-pointing** is blocked by `uid_mismatch`.
- **Admin surface.** Flags and graph operations require `recommendations.publish`. Merges require acknowledgement, take the publish lock, and are audited. Rehearsal writes nothing but a report on a draft row.
- **No staff view of user data.** Aggregates only.
- **Transport.** Tokens are Bearer-only (no auth cookies) [V `public-cache.interceptor.ts:25`, `AuthContext`], so CSRF does not apply to these endpoints.

### 11.2 Privacy
See 9.3. Summary: minimal server data, on-device unmatched rows, opt-in retention with a 5,000 row and 18-month limit, purge on opt-out, on account deletion and on demand, and audit events carry counts only, never titles.

**Residual risk on shared devices (stated, not eliminated).** The on-device store is cleared on sign-out and other token-clearing paths, replaced when a different user logs in, and expired after 90 idle days (D23). If a user simply closes the tab or browser **without signing out**, their refresh token remains in `localStorage` anyway, so the next person at that browser is already signed in as them and IndexedDB adds no new exposure. If the session later expires without a sign-out, the unmatched titles, authors and ratings stay in IndexedDB until that browser is used for a login (which purges them) or the 90-day expiry runs. Someone with access to the browser profile (devtools) could read them in that window. This is accepted for v1; the privacy copy tells users to sign out on shared devices.

### 11.3 Performance and caching
- `/recommendations` stays an ISR page (`revalidate: 300`) fetched anonymously. The `gate()` and `@PublicCache(60)` behaviour is unchanged, and `features.reading_list` (PR 1) is a short constant string.
- Only `uid` (36 B per node, about 36–70 KB uncompressed at 1–2k nodes) is added to the payload. Identifiers are excluded from it.
- The read path is one single-row read (important for scale-to-zero Neon). Publish writes only changed rows in chunked `createMany` calls, after a warm-up query (8.6).
- Personalized data loads after hydration with a Bearer token and is `private, no-store`. A logged-in request bypasses the public micro-cache [V], which is acceptable because the only calls are the reading-list GET and the match-index conditional check.
- **No layout shift:** reserved fixed-size control slots from the first paint (9.9.0), popovers instead of in-flow expansion, skeletons with `min-height`, and no content swap after auth resolves.
- Scoring runs in a few milliseconds for ≤2,000 nodes and ≤5,000 edges. The import is client-side, in 500-row chunks, with `requestIdleCallback`.

### 11.4 Accessibility
- All new controls are real buttons, radios or tabs, with visible focus, `aria-pressed`, ≥44 px touch targets, and roles carried by shape and text, not color. Reduced-motion is respected. The `aria-live` announcements are in 10.5. The import drawer is a focus-trapped dialog that restores focus and closes on Esc. Ratings are operable by keyboard (a radiogroup of five).

### 11.5 Observability
- **Audit events** (`AuditLogService`, same call style as `recommendations.dataset_published`): `recommendations.graph_backfilled`, `recommendations.graph_applied` (also inside the publish event), `recommendations.graph_rehearsed`, `recommendations.node_merged`, `recommendations.flags_changed`, `recommendations.reading_list_imported`, `recommendations.reading_list_profile_changed`, `recommendations.reading_list_purged`. Metadata is counts and ids only, never titles or CSV content.
- **Logs.** The structured `Logger` records apply duration, rows created/updated/retired, `blocking_suppressed`, and a warn on any shadow-apply error or `publish_timeout`. Import logs counts only.
- **Health.** `GET admin/graph/verify` is the operational health check. A banner in the Datasets tab surfaces `table_apply: 'failed'` and defaulted decisions.

### 11.6 UX edge cases

| Case | Behaviour |
|---|---|
| User with 0 items in the graph (nothing read, or every item archived or unmatched) | For You shows "Mark a few more books you've read" and the import button. The Focus toggle is ineligible and opens the import prompt. |
| ≥2 in-graph books but 0 Taste Matches (all under `MIN_MATCH_SCORE`, or no recommender) | For You explains why ("Rate more books 4★ or higher, or switch to All read") and offers the import button. Matches and Next Reads pills show 0 and are disabled; My Reads and All still work and Focus can be enabled. |
| 1 match | Shown with provenance and "More read books sharpen this." Next Reads may still work. |
| 50+ matches | Capped at 12 with "Show more" up to 30. Focus markers stay at 12. |
| A node is merged after the user saved it | The merge hook has already repointed the user's row to the survivor (9.1). `/account/reading-list` and the GET show the **survivor's** name and author, `node.id` is the survivor uid, and any request that still carries the loser id is resolved to the survivor. Collisions keep one row per the 9.1 rule. |
| A node is archived after the user saved it | The item stays with name and "Removed in Wave N", is excluded from scoring and Focus, and can be removed or re-rated (D26). |
| Import twice / edit then re-import | Idempotent. Manual ratings survive unless "Replace my edited ratings" is ticked. Blanks never clear. |
| Unmatched on a second device | Not visible there unless retention is on. The Account page says so. |
| Node archived or merged between match and request | Per-item `node_changed` or a merge resolution, with a refetch hint. |
| Kindle-only (ASIN) | The ASIN kind matches, with title/author as the fallback. |
| Same title, different authors | The author is part of the key, and fuzzy requires a shared author key. |
| Goodreads quirks | BOM, Windows-1252, `="…"` ISBNs, `=""`, quoted newlines, `Last, First`, series suffix, `0` rating, multiple authors, missing ISBN, a different edition. All covered by fixtures. |
| Register in one browser, verify in another | Return path lost, and the user lands on `/` (documented limit). |
| Slow auth | Skeletons and hidden reserved slots, not flashes. |
| Tab closed without signing out on a shared device | Residual risk stated in 11.2. |
| Cold Neon during a publish or rehearsal | Warm-up query first. If the transaction still times out, 503 `publish_timeout`, nothing written, safe to retry (8.6). |
| `owner` mode, viewer is not the owner | Slots reserved and empty, no teaser, a 404 from the overlay call is remembered for at most 10 minutes and only while the page is still rendered with `owner`; an `on` render ignores and clears it (9.9.0). |

---

## 12. Phased rollout, deploy order, acceptance, tests

### 12.1 Order

1. **Patch S** (`safeReturnTo` plus login validation). A standalone hotfix PR → `main` → `deploy`, because it fixes an existing open redirect.
2. **PR 0 → `main` → `deploy`** (Deploy A, flag `dataset`). Then the runbook in 8.10: smoke test, backfill dry run, decisions, backfill apply, verify, rehearse (a real wave if one exists, otherwise `POST …/rehearse` on a draft; neither changes live content), cutover gate, flip to `tables`, re-verify.
3. **PR 1** → `main` → `deploy` with `recommendations.reading_list` unset (= `off`). Then set `owner` for QA, then `on`. It includes the `mergeNodes` hook registration, the `match-index` endpoint, the auth return-path fixes and the purge.
4. **PR 2** (frontend only). It shows only when the public flag is not `off` and the viewer has ≥1 in-graph read book, so it is gated by the same key.
5. **Docs** (with each PR). **Decided by Boss on 2026-12-27: the whole spec is one new Phase.**
   - Filed as **Phase 32** (the next free number after Phase 31, the mobile-app concept). Design record: this document, `docs/prd/17-recommendations-graph-and-reading-list.md` (17 is the next free PRD number after `16-design-library.md`). Plan: `docs/phases/PHASE_32_PLAN.md`.
   - **No FR-023 record is created.** CLAUDE.md's rule sends work that adds Prisma models or a NestJS module to a Phase, and PR 0 alone adds 7 models and about 20 files. FR-022 gets a cross-reference to Phase 32 instead.
   - `CLAUDE.md` gets a Phase 32 status line (no deployment-specific names, per its own rule) and the new PRD and plan in the Phase Documentation list; capability counts change only if D1 is overridden. A completion report and testing guide are filled in per PR on delivery (PR 0's are at the end of this document); the Phase completion report `docs/phases/PHASE_32_COMPLETION_REPORT.md` is written when all three PRs are done. Run `npm run test && npm run build` before each merge.

### 12.2 Acceptance criteria

Each item is checkable by an automated test unless tagged **(manual)**.

**Patch S**
- [ ] `/auth/login?from=//evil.example`, `/\evil`, `javascript:…`, `%2F%2Fevil`, `%252F%252Fevil` and a 513-char path all land on `/` after login.
- [ ] `/auth/login?from=/recommendations#for-you` lands on that path.

**PR 0**
- [ ] The migration SQL applies cleanly on an empty and a pre-populated database, and running the file a second time is a no-op. `prisma migrate deploy` over the direct URL succeeds. The migration lint test (8.7) finds no `DROP`, `RENAME`, `ALTER COLUMN`, `SET NOT NULL`, `UPDATE`, `DELETE` or `TRUNCATE`.
- [ ] With the flag at `dataset`, `GET /recommendations/graph` serializes **byte-identically to base commit `1a9b29e`** for the same stored dataset row (golden test captured from the base). For a stored payload that contains `identifiers`, `aliases`, `previous_ids`, `merges` or `uid`, the response equals the same payload with those five fields removed, and none of them appears anywhere in the response or the page HTML. The response has no `features` key in PR 0.
- [ ] `GET /recommendations/match-index` returns 404 in PR 0 (route absent), and the `match_index` row exists after backfill.
- [ ] A thrown shadow apply does not fail `publish()`. The response says `table_apply: 'failed'`, and `reapply` can retry.
- [ ] A defaulted `slug_collision` generates `<slug>-w<wave>`; if that is taken by an unrelated node the next suffix is used; a `reapply` of the same dataset reuses the node it created (no second node); exhaustion after 20 candidates reports `slug_default_exhausted` without failing the publish.
- [ ] The backfill dry run reports ids over 120 chars and deduped edges. Backfill apply is strict (unresolved blocking items → 409 `plan_blocked`, nothing written) and idempotent (a second apply reports zero changes).
- [ ] `verify` returns `ok: true` after backfill, covering counts, checksum equality, reachability equality, slug namespace, active `public_id` uniqueness, empty `deduped_edges`, zero `defaulted_decisions`, and a read-only `second_apply_changes: 0`.
- [ ] **Rehearsal changes nothing.** `POST …/rehearse` on a confirmed draft returns 200 with `roundtrip_equal: true` and a non-zero change count, and a before/after comparison shows every `recommendation_*` table row, the read-model rows, the published dataset row, `published_at`, and the bytes and ETag of `GET /recommendations/graph` unchanged. The draft row's `import_report` has `kind: 'rehearsal'` and `mode: 'dry_run'`. An unconfirmed plan returns 409 `plan_not_confirmed`; unresolved blocking items return 409 `plan_blocked`; a non-draft returns 409 `rehearse_invalid`; a tiny `timeout` returns 503 `publish_timeout` with nothing written.
- [ ] **Rehearsal record.** `rehearsal.recorded` is true after (R) a clean rehearsal or (P) a clean real publish or `reapply`, each later than the latest backfill apply, with `import_plan.saved_at` set by `resolve` (a client-supplied `saved_at` is ignored), zero defaulted decisions and at least one change. It is false when a backfill apply ran after it, **including when a later `reapply` has overwritten the backfill's report** (`last_backfill_at` is carried forward), and when the rehearsed draft has been deleted.
- [ ] `PUT admin/flags {graph_source:'tables'}` returns 409 `cutover_gate_failed` (with the failing checks listed) until verify is green at PUT time, the published dataset has zero blocking items and zero defaulted decisions, and `rehearsal.recorded` is true.
- [ ] **Re-cutover after rollback.** After flipping back to `dataset` and re-running backfill apply, the PUT returns 409 `cutover_gate_failed` listing `rehearsal` until a new rehearsal (or real wave) is recorded, and it succeeds only when the whole gate holds again.
- [ ] In `tables` mode: a rename keeps `uid` and the old slug resolves via an alias; a reused archived slug with a different `match_key` raises `slug_collision` and all three exits behave as specified; a wrong `uid` raises `uid_mismatch`; an archive above `max(20, 10%)` raises `mass_archive`; every merge raises `merge_requires_ack`; a blocked publish returns 409 `plan_blocked` and writes nothing.
- [ ] A transaction timeout in `tables` mode returns 503 `publish_timeout` and leaves no rows written (simulated with a tiny `timeout`).
- [ ] The Backstage merge endpoint and a concurrent publish serialise on the advisory lock; a merge with a loser equal to the survivor, or already merged, returns 409 `merge_invalid`.
- [ ] Re-publishing the previous dataset reverses archivals, renames and edge changes, and does not reverse merges.
- [ ] Renumbering every edge id between waves creates no new edges and retires none; `public_id` updates.
- [ ] Flipping the flag back to `dataset` restores today's behaviour with no deploy.
- [ ] Existing specs (`recommendations.service.spec.ts`, `recommendations.controller.spec.ts`, `dataset.schema.spec.ts`, `mcp-tools.spec.ts`) pass under `dataset` mode.
- [ ] MCP `submit_recommendation_dataset` still returns drafts only, now with `apply_plan`.

**PR 1**
- [ ] Pre-flight: the real fixture's headers match the adapter's `detect()`, and `detect()` is also true when every optional column (`Book Id`, `ISBN`, `ISBN13`, `Additional Authors`, `Date Read`) is removed, false for a StoryGraph-shaped header and false without `Exclusive Shelf`.
- [ ] **Kill switch off is invisible.** With the key unset or `off`: `GET /recommendations/graph` carries `features.reading_list: 'off'`; a render test of the Recommendations explorer with `features` absent, `'off'`, and the pre-PR 1 baseline produces identical markup (no slots, no For You tab, no Focus toggle); the Recommendations page makes no reading-list network call; `GET …/summary`, `…/me/*` and `…/match-index` return 404 `reading_list_disabled` (the `/account` row's one `…/summary` call is the documented exception, 9.5). The register page without `from` still ends in `router.push('/')`.
- [ ] Reading-list routes return 404 when `off`, owner-only when `owner` (`req.user.role === 'owner'`), and work for any signed-in member when `on`. No capability row is added.
- [ ] In `owner` and `on` modes the server-rendered markup contains the reserved slots, and the slot's element and size classes are identical across signed-out, loading, signed-in and 404 states (component test). **(manual or browser runner)** measured layout shift attributable to the controls is 0 in both modes for eligible users.
- [ ] **Owner-gap lifetime.** After the key is switched from `owner` to `on` or `off` and the ISR window has passed, the server markup no longer contains empty reserved slots (`on`: slots hold the teaser; `off`: markup equals today's).
- [ ] **Remembered-404 expiry.** With the page rendered as `owner`, a non-owner's 404 is remembered and suppresses the call for under 10 minutes only; after 10 minutes the call is made again. If the same tab is then rendered with `on`, the memory is ignored and removed, the call is made, and a 200 shows the control. A 404 under `on` is never stored. The memory is removed on `logout()`.
- [ ] The 11th import within an hour returns 429. A request body over 1 MB to the import route returns 413 and one under it is parsed exactly once (e2e against `configureBodyParsers`). An import with 501 items returns 400.
- [ ] Import `source_key` rules: a matched item's stored key is `n:<resolved uid>` whatever the client sent; a mismatched client key, a matched item carrying a title, an unmatched item with a malformed key, and a `tk:` key that does not match the recomputed hash are each `rejected: 'invalid'`; `replaces_source_key` converts or merges the retained row.
- [ ] With `keep_unmatched=false`, an unmatched row is rejected per item (`retention_off`), and the DB refuses a matched row carrying a title (CHECK) or a matched row whose key is not `n:<node_id>`.
- [ ] Turning off `keep_unmatched` deletes unmatched and dismissed rows. An 18-month-old unmatched row is purged.
- [ ] A manual rating survives a re-import. A blank or zero import rating clears nothing. `replace_edited_ratings=true` overwrites and reports the count.
- [ ] Two unmatched rows with one `source_key` collapse. Importing the same file twice yields all `unchanged`.
- [ ] Merge repoint order: a merge with collision users and non-collision users completes without violating either unique index, deletes the loser rows of collision users before rewriting any key, keeps the manual rating (else the higher) and the latest `read_at`, rewrites surviving rows to `n:<survivor>`, and a second run is a no-op.
- [ ] An archived book stays in the member's list with its name and "Removed in Wave N", is excluded from scoring, can be removed (204) and re-rated, and cannot be newly marked read (409 `node_changed`).
- [ ] A node merged after being saved appears under the survivor's name in `GET …/me/reading-list`.
- [ ] Deleting an account removes all items and the profile in the same transaction, and clears IndexedDB on the client. Logging in as a different user purges the previous user's IndexedDB records. Records idle for over 90 days are purged.
- [ ] User A cannot read, modify or delete user B's items.
- [ ] Register (with a `from`) → verify (approval gate on) → login lands on the original page within 14 days on the same browser; with the gate off, the verify page's Sign In link carries the path; a login always clears the stored key. `AuthContext.register()` stores nothing.
- [ ] `/account` and `/account/reading-list` render `noindex`, and `/account/reading-list` is served by the static route, never the catch-all. A signed-out visit shows the Sign In link.
- [ ] Worked examples 1, 2 and 3 in 9.8 are reproduced by the unit tests to 3 decimals, and the tests run over both weight sets (the default set is the negative one).

**PR 2**
- [x] Focus is off by default, persists per browser, and is enabled only when the My Reads set is non-empty.
- [x] Pills are 12 / 20 / 40-capped, and a pill change clears a pin that is outside the new set.
- [x] Every state-machine row in 10.3 is covered by a test, including Esc: with an overlay open Esc closes only the overlay; with a pin Esc clears only the pin; with neither Esc exits Focus to Ambient and removes `rec.focus`; Esc in an input, during IME composition, or when `defaultPrevented` does nothing; a suggest form open together with a pin closes the form on the first Esc and clears the pin on the second; with Focus off Esc changes nothing.
- [x] `pickNode` with `focus` omitted passes every existing test. The new cases pass for touch 28, pen 22 and mouse 18.
- [x] Each of the three roles maps to a distinct marker geometry (unit test on the draw routine) and the aria-live region announces "Focus on: …" and "Focus off". Markers are static under `prefers-reduced-motion` (unit test on the animation flag). **(manual, still open)** grayscale screenshot review.
- [ ] **(manual or browser runner)** At 375×667 the sticky drawer plus strip leaves card scrolling correct, with ≥44 px targets and no horizontal page scroll.

### 12.3 Test matrix

| Area | PR | Tests |
|---|---|---|
| Normalizer | 0, 1 | Shared golden vectors in both jest suites; the CI diff of the two copies (from PR 1) |
| Dataset schema | 0 | New optional fields retained; `.max(120)` bounds; the export re-validates |
| Migrations | 0, 1 | Idempotent re-run; the additive-only lint test |
| Planner/apply | 0 | Rename, rename reversal, merge (flatten, self-loop), archive, reactivate, kind change, identifier conflict, `slug_collision` ×3 exits, `uid_mismatch`, `mass_archive`, edge renumber, edge id reuse, duplicate evidence tuples, idempotency (zero writes on second apply) |
| Round trip | 0 | `parse → apply → assemble → toPublicPayload` equals the input minus `uid` for every fixture |
| Shadow mode | 0 | A thrown apply does not fail publish; conflicts do not block; defaults recorded; generated slug collisions; reapply idempotency |
| Leak / byte equality | 0 | `toPublicPayload` with all five fields, in both flag modes; dataset-mode bytes equal to the base-commit golden |
| Verify/cutover | 0 | Verify checks; inline gate; `cutover_gate_failed`; flag flip and rollback; re-cutover after rollback needs the full gate |
| Rehearsal | 0 | Rolled-back apply leaves every table and the public bytes unchanged; `roundtrip_equal`; `plan_not_confirmed`, `plan_blocked`, `rehearse_invalid`, timeout; derived record (R) and (P); invalidation by a later backfill, including after a `reapply` (`last_backfill_at` carry-forward); draft deletion removes the record |
| Publish robustness | 0 | Warm-up retry; `publish_timeout` 503 with nothing written |
| Suggestions/MCP | 0 | Submit, triage, accept after a rename; MCP draft with new optional fields |
| Concurrency | 0 | Two concurrent publishes, a Backstage merge vs publish, and a rehearsal vs publish, serialise via the advisory lock |
| CSV | 1 | Parser fuzz; BOM, Windows-1252, quoted newlines, `="…"`, `=""` fixtures; real export fixture; `detect()` required-subset tests |
| Cascade | 1 | Ambiguous identifier, title/author, fuzzy review, user-confirmed only, no global writes |
| Scoring | 1 | Examples 1, 2 and 3 under both weight sets; fallback rules; exclusions (authorship, self-promotion, already read) |
| API | 1 | Gate (off/owner/on), IDOR, throttle 429, 413 and body parsed once, DTO caps, per-item results, `source_key` rules, `node_changed`, archived edit/remove rules, merge resolution |
| Privacy | 1 | `retention_off`, CHECKs, opt-out purge, 18-month sweep, 5,000-row limit, IndexedDB hygiene |
| Purge | 1 | Account deletion leaves zero rows |
| Auth | 1 | `safeReturnTo`; register → verify → login with and without approval; stored-path TTL; gated register behaviour |
| Merge hook | 1 | Collision and non-collision repoint in the specified order; re-run no-op |
| UI | 1 | Kill-switch-off markup equality; reserved slots identical across states; owner-gap lifetime; remembered-404 expiry and `on` override; signed-out teaser; account row hidden on 404 |
| Picking | 2 | The existing suite plus the new `focus` cases |
| State machine | 2 | Every row of the table, the Esc ordering, persistence |
| Manual | 2 | 375 px and desktop, touch and mouse, reduced motion, keyboard, grayscale |

---

## 13. Risks and open items

| # | Risk / open item | Mitigation / owner |
|---|---|---|
| R1 | **StoryGraph header is unverified [U]; Goodreads is verified [V] (9.0).** | Pre-flight 9.0. Boss supplies a sanitized export. No parser work before that. `detect()` depends only on a small required subset (9.6). |
| R2 | **A merge cannot be undone in v1.** | Mandatory acknowledgement and an audit record that supports a future `unmerge`. A real `unmerge` is deferred. |
| R3 | **Per-instance throttle counters.** | Accepted (as for Kindle). A multi-instance deployment gets a looser effective limit. |
| R4 | **Dual-write window can create duplicate nodes from defaulted decisions.** | Accepted (no items exist yet). Defaults are listed, the gate requires zero defaulted decisions on the latest apply, and stray nodes are archived by the explicit apply (8.6). |
| R5 | **Rollback after a long stay on `tables` leaves datasets behind the tables.** | Before re-cutover repeat 8.10 steps 2–6 (backfill, verify, fresh rehearsal); the PUT re-evaluates the whole gate and every backfill apply invalidates earlier rehearsals. |
| R6 | **Return path is browser-local.** | Documented limit (D8). |
| R7 | **Transaction size on a cold Neon pooler.** | Warm-up query, load-and-diff, chunked `createMany`, explicit timeouts, the transaction-scoped lock, and a 503 retry path (also for rehearsal). Monitor apply duration. The cold-start duration itself is **[U]**. |
| R8 | **Migration guard style [U]:** no existing migration uses the `DO … duplicate_object` pattern, and Prisma drift detection may rename constraints. | Validate in a throwaway database with `prisma migrate diff` at build time. |
| R9 | **Scoring constants are heuristics.** | One `SCORING` object, tests pin the examples, and tuning is expected after real data. |
| R10 | **The ISR/micro-cache window lets the payload lag the API.** | Join by `uid` and ignore unknown uids until the payload catches up. |
| R11 | ~~`AuthContext.register()` behaviour [U].~~ **Resolved:** verified, stores no tokens (`AuthContext.tsx:85-93`). | A regression test guards it. |
| R12 | **Owner-mode public gap.** Discovery layout shift is resolved by D14 and 9.9.0 (slots reserved for everyone whenever the flag is not `off`). The residual cost is a static blank gap per card for the public during `owner` QA. | Kept deliberately and justified in 9.9.0: collapsing it after hydration would itself shift layout for the public. Limited to the `owner` window and gone after switching to `on` or `off` (plus the propagation delay, R14). Boss may instead QA on staging with `on`. |
| R13 | ~~**PRD authority and FR-vs-Phase.**~~ **Resolved 2026-12-27:** `docs/prd/` is the root design authority, so this document is PRD 17, and Boss promoted the whole spec to Phase 32. | Section 12.1 item 5. |
| R14 | **Flag propagation delay.** A change to `recommendations.reading_list` reaches the public page only after the ISR window plus micro-cache (up to about 6 minutes); servers enforce the key immediately, so there can be a short period where the page shows slots whose calls return 404. | Accepted. The client treats a 404 as "hide control, keep slot". The remembered-404 memory expires after 10 minutes, longer than this delay, and is ignored whenever the page is no longer rendered as `owner` (9.9.0). |
| R15 | **IndexedDB residual risk on shared devices** (11.2). | Accepted with D23 mitigations and privacy copy. |
| R16 | **Body-parser skip mechanism in 2.2.2 is [U]** (6.4, 9.4). | Pinned by the e2e tests in 12.2, which run against `configureBodyParsers`. |
| R17 | **`recommendations.reading_list` read cost.** Every gated request reads the setting and the backing-page gate. | Low traffic; revisit with a short in-process cache if needed. |
| R18 | **Rehearsal is a proxy for a real publish.** A rolled-back apply exercises the planner, binder, writer and assembler on real data but not the publish response path or the real commit. | Accepted (D25). The publish path is covered by tests, and the first real wave after cutover is a strict publish with a full rollback on failure. |

**Open items for Boss (each has a default in section 5):** D1 access model; D3 privacy wording; D4 low-star weights (and the corrected 3★ = 0.15); D5/D24 match-index auth and placement; D6 single ISBN kind; D7 blocking rules; D8 return-path scope; D14 tri-state public flag (and the owner-mode gap, 9.9.0); D21 Esc ordering; D23 IndexedDB hygiene; D25 rehearsal without publishing (a deviation from the blueprint's "resolve → publish"); D14–D16, D18–D27 (the blueprint deviations and gap-fills made in this PRD); supply the real Goodreads CSV (R1).

---

## Completion Report

**PR 0 (relational graph foundation): built on `feat/phase-recommendations-graph-pr0`, not pushed, not deployed.** The text in this paragraph describes PR 0 as built; PR 1 is reported in its own subsection below. Patch S is not included.

### What was built (PR 0)
- **Schema:** 7 additive tables (`recommendation_nodes`, `_node_slug_aliases`, `_identifiers`, `_edges`, `_shortlist_groups`, `_shortlist_items`, `_published_graph`) plus `applied_at`/`import_plan`/`import_report` on datasets and `matched_anchor_ref` on suggestions. Migration `20261227100000_recommendation_graph_tables` is the 8.7 SQL, guarded and idempotent.
- **Identity layer** (`backend/src/recommendations/identity/`): normalizer with golden vectors, pure `planApply` (binder, slug-collision exits, merge acknowledgement, identifier conflicts, mass-archive and kind-change blocks), `applyDataset` executor, `mergeNodes` under the graph advisory lock, assembler, match-index builder, `toPublicPayload` (strips `uid` in dataset mode).
- **Services:** `GraphEngine` (graph source flag, warm-up, interactive transaction with 60 s timeout, P2028 to 503 `publish_timeout`, read-model self-heal) and `GraphAdminService` (plan, resolve, rehearse, reapply, backfill, verify, export, nodes, identifiers, merge, flags with cutover gate).
- **Publish:** `publishDataset` keeps today's transaction and adds a shadow apply (`table_apply` in the response, never fails the publish); `publishTables` is one strict interactive transaction. Suggestions record `matched_anchor_ref`.
- **API:** 15 Backstage routes under `/recommendations/admin/...`, all guarded by `recommendations.publish`. No match-index route.
- **MCP:** `submit_recommendation_dataset` returns an additive `apply_plan {summary, blocking}`.
- **Backstage UI:** plan panel on drafts (decisions, acknowledgements, confirm, Rehearse), a banner with Retry when the table apply used defaults or failed, a Nodes tab (search, detail, identifiers, merge with irreversible warning), a Graph health tab (Verify, Backfill, Export, graph source switch).
- **Rehearsal:** strict apply in a rolled-back transaction; the record is invalidated by a later backfill.

### Verification
- Backend `npm test`: 62 suites passed, 1 skipped (DB-gated); 988 tests passed, 8 skipped, 0 failed. DB-gated `graph.int.spec.ts` against a throwaway Postgres 17: 8/8 passed (constraints, idempotent SQL, backfill and verify, rehearsal leaves no trace, real P2028, advisory-lock serialisation).
- Frontend `npm test`: 47 suites, 475 tests passed. `npm run build` and `npm run lint` pass in both packages (Node 22).
- `tsc --noEmit`: backend shows only 2 errors in untouched specs (`auth.service.spec.ts`, `access-model.spec.ts`); frontend has no errors outside `__tests__` (those lack jest types, pre-existing).
- Throwaway DB: `migrate deploy` on an empty DB applies cleanly; `migrate diff` is an empty migration (R8 passes); a second run of the SQL changes nothing.

### Deviations from design
- `import_plan` node entries accept an optional `skip_identifiers`; `action` is optional and `reclaim` is shorthand for `new` + `new_work_reclaim_slug`; an explicit `new` skips conflicting strong identifiers.
- Seed order is kept in internal `metadata.seed_rank`, never emitted. `last_wave` changes only when a row is otherwise written.
- `import_report.counts` also carries `edges_updated`, `identifiers_added`, `shortlist_changed`, and `details {renamed, reactivated}`.
- Backfill of a slug longer than the id limit yields an `id_too_long` blocking item.
- A merged loser's slug becomes `<slug>~merged-<id8>` and its old slug becomes an alias of the survivor.
- Suggestion output resolves `matched_anchor_node_id` by slug/alias lookup; `matched_anchor_ref` is stored but not selected.
- `RecommendationsService` and the controller take their new collaborators as optional constructor parameters so existing specs run unmodified. Node hooks are provided as an empty array until PR 1.
- The graph source flag is read through `SettingsService` (60 s cache), so a flip takes up to a minute.
- The shared golden-vectors frontend copy and its CI diff check are deferred to PR 1.
- The frontend table-apply banner is derived from `import_report` on the published row, since the list endpoint does not return `table_apply`.

### Known limitations
- The Backstage UI offers the decision controls for slug collisions, mass archive and merge acknowledgement; other blocking codes are shown with guidance but resolved by editing the dataset or identifiers.
- Merge is irreversible in this version (by design).
- The first real wave after cutover is the real test of the publish response path (R18).

### PR 1 (logged-in reading list): built on `feat/phase-recommendations-graph-pr1`, stacked on PR 0, not pushed, not deployed

**Status:** the code, tests and docs are complete locally. The flag `recommendations.reading_list` is unset (= `off`) by default, so a deploy changes nothing visible. No PR 2 code (Focus mode, `pickNode` extension) was added.

**What was built**
- **Schema:** `UserReadingItem` and `UserReadingProfile` with real FKs and the PRD CHECKs; migration `20261228120000_user_reading_items` is additive and guarded (idempotent).
- **Backend** (`backend/src/recommendations/reading-list/`): `ReadingListGateGuard` (tri-state key, fail closed), `ReadingListService` (list with lazy 18-month sweep, summary, put/delete item, import with the D27 `source_key` trust rules in one transaction, profile, purge, post-publish housekeeping that re-matches by identifier then `match_key`, never fuzzy), `ReadingListNodeHook` (reader counts, repoint on merge in batches of 500 in the PRD 9.1 order, `afterPublish`), `ReadingListController` (`/recommendations/me/*`, `GET /recommendations/match-index` with ETag/304 and 503 `graph_not_ready`). Guards: `JwtAuthGuard → ReadingListGateGuard → UserThrottlerGuard`, with a module-local `ThrottlerModule`. Reading-list writers take the shared advisory lock; merge and publish take the exclusive one. `graph` now carries `features.reading_list`; `admin/flags` accepts `reading_list` (audited). `deleteAccount` is a transaction that also deletes reading rows. `verifyEmail` returns additive `approval_pending`. `configureBodyParsers` registers the scoped 1 MB JSON parser on the import path before the global 10 MB one.
- **Frontend libs** (`frontend/lib/readingList/`): normalizer copy, RFC 4180 CSV reader (strict UTF-8 with Windows-1252 fallback), Goodreads adapter, matcher cascade, scoring (Taste Matches, Next Reads, provenance, caps), IndexedDB store for unmatched rows, remembered-404 memory, API client with chunked import and ETag match-index, export CSV; plus `safeReturnTo` and `returnPath`.
- **Frontend UI:** reserved 44x44 slots from first paint when the flag is not `off`, `ReadControl` (one tap marks read and opens the rating popover), signed-out teaser popover (`on` only), For You tab with `ForYouPanel`, `ImportDrawer`, `FuzzyReview`; `/account` summary row (hidden on 404); `/account/reading-list` page (search, edit rating, remove, "No longer in the graph" group, virtualised above 200 rows, keep-unmatched toggle with privacy statement, client-side CSV export, delete-all); admin flag control in Graph health and reader counts in the Nodes tab; auth pages carry the return path (`from`, `aecms_return_to`).

**Verification (Node 22)**
- Backend `npm test` with `RL_TEST_DATABASE_URL` set to the throwaway container: 67 suites passed, 1 skipped (the PR 0 `graph.int.spec.ts`, which targets another port); 1103 tests passed, 8 skipped, 0 failed. DB integration suite `reading-list.int.spec.ts`: 32/32 passed.
- Frontend `npm test`: 60 suites, 672 tests passed, 0 failed. `npm run lint` clean in the new code; `npm run build` passes in both packages.
- `tsc --noEmit`: backend shows only the 2 pre-existing errors (`auth.service.spec.ts`, `access-model.spec.ts`); frontend has no errors outside `__tests__` (those lack jest types, pre-existing).
- Throwaway DB: `prisma migrate deploy` applies all migrations; `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` exits 0 ("No difference detected"); running the migration SQL twice is a no-op.

**Deviations from design**
- `configureBodyParsers` lives in `backend/src/body-parsers.ts`, not `main.ts`, so importing it in tests does not start the app.
- FK and index names are Prisma's defaults (`user_reading_items_user_id_fkey`, `…_node_id_fkey`, `…_user_id_source_key_key`, `…_user_id_node_id_key`, `…_user_id_match_state_idx`, `…_node_id_idx`) so drift detection passes (R8 outcome); the PRD named some differently.
- Import totals carry an extra `ratings_replaced`. `counts.matched` counts active books and `archived` is separate; `summary.total` is matched plus archived.
- Match-index returns 503 `graph_not_ready` when the read-model tables are unpopulated.
- The scoring example 1 prints TM(R1)=0.683; exact arithmetic is 0.68354, which rounds to 0.684 (the PRD figure is truncated). Tests assert 0.684; all other figures match to 3 decimals. Self-promotion is excluded from the edge tables but `indeg` follows the literal reading; Next Reads use the uncapped match set.
- The node hook interface gained an optional `afterPublish` (re-match and sweep after a publish).
- Reading-list writers take the shared advisory lock (`pg_advisory_xact_lock_shared`) so they serialise against merge and publish.
- The normalizer series rule now also strips `Book N` suffixes. This changes `match_key` for such titles; safe because PR 0 is not deployed.
- Read control UX: one tap marks read and opens a rating popover; tapping a read book reopens it, with "Not read" inside.
- The StoryGraph adapter is deferred (no fixture).

**Known limitations and open items**
- The `/account` slug check against staging and production (9.0 item 3) was not run; it must be done before deploy.
- The Goodreads sample had 3 rows, so performance on large exports is covered by synthetic tests only.
- Manual browser walkthrough (Testing Guide below) was not performed in a real browser.

### PR 2 (Graph Focus and picking): built on `feat/phase-recommendations-graph-pr2`, stacked on PR 1, not pushed, not deployed

**Status:** the code, tests and docs are complete locally. **Frontend only**: nothing under `backend/`, no Prisma schema or migration, no database access. Focus exists only while the public flag `features.reading_list` is not `off` (same key as PR 1), so a deploy with the key unset changes nothing visible.

**What was built**
- **`pickNode`** (`frontend/lib/recommendationsGalaxy.ts`): optional `focus?: ArrayLike<number>` on `PickInput`. Resolution order is exactly 10.4: selected node's tight hit; nearest highlighted neighbour in the widened radius; **new** nearest emphasized `focus` node in the widened radius (touch 28 / pen 22 / mouse 18, exclusive bound, ranked by distance over radius, ties to larger `sz`, with or without a selection, only when no neighbour matched); then the tight rule across all nodes. With `focus` omitted the code path is untouched, so every earlier case passes.
- **Sets** (`frontend/lib/readingList/focusSets.ts`): `buildFocusModel` turns the PR 1 scoring output into capped roles (12 / 20 / 40), per-pill primary-role counts, and `emphasizedRoles(model, pill)` per the D20 table; also pill fallback, pin survival, announcement text, and the guarded `localStorage` helpers for `rec.focus` and `rec.focusPill`.
- **Canvas** (`GalaxyCanvas.tsx`): new props `focusEnabled`, `focusRoles`. Ambient: shape markers at reduced opacity, no dimming. Focus: emphasized nodes lit, all others at `depthFade * 0.22`, only vouching edges (a Taste Match to the read or next book it recommended) drawn between emphasized nodes, and a `Uint8Array` of emphasized nodes passed to `pickNode`. Three legend entries, shown only when the viewer has markers.
- **Markers** (`frontend/lib/recommendationsMarkers.ts`): My Read = circle ring with a check, Taste Match = diamond ring, Next Read = square ring; ring radius `max(nodeRadius + 6, 9)`; static under `prefers-reduced-motion` (`markerPulse` is a constant 0); at most 72 per frame by construction of the caps.
- **UI**: `FocusToggle` (button with `aria-pressed`, fixed-size reserved slot in the sticky header, teaser or "Import to start" prompt when ineligible) and `FocusPills` (radiogroup, roving tabindex, arrow/Home/End keys, shortened labels below 640 px, horizontal scroll, zero-count pills disabled). The strip is hidden while the drawer is collapsed.
- **State and Esc** (`RecommendationsExplorer.tsx`): every row of the 10.3 state machine. **One** window `keydown` listener runs the ordered Esc handler (rule 0 editable/IME/handled guard, 1 topmost overlay, 2 clear pin, 3 exit Focus with "Focus off", 4 nothing). The suggest form, import drawer, teaser popover, rating popover and Focus prompt register in a small overlay stack (`frontend/lib/overlayStack.ts`, `useOverlay`) so the handler can close the topmost one.
- **Live region**: "Focus on: 12 taste matches, 20 next reads" on toggle and pill change (pill-specific wording), "Focus off" on exit, plus the existing pin message.

**Verification (Node 22)**
- Frontend `npm test`: **63 suites, 753 tests passed, 0 failed** (PR 1 baseline 60 suites, 672 tests; PR 2 adds 3 suites and 81 tests). Of those, the Esc ordering and every state-machine row are in `__tests__/components/recommendations/focus.test.tsx`, the pick cases in `recommendationsGalaxy.test.ts`, the sets/caps/persistence in `focusSets.test.ts`, marker geometry and the animation flag in `recommendationsMarkers.test.ts`.
- `npx tsc --noEmit`: no errors outside `__tests__` (those lack jest types, pre-existing).
- `npm run build` and `eslint` on the changed files pass.
- `git diff --stat feat/phase-recommendations-graph-pr1..HEAD` touches only `frontend/` and the docs (`CLAUDE.md`, this PRD, `docs/phases/PHASE_32_PLAN.md`).

**Deviations from design**
- **Overlay registry.** 10.3 rule 1 needs to know which overlays are open, but each popover owns its state and had its own `document` Esc listener. They now register in a shared stack and the explorer's single handler closes the topmost. The local Esc listeners in `TeaserPopover` and `ReadControl` were removed (the import drawer keeps its in-dialog `onKeyDown`, because it is also used on `/account/reading-list`, which has no explorer).
- **Rule 0 and dialogs.** An editable target inside a `role="dialog"` does not block the handler. Without this the suggest form (whose fields are inputs) would no longer close on Esc, a regression from today's behaviour. Fields outside dialogs (the catalogue search) still own Esc.
- **Overlay list.** There is no confirm dialog on the Recommendations page, and the "Is this the same book?" review is inline (For You panel, or inside the import drawer), not a separate drawer; the stack covers all the real overlays and any future one.
- **Selected node.** The new focus widening skips the selected node itself, so a loose tap near the pinned node does not unpin it (the tight hit still does).
- **Edges.** Drawn from the roles, not stored per pill: a Taste Match to the read or next book it recommends, when both ends are emphasized. For the Next Reads pill that includes every edge from the two top vouchers to the next reads, not only the edges for which they are among the top two. A pinned node's own lit edges still draw in Focus; background edges do not.
- **Pinned node in Focus.** Emphasized nodes outside the pinned neighbourhood stay lit at 0.8 instead of dimming, so the next node stays easy to pick.
- **Toggle when collapsed.** The toggle hides with the drawer ("Hide 3D Web"), like "Tall view"; the strip hides too.
- **Preference vs eligibility.** `rec.focus` stays stored while the viewer is ineligible (signed out, or auth/overlay still loading) and applies again when eligible; only the toggle or Esc removes it.
- **Pill strip layout.** The strip sits between the header and the canvas inside the sticky drawer. A persisted Focus appears after auth resolves, which grows the drawer; only the toggle slot is reserved (the PRD reserves only that).
- **Catalogue sync** (optional in 10.6) was not done: the For You tab already lists the same people and books, with Pin buttons.

**Known limitations and open items**
- The manual checks below (375x667, touch, reduced motion, grayscale, keyboard in a real browser) were not performed; jsdom cannot measure layout.
- No visual regression run; marker size and legend wrapping at 375 px are unverified on a device.

## Testing Guide

> The acceptance criteria in 12.2 and the matrix in 12.3 remain the source of truth. Scenarios below cover PR 0, PR 1 and PR 2.

**Prerequisites:** a staging instance with a published wave, `recommendations.graph_source` left at `dataset`, a Backstage login with `recommendations.publish`, and a Backstage login without it.

**A. Happy path**
1. Deploy with the flag at `dataset`. Confirm `/recommendations` is byte-identical to before.
2. Backstage, Graph health: Backfill from published, then Verify. Expect all checks pass.
3. Upload a draft wave. Open Review plan, resolve any blocking items, Confirm plan, then Rehearse. Expect "Nothing was published or changed" and a matching round-trip.
4. Publish. Expect the public page to update and no table-apply banner.
5. Verify again, then switch the source to tables only once the gate passes. Confirm the public page is unchanged.

**B. Edge cases:** a slug that matches a retired node (three exits); a dataset that archives more than 20 nodes or 10 percent; a conflicting ISBN; merging two nodes (warning and acknowledgement required); a failed shadow apply shows the banner and Retry works; a backfill after a rehearsal clears the rehearsal record; switching to tables with a failing gate returns 409 `cutover_gate_failed`.

**C. Permission/access:** Guest, Member, and a Backstage user without `recommendations.publish` get 401/403 on every new route; a customer session is refused on the Backstage routes; the public payload contains no `uid`.

**Automated:** `cd backend && npm test`; with a throwaway Postgres only, `RECS_TEST_DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55432/recs_pr0 npx jest src/recommendations/graph.int.spec.ts --runInBand`.

### PR 1 scenarios

**Prerequisites:** PR 0 live with a published wave; `recommendations.graph_source = tables` (the reading list needs node uids); the flag starts unset.

**A. Kill switch.** With the key unset or `off`: `/recommendations` looks exactly as before (no slots, no For You tab), `GET /recommendations/graph` shows `features.reading_list: "off"`, and `GET /recommendations/me/reading-list` and `/match-index` return 404 `reading_list_disabled`. The `/account` page shows no Reading list row.

**B. Owner QA.** `PUT /recommendations/admin/flags {"reading_list":"owner"}` (or Graph health, "Owner only"). As Owner: slots appear on book cards, mark a book read, rate it, see For You. As any other member: no controls, and one 404 on first load (remembered for 10 minutes).

**C. Import.** Turn the flag `on`. Sign in, open For You, Import, choose a Goodreads CSV. Check the summary counts, the fuzzy review step, and the privacy statement. Confirm that the browser network log shows no CSV upload and that only matched rows (node id, rating, source) are posted. Re-import and check that manually edited ratings are not replaced unless the box is ticked.

**D. Unmatched rows.** With "keep unmatched" off, unmatched rows stay in IndexedDB (`aecms-reading-list`); log in as a different user and check that they are purged. Turn it on and check the rows now appear on the server (5,000 cap, swept after 18 months of inactivity).

**E. Account page.** `/account/reading-list`: search, change a rating, remove a book, a book archived by a later wave appears under "No longer in the graph" and can still be re-rated or removed, Export my list downloads a CSV, Delete my reading list asks to confirm and empties the list and the device store.

**F. Return path.** Signed out, tap the teaser, Register, verify the email, sign in: you land back on `/recommendations#for-you`. A hostile `?from=https://evil.test` is ignored. With the approval gate on, the verify page says the account awaits approval.

**G. Permissions.** Signed out and Guest get 401/403 on `/me/*`; a user cannot read or delete another user's item by id (404); the 11th import in a minute returns 429; an import over 500 items returns 400; a body over 1 MB returns 413.

**H. Admin.** Merge two nodes that both have readers: reader rows repoint to the survivor, with collisions resolved to a single row. The Nodes tab shows reader counts only (no per-user list).

**Automated:** `cd backend && npm test`; with the throwaway Postgres only, `RL_TEST_DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55433/recs_pr1 npx jest src/recommendations/reading-list/reading-list.int.spec.ts --runInBand`; `cd frontend && npm test`.

### PR 2 scenarios

**Prerequisites:** PR 1 live with `recommendations.reading_list = owner` or `on`; a signed-in member with at least two in-graph read books (some rated 4-5 stars) in a wave with reviewer edges; a second account with an empty list; a signed-out window.

**A. Toggle and eligibility.** Signed out (`on`): "Focus" sits at the end of the drawer header buttons; click it for the sign-in popover. In `owner` mode a non-owner sees an empty reserved gap, no toggle. Signed in with an empty list: click gives "Import to start"; with a list that holds only archived books the copy says none are in the graph. With reads: the button is enabled, `aria-pressed` flips, `rec.focus` is `1` in localStorage; reload keeps it; sign out keeps the key but shows Ambient. With the key unset (`off`) there is no toggle and the page is unchanged.

**B. Ambient and Focus.** Ambient: small ring markers on your reads (circle with check), taste matches (diamond) and next reads (square), nothing dims, signed-out sees none. Focus: those nodes are lit, everything else is dim, and only lines from a taste match to the read or next book it recommended are drawn. Legend shows the three shapes with text.

**C. Pills.** All / Taste Matches / Next Reads / My Reads with counts; zero-count pills are disabled; arrow keys move and select, Tab leaves the group; the choice persists in `rec.focusPill`. A member with one read book and no matches can still use Focus (All and My Reads). Changing the pill clears a pin that falls outside the new set. A screen reader hears "Focus on: N taste matches, N next reads" and "Focus off".

**D. Picking.** Desktop mouse: hover ring unchanged, click picks within 18 px. Phone (touch): in Focus, a tap within 28 px of a lit node pins it even with a dim star closer; a clean tap on a dim star still selects it; empty tap clears the pin and stays in Focus.

**E. Esc.** With the suggest form open and a pin set: Esc closes the form, a second Esc clears the pin, a third leaves Focus. Esc in the catalogue search clears the search only. Esc while typing in an input or composing text does nothing else. Ambient Esc does nothing.

**F. 375x667.** Sticky drawer plus pill strip stays within `--rec-scroll-offset`; revealed cards clear it; the strip scrolls sideways; buttons and pills are at least 44 px tall; no horizontal page scroll; legend wraps without covering the readout.

**G. Reduced motion and grayscale.** With `prefers-reduced-motion` the markers do not pulse and the camera does not drift. In a grayscale screenshot the three roles are still distinguishable by shape, and Focus-dimmed nodes by brightness.

**Automated:** `cd frontend && npm test` (focus, picking, sets, markers).

## Outstanding Issues

_None yet._

