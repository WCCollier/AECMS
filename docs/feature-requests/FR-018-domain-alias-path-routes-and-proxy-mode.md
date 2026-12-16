# FR-018: Domain Alias Path-Specific Routes & Transparent Proxy Mode

**Status:** `accepted`
**Size:** `medium`
**Area:** domain-aliases, backend, frontend-middleware, admin

---

## Synopsis

Extends the domain aliasing subsystem (Phase 8 data model + Phase 17 mount-point routing; see PRD 06 § Domain Aliasing and PRD 04 § Domain Aliasing Architecture) with two independent capabilities: (1) **path-specific route overrides**, letting a secondary domain send one specific sub-path to an unrelated part of the primary site's content tree instead of the domain's single default mount point, and (2) **transparent proxy mode**, closing out Phase 17B (deferred at the time) by making the alias domain's address bar persist across navigation rather than 301-redirecting to the primary domain. The routing engine already contains latent proxy-mode code; this FR makes it reachable and correct.

---

## Status History

| Date | Status | Note |
|------|--------|------|
| 2026-07-13 | accepted | Initial write-up, commissioned directly by the owner |
| 2026-12-16 | accepted | Reviewed against current code; reserved list updated, open questions added. Not implemented |

---

## Discussion

### Request context

The owner's live site (`fantasyvreality.com`) already aliases a secondary domain (`wccollier.com`) to `/author` via the existing redirect-mode mount point. Two gaps surfaced:

1. The mount point only supports one target per domain. The owner wants a case where a specific sub-path — e.g. `wccollier.com/reviews` — points to a page that lives in a completely different part of the primary site's content tree (`/fantasy/reviews`), unrelated to the `/author` subtree the rest of the domain is scoped to.
2. The owner wants to know whether "proxy mode" (URL stays on the secondary domain) is feasible, and specifically asked for a build that delivers it, plus wanted their own mental model of its navigation behavior checked before committing to a design.

