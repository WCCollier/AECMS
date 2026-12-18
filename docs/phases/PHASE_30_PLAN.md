# Phase 30: MCP Agent Access

**Status**: 🚧 IN PROGRESS — stages 1-2 built (2026-12-18), not deployed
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
3. **Backstage endpoint**: list and read drafts; create and edit article, page and product drafts (articles from Markdown, converted to TipTap JSON); read tags and attach existing tags to drafts (renaming or deleting tags needs `tag.edit`, which is not allowed); list media. No orders, users, settings, payments or deletions.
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
