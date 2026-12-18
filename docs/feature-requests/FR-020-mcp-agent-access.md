# FR-020: MCP Access for the Owner's AI Agent

**Status:** `accepted` — built as Phase 30 (`docs/phases/PHASE_30_PLAN.md`)
**Requested:** 2026-12-16
**Deployed:** —
**Size:** `large` (new module + new table; may warrant promotion to a Phase)

---

## Synopsis

Let the owner's Grok social-media bot act in the CMS through the Model Context Protocol (MCP), both customer-facing (as a contributor) and backstage (with admin authority) on the owner's behalf.

---

## Status History

| Date | Status | Note |
|------|--------|------|
| 2026-12-16 | draft | Initial request and design analysis; awaiting owner decisions |
| 2026-12-18 | accepted | Owner approved: promoted to Phase 30; pasted tokens first, OAuth deferred to the roadmap; no deletion by the bot; bot acts under the owner's user without using the owner's login |

---

## Discussion

### One MCP or two?

**Proposed: one MCP module, two endpoints, two tokens.** The bot sees two connectors.

| Endpoint | Maps to | Tools |
|----------|---------|-------|
| `/mcp/customer` | `session_type: 'customer'` | read/search published content, comment, review, edit/delete own comments |
| `/mcp/backstage` | `session_type: 'backstage'` | drafts, publish, media, tags, moderation, and whatever else is granted |

| Option | Trade-off |
|--------|-----------|
| One endpoint, one token | Simplest; no way to use or revoke the two levels separately |
| **One module, two endpoints (proposed)** | Mirrors the existing session split; separate revocation and tool lists |
| Two separate services | Duplicated code and deployment for no added isolation |

### Findings that shape the design

- Articles can only be created backstage (`article.create` sits behind `BackstageGuard`). Customer-facing contribution is comments and reviews.
- The bot cannot reuse the backstage login: it needs TOTP, and each 2FA login revokes the user's other backstage sessions, so bot and owner would log each other out.
- Grok Bot supports static bearer tokens / custom headers as well as OAuth 2.1 (https://docs.grok.com/grok-bot/mcp). No OAuth server is needed for Grok Bot or the xAI API. Authentication for grok.com connectors is not documented.
- Grok Bot connected apps are account-wide: every Bot on the account can use a connector, including the backstage one.
- Grok Bot's approval cards raised by routines expire after 30 minutes and the action is then not performed.
- New comments are stored as `approved` immediately; AI moderation runs afterwards.
- No request rate limiting was found in the backend.
- `article.publish` is now enforced (Phase 29). `page.publish` and `product.publish` are enforced too (Phase 29 follow-up), so "drafts only" can cover all three content types.
- Moderation capabilities are customer-scoped, so moderation tools belong on the customer endpoint.
- Depends on Phase 29: the token's session type and capability ceiling plug into `CapabilitiesService.can()`.

### Risk

The bot reads social media and site comments, which other people write. Text planted there could steer a bot that holds admin tools. Server-side limits (below) bound what that can do.

### Decisions (2026-12-16)

- The bot acts as the owner's user.
- Capability ceiling: Admin role.
- Drafts only to start; the owner publishes.
- Client is a Grok Bot (static bearer token).
- "Contributor" follows the capability model: holding article capabilities grants a backstage login limited to the panels those capabilities need.

---

## Design & Implementation Guide

### Overview

- NestJS `mcp` module, Streamable HTTP, reachable over public HTTPS. Confirm which MCP spec revision Grok and the TypeScript SDK support before building.
- New additive table for agent tokens: hashed token, user, session type, capability list, expiry, last used, revoked at.
- Effective permission = token's capabilities ∩ user's current capabilities.
- Tokens are created and revoked backstage (after 2FA), and do not touch `RefreshToken` sessions.
- Tools call the existing services. Ownership and runtime capability checks done in controllers must be preserved.
- Audit log entries record which token acted.
- Per-token rate limits.
- Article bodies are TipTap JSON: tools need a Markdown to TipTap conversion.

---

## Completion Report

> _Fill in after implementation._

---

## Testing Guide

> _Written alongside implementation._