Investigation of the current code turned up two things not previously documented anywhere:
- `alias_type: 'proxy'` already has working rewrite logic in `frontend/middleware.ts`, but is completely unreachable — neither `CreateDomainAliasDto`/`UpdateDomainAliasDto` nor the backstage admin panel (`AdminDomainsClient.tsx`) expose the field, so every alias is silently forced to `'redirect'`.
- The domain-alias middleware block runs on **every** non-static request, including `/api-proxy/*` (the frontend's same-origin proxy to the backend API). In proxy mode, this would incorrectly prepend `target_route` to API calls, breaking auth, cart, comments — anything the client fetches while browsing under an alias. This was never exercised because redirect mode sends the visitor away from the alias domain before any client-side fetch occurs.

### Options considered

**Path overrides — data shape**

| Option | Trade-off |
|--------|-----------|
| New `DomainAliasRoute` child table, one row per override, longest-prefix-match at request time | Clean one-to-many model; additive migration; scales to any number of overrides per domain. **Chosen.** |
| Encode overrides as JSON on `DomainAlias` itself | Avoids a new table, but loses relational integrity/indexing and makes the admin CRUD UI clunkier (no per-row id to edit/delete against). |

**Proxy-mode scope escape — how app routes avoid the mount-point prefix**

| Option | Trade-off |
|--------|-----------|
| Owner manually adds a path override for every top-level app route they want reachable under the alias (`/shop`→`/shop`, `/cart`→`/cart`, `/auth`→`/auth`, etc.) | No middleware behavior change needed, reuses the Part A mechanism, but is tedious and easy to under-configure — forgetting one route silently breaks navigation while browsing the alias. |
| Middleware treats a fixed set of reserved top-level segments (`shop`, `cart`, `checkout`, `account`, `auth`, `articles`, `order-confirmation`, `preview`, `api-proxy`, `uploads`, `admin`) as always pass-through, never subject to the mount-point rewrite, regardless of alias configuration | Fixes the `/api-proxy` correctness bug generically (not just as a special case), makes proxy mode usable out of the box without manual enumeration, and matches how `/uploads/` is already excluded via the middleware's route matcher. **Chosen** — see Decisions. |

### Decisions

- **Path overrides are a new child table** (`DomainAliasRoute`), not a JSON blob — consistent with how the rest of the schema models one-to-many relationships, and keeps the admin CRUD simple.
- **Reserved top-level app routes always bypass the mount-point rewrite**, for both `redirect` and `proxy` modes, regardless of whether any `DomainAliasRoute` override exists. This is a correctness fix, not a design preference: `/api-proxy/*` must never be rewritten (see request context above) or proxy mode cannot function at all for any client-side interaction. Extending the same bypass list to `/shop`, `/cart`, `/auth`, etc. is what makes proxy mode practically navigable without the owner having to hand-enumerate every application route. **This decision needs the owner's explicit sign-off before implementation** — it's a deviation from Phase 17's original sketch (which only ever assumed redirect mode, where this gap is invisible) and changes what "browsing under an alias" means in practice: the alias becomes "the CMS content subtree at `target_route`, plus full access to the shared application shell (shop, cart, login, etc.)," not "everything at this domain is nested under `target_route`."
- **`DomainAliasRoute` matching is longest-prefix-match**, same principle as the existing mount-point's whole-domain scoping, so a more specific override always wins over a shorter one without requiring the owner to manage explicit ordering.
- **`alias_type` becomes settable via the API and admin UI**, unblocking Phase 17B. The existing `NextResponse.rewrite()` logic in `middleware.ts` is reused as-is; no change to the redirect-vs-proxy branch itself.

### Out of scope

- Cross-server proxying (Option 2/3 from `PHASE_17_PLAN.md` — a separate reverse-proxy service or a Cloudflare Worker). This FR only implements the same-server Next.js middleware rewrite (Phase 17's "Option 1"), which requires the alias domain's DNS to point at the same server as the primary domain and a TLS certificate covering both.
- Automatic absolute-link rewriting inside page/article content. If an author hardcodes `https://fantasyvreality.com/...` in rich text, clicking it will still take the visitor off the alias domain — this is inherent to how the content is authored, not something the routing layer can fix. The backstage UI will carry a warning about this (see Design guide).
- Backfilling `alias_type` selection UX polish beyond a basic selector — a fuller "alias health dashboard" (Phase 17 Part C4: DNS/TLS/routing status checks) is not part of this FR.

---

## Design & Implementation Guide

### Overview

Two additive changes to the domain-aliases module (new child table + exposing an existing field) and one middleware fix that benefits both routing modes.

### Data model

```prisma
model DomainAlias {
  // ...existing fields unchanged...
  routes DomainAliasRoute[]   // new relation, additive
}

model DomainAliasRoute {
  id               String   @id @default(uuid())
  domain_alias_id  String
  path_pattern     String   // e.g. "/reviews" — matched by longest-prefix against incoming path
  target_route     String   // e.g. "/fantasy/reviews"
  created_at       DateTime @default(now())
  updated_at       DateTime @updatedAt

  domain_alias DomainAlias @relation(fields: [domain_alias_id], references: [id], onDelete: Cascade)

  @@unique([domain_alias_id, path_pattern])
  @@index([domain_alias_id])
  @@map("domain_alias_routes")
}
```

Migration is purely additive (new table, new nullable-by-default relation) — compliant with the Live Deployment Policy in `CLAUDE.md`.

### Backend changes

```
backend/prisma/schema.prisma                              — add DomainAliasRoute model + DomainAlias.routes relation
backend/prisma/migrations/                                 — new migration: add_domain_alias_routes

backend/src/domain-aliases/dto/create-domain-alias.dto.ts  — add optional alias_type: 'redirect' | 'proxy'
backend/src/domain-aliases/dto/update-domain-alias.dto.ts  — add optional alias_type
backend/src/domain-aliases/dto/create-domain-alias-route.dto.ts  — new: path_pattern, target_route
backend/src/domain-aliases/dto/update-domain-alias-route.dto.ts  — new: target_route only (path_pattern immutable after create — delete+recreate to rename)

backend/src/domain-aliases/domain-aliases.service.ts
  — createRoute/updateRoute/removeRoute/findRoutesByAlias methods
  — findAllActive() (used by /domain-routing) extended to include each alias's routes

backend/src/domain-aliases/domain-aliases.controller.ts
  — POST   /domain-aliases/:id/routes
  — PATCH  /domain-aliases/:id/routes/:routeId
  — DELETE /domain-aliases/:id/routes/:routeId
  — all gated by the existing domain.manage capability

backend/src/domain-aliases/domain-routing.controller.ts
  — GET /domain-routing response shape extended: { domain, target_route, alias_type, routes: [{ path_pattern, target_route }] }[]
```

### Frontend changes

```
frontend/middleware.ts
  — RESERVED_APP_PREFIXES constant: ['/cart', '/checkout', '/account', '/auth', '/order-confirmation',
      '/preview', '/admin', '/setup', '/api', '/api-proxy', '/uploads', '/feed.xml', '/sitemap.xml',
      '/robots.txt'], plus the content segments from lib/routes.config.mjs (ROUTE_SEGMENTS and
      LEGACY_ROUTE_SEGMENTS; do not hard-code '/shop' or '/articles')
  — Before mount-point/override logic: if incomingPath starts with any reserved prefix, NextResponse.next() unconditionally
  — Alias lookup extended to carry `routes`; before falling back to `alias.target_route`, check routes for a
    longest-prefix match on incomingPath and use that route's target_route + remaining suffix instead

frontend/app/admin/domains/AdminDomainsClient.tsx
  — Alias type selector (Redirect / Transparent proxy) per Phase 17 Part C1, with explanatory copy
    (address bar behavior, TLS/DNS prerequisite for proxy mode, absolute-link caveat)
  — New "Path Overrides" sub-panel per alias: table of path_pattern → target_route rows; add/edit/delete;
    same validation pattern as the existing target_route field (must start with /, path-safe characters)
```

### API contract

| Method | Path | Auth | Description |
|--------|------|------|--------------|
| POST | `/domain-aliases/:id/routes` | backstage, `domain.manage` | Create a path-specific override |
| PATCH | `/domain-aliases/:id/routes/:routeId` | backstage, `domain.manage` | Update an override's target_route |
| DELETE | `/domain-aliases/:id/routes/:routeId` | backstage, `domain.manage` | Remove an override |
| GET | `/domain-routing` | none (existing, extended response) | Routing table consumed by middleware — now includes `alias_type` per alias and each alias's `routes[]` |

### Key implementation notes

- **Reserved-prefix bypass applies in both `redirect` and `proxy` modes.** In redirect mode it's currently a non-issue (the visitor leaves before hitting these paths), but applying it universally keeps the two modes behaviorally consistent and avoids a mode-dependent middleware branch.
- **Longest-prefix match** for `DomainAliasRoute`: sort an alias's routes by `path_pattern.length` descending, take the first where `incomingPath === path_pattern || incomingPath.startsWith(path_pattern + '/')`. Suffix beyond the matched pattern is appended to that route's `target_route`, mirroring the existing mount-point append logic — so overrides can themselves have sub-paths (`/reviews/2026` → `/fantasy/reviews/2026`) without a separate override per sub-page.
- **Route caching**: reuse the existing 5-minute middleware cache (`aliasCache`) — no new cache layer needed, just a richer payload.
- **Canonical URL correctness under proxy mode**: per PRD 15 § Canonical URLs, verify at implementation time that `seoMeta.ts`'s canonical URL generation already uses a fixed primary-domain base (`APP_URL`/`seo.canonical_domain`) rather than deriving from the request `Host` header — if it does, proxy mode requires no SEO-layer change; if it derives from `Host`, that's a bug to fix as part of this FR.
- **Absolute links remain a known limitation**, not a bug to fix here (see Out of scope). The admin UI warning is the mitigation.

---

## To resolve before implementation (review of 2026-12-16)

- **Separate browser storage.** Login tokens are kept in `localStorage`, which is per domain. Under proxy mode a visitor signed in on the primary domain is signed out on the alias. Check the cart and Turnstile (allowed hostnames) on the alias too.
- **The existing rewrite.** It sets the hostname to the primary domain, which Next.js may treat as an external proxy rather than an internal rewrite. Test before reusing it as-is; changing only the path may be enough.
- **Canonical fallback.** `seoMeta.ts` does not derive canonical URLs from `Host`, but falls back to `NEXT_PUBLIC_API_URL` when `seo.canonical_domain` is unset. Confirm the setting is filled in.
- **Owner sign-off** on reserved application routes skipping the mount-point prefix (see Decisions).

---

## Completion Report

> _Fill in after implementation._

**Implemented:** —
**Commit(s):** —

---

## Testing Guide

### Prerequisites
- A running instance (local testbed via `start-dev.sh` is sufficient — no live DNS needed to test redirect/proxy logic against `localhost` with a spoofed `Host` header via curl, e.g. `curl -H "Host: secondary.test" http://localhost:3000/reviews`).
- At least one seeded `DomainAlias` row, active + verified, with a known `target_route`.

### Test scenarios

**A. Path override — happy path**
1. Create an alias `secondary.test` → `/author`.
2. Add a `DomainAliasRoute`: `/reviews` → `/fantasy/reviews`.
3. Request `secondary.test/reviews` — expect content from `/fantasy/reviews`, not `/author/reviews`.
4. Request `secondary.test/reviews/2026` — expect `/fantasy/reviews/2026` (suffix carried through).
5. Request `secondary.test/bio` (no override) — expect default mount-point behavior, `/author/bio`.

**B. Reserved-prefix bypass**
1. With the same alias active in `proxy` mode, request `secondary.test/shop`.
2. Expect the real `/shop` page (not `/author/shop`) — i.e. no mount-point prefix applied.
3. Repeat for `/api-proxy/auth/login` (or trigger via an actual client-side login attempt while browsing the alias) — expect the API call to succeed, not get incorrectly prefixed.

**C. Proxy mode — address bar persistence**
1. Set `alias_type: 'proxy'` on the alias via the admin UI.
2. Visit `secondary.test/bio` in a browser — confirm address bar stays on `secondary.test/bio` while content matches `/author/bio`.
3. Click an in-page `<Link>` to another page within the mount point (e.g. a link to `/author/gallery` rendered as a relative `/gallery` href from `/bio`) — confirm address bar remains on `secondary.test`.
4. Click a nav element that goes to `/shop` — confirm (per scenario B) it resolves correctly and address bar remains `secondary.test`.
5. View source / inspect `<link rel="canonical">` — confirm it points to the primary domain, not `secondary.test`.

**D. Redirect mode — unchanged behavior**
1. Set `alias_type: 'redirect'` (default) on the same alias.
2. Visit `secondary.test/bio` — confirm a 301 to the primary domain's `/author/bio`, address bar changes.

**E. Permission / access control**
1. Log in as a user without `domain.manage`.
2. Attempt `POST /domain-aliases/:id/routes` — confirm 403.
3. Confirm the "Path Overrides" panel and alias-type selector are hidden/disabled in the admin UI for that user.

### Acceptance criteria

- [ ] A `DomainAliasRoute` override correctly takes precedence over the domain's default mount point for its path and sub-paths.
- [ ] Reserved application routes (`/shop`, `/cart`, `/auth`, `/api-proxy`, etc.) are never subject to mount-point or override rewriting, in either alias mode.
- [ ] `alias_type: 'proxy'` keeps the address bar on the secondary domain across server-rendered navigation and client-side `<Link>` navigation within the mount point and across reserved routes.
- [ ] Canonical tags under proxy mode point at the primary domain.
- [ ] `alias_type: 'redirect'` behavior is unchanged from current production behavior.
- [ ] Admin UI exposes alias-type selection and path-override CRUD, gated correctly by `domain.manage`.

---

## Outstanding Issues

_None yet — pre-implementation._
