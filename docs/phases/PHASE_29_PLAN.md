# Phase 29: Capability Access Model

**Status**: 🚧 SKELETON DEPLOYED (2026-12-16); follow-ups below open
**Design**: PRD 09 § How Capabilities Determine Access
**Related**: FR-020 (MCP agent access) depends on this

---

## Skeleton (built)

| Rule | Where |
|------|-------|
| A backstage capability only counts on a backstage session | `CapabilitiesService.can()`, used by `CapabilityGuard` and runtime checks |
| Unlisted capabilities are treated as backstage | `requiresBackstage()` |
| Moderation capabilities are customer-scoped; new `comment.edit.any` | capability definitions and both seeds |
| Drafts open by capability, not by backstage login | `capabilities/content-access.ts` |
| Public requests never receive draft articles or pages | article and page services |
| Publishing, or changing a live article, page or product, needs `article.publish` / `page.publish` / `product.publish` | `ArticlesService`, `PagesService`, `ProductsService` |
| Article history needs edit access to that article | `ArticlesController` |
| Viewing or cancelling another user's order needs `order.view.all` / `order.edit` | `OrdersController` |
| Backstage panels, direct URLs and dashboard follow capabilities | `frontend/lib/adminPanels.ts` |
| Demoting an Owner removes the capabilities copied to them | `AuthService.updateUserRole` |
| Deploys grant default capabilities only when a capability is new | `scripts/seed-minimal.js` |

No database migration. `seed-minimal.js` updates labels on start.

### Behaviour changes on deploy
- Viewing all orders and editing orders now need a backstage session.
- Writers without `article.publish` can no longer publish.
- Same for pages (`page.publish`) and products (`product.publish`), added 2026-12-17. Admin gets both on the next deploy. **Custom roles that hold `page.edit`, `product.edit` or `product.edit.own` do not get them**; grant them in the Role Manager if those roles should publish.
- The orders CSV export needs `system.export_data` (Admin gets it on deploy; custom roles that exported via `order.view.all` lose it until granted).
- Newly created products record their creator as author. Existing products are unchanged.
- Users demoted from Owner *before* this change keep the copied capabilities; remove by hand if any exist.
- Admin/Member defaults removed in the Role Manager now stay removed.

## Still to do (discuss as they come up)

- Moderator controls on article and product pages (no moderation UI exists).
- Capability audit (2026-12-17), resolved the same day:
  - Removed (nothing enforced them): `user.create`, `user.edit`, `user.delete`, `review.moderate`. `seed-minimal.js` deletes the rows and their grants on the next start.
  - `system.export_data` now gates the orders CSV export (Admin granted it once on deploy, so exports keep working; later removal in the Role Manager sticks).
  - `registration.configure` now gates the registration policy, edited on `/admin/registrations` via `GET/PATCH /settings/registration`. `system.configure.general` still works there too. No default role holds `registration.configure` except Owner.
  - Products now record their creator as author (it was blank, so "edit own product" could never apply to a product you made).
- Users panel requires `user.assign_role`, so `account.delete.limited` alone (Admin default) does not open it.
- Article page quick-edit (PRD 09 front-door access).
- Role changes and moderator comment edits: confirm audit logging.

## MCP

An agent token needs a session type and a capability ceiling. Both belong in the principal passed to `can()`, so tools inherit the same rules. Purchase and comment-creation checks still call `userHasCapability` directly and must move to `can()` for the ceiling to cover them.
