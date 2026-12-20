# Phase 30: MCP Agent Access

**Status**: 🚧 IN PROGRESS — stages 1-4 built (2026-12-18), not deployed
**Request**: FR-020 (design discussion and decisions)
**Depends on**: Phase 29 (capability access model: `CapabilitiesService.can()`, publish capabilities)

---

## Goal

Let the owner's Grok Bot act in the CMS through MCP: customer-facing (read, comment) and backstage (drafts), on the owner's behalf, within capability limits the owner controls and can revoke.

## Decisions

| Question | Decision |
|----------|----------|
| Identity | The bot's token points at the owner's user. It never logs in: no password, TOTP or refresh token, so it cannot affect the owner's sessions. Drafts and comments carry the owner's name; audit entries also record the token. |
| Ceiling | Admin role. Effective permission = token capabilities ∩ the user's current capabilities. |
| Publishing | Drafts only. The backstage token never holds `article.publish`, `page.publish` or `product.publish`; the existing server checks refuse publishing. |
| Deleting | The bot cannot delete anything yet, including its own drafts. |
| Endpoints | One NestJS module, two endpoints: `/mcp/customer` and `/mcp/backstage`, separate tokens. Grok gets two connectors. |
| Authentication | **Pasted tokens first** (Authorization: Bearer). OAuth is deferred to a later stage (below). |
| Transport | Streamable HTTP, stateless, TypeScript SDK v1.x. Must accept requests without the `MCP-Protocol-Version` header (reported Grok Bot behaviour). |

## Connecting

| Connection | Created in | Requires |
|------------|-----------|----------|
| Customer | the account page (customer-facing) | customer login, password re-entry; token carries only customer-scoped capabilities |
| Backstage | a backstage panel | backstage login, fresh TOTP code, new Owner-only capability `agent.token.manage`; panel is listed in `frontend/lib/adminPanels.ts` |

The token is shown once. Both lists show last use and a Revoke button.

## Stages

1. **Foundation** (built):  additive `agent_tokens` table (hashed token, user, endpoint, capability list, expiry, last_used_at, revoked_at); token service; auth guard that yields a principal for `CapabilitiesService.can()`; per-token rate limit; audit records the token. Tests.
2. **Customer endpoint** (built):  search and read published articles, products and pages; post and edit the bot's own comments (no deleting, per the no-deletion decision). Moderation tools only if the user holds `comment.moderate` (not in slice one).
3. **Backstage endpoint** (built):  list and read drafts; create and edit article, page and product drafts (articles from Markdown, converted to TipTap JSON); read tags and attach existing tags to drafts (renaming or deleting tags needs `tag.edit`, which is not allowed); list media. No orders, users, settings, payments or deletions.
4. **Token screens**: account-page card and backstage panel, with step-up checks.
5. **Live check**: connect the real Grok Bot; confirm the header, protocol version and approval behaviour; adjust.

## Stage 1 as built

- `agent_tokens` table (migration `20261218100000_add_agent_tokens`, additive).
- `backend/src/agent/agent-capabilities.ts`: the ceiling. Customer: `comment.article`, `comment.product`, `review.article`, `review.product`, `comment.edit.own`. Backstage: `article.create`, `article.edit.own`, `page.create`, `page.edit`, `product.create`, `product.edit.own`. A test fails if publish, delete, moderation, user, order or settings capabilities appear. Narrowing a list also narrows existing tokens.
- `AgentTokensService`: create (token shown once, SHA-256 stored), list, revoke, authenticate (right endpoint, not expired or revoked, user not deleted).
- `AgentAuthGuard`: Bearer token on `/mcp/customer` or `/mcp/backstage`; per-token limit of 60 requests a minute (in memory, per server instance); sets `req.user` to the agent principal.
- `CapabilitiesService.can()` refuses anything outside the token's `agent_caps`, so effective permission is token ∩ user.
- Token create and revoke are written to the audit log. Stage 2-3 tool calls will log `agent.tool_call` with the token id.
- Note for tools: compute permission flags with `can()` as the controllers do; never use the owner shortcut.

## Stage 2 as built

- `POST /mcp/customer`, stateless Streamable HTTP, answered as plain JSON (no SSE, so it passes through proxies). GET and DELETE return 405. A missing `MCP-Protocol-Version` header is accepted (checked). Official SDK `@modelcontextprotocol/sdk` 1.32.x.
- Read tools (always offered; see only what an anonymous visitor sees, never drafts): `search_content`, `read_article`, `read_product`, `read_page`, `list_comments` (authors are not identified; `mine` marks the bot's own).
- Write tools, offered only if the token holds the capability and checked again on every call with `can()`: `post_comment`, `post_review`, `edit_comment`. Comment creation in `CommentsService` has an Owner shortcut, so the tool checks the token's capability first.
- Article, product and page text is converted from TipTap JSON to Markdown; widgets become placeholders like `[mediaCarousel]`.
- Server instructions and result notices tell the model that site text is written by other people and is data, not instructions.
- Every call writes an `agent.tool_call` audit entry with the token id; content bodies are not logged, only ids and lengths.
- Verified over real HTTP against a throwaway Postgres: 401 without a token, with a bad one, and with the backstage token; reads, no draft leakage, post, list, edit; 429 after 60 requests a minute.
- **Stage 5 must settle the public URL.** The backend lives behind the website's `/api-proxy`; confirm the Grok connector can reach `/mcp/customer` and `/mcp/backstage` over public HTTPS (through the proxy or the backend's own address) and that long-running or large requests are not cut off.

## Stage 3 as built

