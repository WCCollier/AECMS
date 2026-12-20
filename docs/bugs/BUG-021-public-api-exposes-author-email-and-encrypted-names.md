# BUG-021: Public API exposed author/commenter email and encrypted name columns

**Status:** `fixed` (branch `fix/fvr-privacy-discovery`, not yet deployed)
**Reported:** 2026-12-20
**Severity:** `critical` (privacy)
**Area:** articles, products, comments, media, backend

---

## Description

Anonymous `GET /articles` (and the single-article, product, comment and media endpoints) returned the raw Prisma user row for the author, commenter or uploader: `{ id, email, first_name_enc, last_name_enc }`. That published the author's email address and the encrypted name ciphertext to anyone. Because the frontend expected decrypted `first_name`/`last_name` (which the API never supplied), several components also fell back to showing the **email** (or its local part) as the public name.

## Fix

- New `backend/src/common/public-user.ts`: `PUBLIC_USER_SELECT` (id, username, encrypted names) and `toPublicUser()` which decrypts the display name and returns `{ id, username, first_name, last_name }`. The email is added only when a caller explicitly asks (`includeEmail`).
- `ArticlesService`, `ProductsService`, `MediaService` select and return the public shape only.
- `CommentsService`: every public and own-comment response (article/product lists, replies, single comment, own list, create, update) is public-shaped. The moderation views (`comment.view.all` / `comment.moderate`: `findAll`, `findFlagged`, approve/reject/spam) still include the email for moderators.
- Frontend no longer derives a public name from an email: `CommentCard`, `ArticleFullEmbed`, `ArticlePreviewPane`, admin article list, media library.
- Guard tests in `backend/src/common/public-user.spec.ts` (including a source check that these services never select `email` or `first_name_enc` directly).

## Not changed (deliberate)

- Display names (first and last name, decrypted) are now actually returned on public articles and comments, which is what the UI was built to show. If the owner would rather show only a username or first name publicly, that is a one-line change in `toPublicUser`.
- `author_id` / `user_id` (opaque UUIDs) are still present in responses.
