# BUG-021: Public API exposed author/commenter email and encrypted name columns

**Status:** `fixed` (branch `fix/fvr-privacy-discovery`, not yet deployed)
**Reported:** 2026-12-20
**Severity:** `critical` (privacy)
**Area:** articles, products, comments, media, backend

---

## Description

Anonymous `GET /articles` (and the single-article, product, comment and media endpoints) returned the raw Prisma user row for the author, commenter or uploader: `{ id, email, first_name_enc, last_name_enc }`. That published the author's email address and the encrypted name ciphertext to anyone. Because the frontend expected decrypted `first_name`/`last_name` (which the API never supplied), several components also fell back to showing the **email** (or its local part) as the public name.

## Decision (owner, 2026-12-20)

"Public responses should return just username, for now." Any user object in a public or customer-facing response is exactly `{ id, username }`: no email, no first or last name, no encrypted columns.

## Fix

- `backend/src/common/public-user.ts`: `PUBLIC_USER_SELECT` is `{ id, username }`, so public queries never select the private columns from the database; `toPublicUser()` builds the response from an explicit pick. `MODERATOR_USER_SELECT` / `toModeratorUser()` add the email and decrypted real name for the moderation views only.
- `ArticlesService`, `ProductsService`, `MediaService` select and return the public shape only (no decryption at all on these paths).
- `CommentsService`: every public and own-comment response (article/product lists, replies, single comment, own list, create, update) is `{ id, username }`. The moderation views (`comment.view.all` / `comment.moderate`: `findAll`, `findFlagged`, approve/reject/spam) still include email and real name for moderators.
- Frontend renders the username everywhere a person is named on a public page (`frontend/lib/publicName.ts`: username, else a generic "Member"): comment cards, article bylines in search embeds, admin article list and media library ("Unknown" if none). JSON-LD never uses API user data; Person/author schema uses the author name from Settings → SEO.
- Guard tests: `backend/src/common/public-user.spec.ts` (every user object under `author`/`user`/`uploader` equals `{ id, username }`; no forbidden field or value anywhere in the JSON; source check that these services never select email or encrypted names), `frontend/__tests__/components/comments/CommentCard.test.tsx`, `frontend/__tests__/lib/publicName.test.ts`.

## Not changed (deliberate)

- `author_id` / `user_id` (opaque UUIDs) are still present in responses.
- The backstage Users and Registrations screens keep showing real names and emails; they use their own admin endpoints.
