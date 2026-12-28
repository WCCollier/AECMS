# Feature Requests

Small, self-contained features that don't constitute major phase-level work. One file per FR under `docs/feature-requests/`.

**Status values:** `draft` → `accepted` → `in-planning` → `in-dev` → `in-testing` → `deployed` (or `deferred` / `rejected`)

**Size:** `small` (hours) · `medium` (1–2 days) · `large` (3–5 days)

---

## Active / Planned

| ID | Size | Status | Description |
|----|------|--------|-------------|
| [FR-013](FR-013-x-timeline-tiptap-widget.md) | medium | accepted | X Account Timeline Widget — TipTap block node fetching latest N posts via X API v2; ISM bearer token; Redis cache; first-use inline setup |
| [FR-018](FR-018-domain-alias-path-routes-and-proxy-mode.md) | medium | accepted | Domain Alias Path-Specific Routes & Proxy Mode — per-domain path overrides to unrelated content trees; wires up latent transparent-proxy routing; fixes `/api-proxy` mount-point bug that blocks it |
| [FR-019](FR-019-substack-syndication.md) | medium | in-dev | Substack Syndication — weekly script catalogues `Articles`-tagged content, drafts (never publishes) the next 5 oldest→newest to Substack via its unofficial API, tracks synced state in a new `SubstackSyncRecord` table |
| [FR-020](FR-020-mcp-agent-access.md) | large | accepted (Phase 30) | MCP access for the owner's Grok bot — one module, two endpoints (customer-facing and backstage) with separate revocable tokens |
| [FR-021](FR-021-ereader-delivery-nook-and-others.md) | large | in-testing (built on `feat/fr-021-ereader-delivery`, not deployed; 5 migrations written, none applied) | Permanent member library for digital products — members-only checkout, per-(member, title) entitlements with unlimited authenticated downloads, download log + daily rate limit + anomaly report, Kindle housekeeping (throttle, idempotency, encrypted device emails), and "Send to my e-reader" picker with one-time device links whose "untested" warning is removed automatically once members confirm each method works |
| [FR-022](FR-022-indie-recommendations-graph.md) | large | in-testing (built on `feat/recommendations-page`, not deployed; 1 additive migration written, not applied) | Indie SF/F recommendations graph — public `/recommendations` page (canvas graph + crawlable catalogue with sources), configurable support/Substack callouts, admin dataset publishing, visitor suggestion form (Turnstile), bot draft submission via MCP | (follow-on work tracked as Phase 32)

## Deployed

| ID | Size | Description |
|----|------|-------------|
| [FR-017](FR-017-nextjs-image-normalization.md) | small | Next.js Image Normalization — eliminate pre-generated thumbnails; port media library to `<Image>`; add featured image to collection embed partial/full modes |
| [FR-011](FR-011-resend-broadcast-integration.md) | medium | Resend Broadcast Integration — Resend Broadcast API + Topics when configured; SMTP loop fallback when unset; 5-trigger bidirectional sync; permanent backfill script |
| [FR-016](FR-016-assign-modal-search.md) | small | Assign Modal Search — independent `UnifiedSearchInput` filter bar per list in the tag assign modal; client-side title + tag filtering; selection persists across filter changes |
| [FR-010](FR-010-pii-encryption.md) | medium | PII Encryption at Rest — `EncryptionService`, all plaintext PII columns dropped; `UserAddress` encrypted from day one; TOTP + OAuth + orders + user names + IP hashing |
| [FR-015](FR-015-collection-embed-display-modes-and-tag-exclusion.md) | medium | Collection Embed — `preview` (100dvh pane + fade) and `full` (inline body) display modes; tag exclusion filter with ANY/ALL toggle |
| [FR-014](FR-014-tag-editor.md) | medium | Tag Editor — `/admin/tags` panel: rename/delete tags, add without assigning, mass-assign to articles/products; new `tag.edit` capability |
| [FR-012](FR-012-media-picker-for-logo-and-favicon.md) | small | Media Picker for Logo & Favicon — replace text input + bespoke upload with `ImageField` picker; fixes favicon cloud-storage bug |
| [FR-009](FR-009-syndication.md) | large | Member Subscriptions & Syndication — opt-in email notifications, admin broadcast, RSS feed, unsubscribe page |
| [FR-008](FR-008-free-products.md) | small | Free Product Checkout — bypass payment for $0 orders; service products require shipping address |
| [FR-007](FR-007-order-confirmation-emails.md) | small | Order Confirmation Emails — fire-and-forget on Stripe webhook + PayPal capture |
| [FR-006](FR-006-forgot-password.md) | small | Forgot Password / Password Reset — enumeration-safe; `/auth/forgot-password` + `/auth/reset-password` |
| [FR-005](FR-005-turnstile-captcha.md) | small | Cloudflare Turnstile CAPTCHA — configurable via ISM (Settings → General) |
| [FR-004](FR-004-registration-controls.md) | small | Registration Controls — default role, approval gate, `/admin/registrations` |
| [FR-003](FR-003-role-manager.md) | medium | Role Manager — `roles` table, `role_name: string`, `UserRole` enum fully removed |
| [FR-002](FR-002-owner-capability-sync.md) | small | Owner Capability Sync — Owner capability set synced on login |
| [FR-001](FR-001-tag-search-and-collection-embed.md) | medium | Tag-filtered search, `UnifiedSearchInput`, category schema drop, `SearchResultsEmbed` |

## Deferred / Rejected

_None_