- `POST /mcp/backstage`, same transport and guard as the customer endpoint; its own tokens.
- Tools are offered according to the token's capabilities: `list_drafts`, `read_draft`, `list_tags`, `list_media` (any content capability); `create_article_draft`, `update_article_draft`, `create_page_draft`, `update_page_draft`, `create_product_draft`, `update_product_draft`.
- **No tool and no argument sets a status, publishes or deletes.** Extra arguments are stripped, so a smuggled `status: "published"` is ignored (checked). Updates also refuse anything that is not a draft, and the services independently refuse publishing without the publish capabilities no token can hold. Three layers: tool list, tool check, service check.
- Markdown becomes TipTap JSON via `markdown-it` (`markdown-to-tiptap.ts`), so drafts open and edit normally in the editor. Raw HTML is plain text; unsafe link and image addresses are not turned into links or images; headings stop at level 3 (the editor's limit). Round-trip tests cover it.
- Pages: a new draft is one section with one text zone. Updating text is allowed only for pages of that shape; anything with a richer layout is refused with a message to use the editor. Titles can still change.
- Products: physical and service only (digital needs files the owner uploads). Created products record the owner as author; updates are limited to the owner's own drafts.
- Tags are attached by slug and must already exist (no creating, renaming or deleting).
- Verified over real HTTP on a throwaway Postgres: 26 checks plus the smuggled-status check; 18 audit rows including the refusals. Tests: 260 backend.

## Stage 4 as built

- New Owner-only backstage capability `agent.token.manage` (now 45 backstage + 14 customer = 59). Owner receives it through the existing owner capability sync; it is in all three definition lists.
- `AgentTokensController` at `/agent-tokens`: `GET options`, and `GET/POST/DELETE` for `customer` and `backstage`.
  - Customer connection: customer session + the password typed again (`AuthService.assertPassword`).
  - Backstage connection: backstage session + `agent.token.manage` + a fresh authenticator code (`AuthService.assertTotp`).
  - A token can hold only what its creator holds today (and never more than the ceiling). Bot tokens cannot reach these routes (login sessions only).
  - Password/code guessing is limited to 10 tries per 15 minutes per user (in memory per instance).
- Screens: one shared `AgentTokenManager` component. Customer: "Bot access" section on the account page. Backstage: `/admin/agent-tokens` panel ("Bot access", mapped to `agent.token.manage` in `adminPanels.ts`). New token shown once with Copy; list shows status, expiry, last use, Revoke.
- The address shown on the screens is `<site>/api-proxy/mcp/<endpoint>`; whether the proxy carries it correctly is a stage 5 live check.
- Verified over HTTP on a throwaway database (19 checks): wrong password/code refused, ceiling and held-capability filtering, token authenticates then stops after revoke, bot token and wrong-session refusals, step-up rate limit. Not browser-tested.

## Stage 5 proxy audit (2026-12-20, before the real Grok connection)

How `/api-proxy/*` works: there is no route handler; it is a `rewrites()` entry in `frontend/next.config.mjs` (`/api-proxy/:path*` → `${BACKEND_URL}/:path*`, `proxyTimeout` 1 hour), plus `frontend/middleware.ts`, which skips the setup redirect for `/api-proxy/` and only touches secondary (alias) domains.

Verified against the built frontend in front of a mock backend (22 checks, all passing): `POST`, `GET`, `DELETE` and `OPTIONS` reach the backend with the path intact; `Authorization`, `Accept`, `Content-Type`, `MCP-Protocol-Version`, `Mcp-Session-Id` and `Last-Event-ID` are forwarded; the backend's response headers (including `Mcp-Session-Id`) and status codes (405 + `Allow`) come back; a request without the version header works; a 5 MB body arrives whole; a `text/event-stream` response is streamed chunk by chunk, not buffered.

Findings:
- No CSRF layer exists (Bearer tokens only), and the backend JSON body limit is 10 MB, so neither blocks MCP.
- Backend CORS allowed only `Content-Type, Authorization, Accept`. Server-side clients do not use CORS, but a browser-based MCP client would have been refused; `MCP-Protocol-Version`, `Mcp-Session-Id`, `Last-Event-ID` are now allowed and `Mcp-Session-Id` exposed (origin allowlist unchanged).
- Connect the bot to the **primary** domain. On a secondary (alias) domain the middleware answers with a redirect, which a POST client will not follow correctly.
- The MCP endpoints answer in plain JSON (`enableJsonResponse`), so Next's response compression, which can delay `text/event-stream`, does not come into play.
- Not exercised: the real Grok connector, and Cloud Run's own request-size and timeout limits (32 MB request size is far above any draft).

## Roadmap (deferred)

- **OAuth 2.1 "Connect" flow** (Grok Bot supports it): the user clicks Connect in Grok, is sent to the CMS login, approves, and the token is exchanged automatically; backstage approval asks for TOTP. Needs discovery metadata, client registration, a consent screen and token refresh. It issues the same tokens as the pasted flow, so nothing in stages 1-4 is thrown away.
- Moderation tools on the customer endpoint.
- Publishing, if the owner ever allows it (grant the publish capabilities to a token).
- Bot-owned deletion of its own drafts.
- A dedicated bot user account instead of the owner's (the token already points at any user).

## Risks

- The bot reads text other people write (comments, social media); planted text could steer it. Server-side limits (capability ceiling, no publishing or deleting, rate limits) bound the damage.
- Grok connectors are account-wide: every Bot on the account can use the backstage connector.
- Approval cards for routines expire after 30 minutes, then the action is skipped.
- No rate limiting exists in the backend today; this phase adds it for tokens only.

## Deploy notes

One additive migration (new table). No change to existing tables.
