# FR-021: E-reader Delivery Beyond Kindle (Nook, Kobo and Others)

**Status:** `in-testing` — built on branch `feat/fr-021-ereader-delivery` (local commits, not deployed; 5 migrations written, none applied). Plan chosen by Boss 2026-12-23: members-only digital + **permanent member library (unlimited downloads, entitlements, safety net)** + Kindle housekeeping + Option C. See "Implementation progress".
**Requested:** 2026-12-23
**Deployed:** —
**Size:** `large` (≈16–22 working days in five sequential deploys; see "Design & Implementation Guide")

---

## Synopsis

AECMS can already email a purchased EPUB/PDF straight to a customer's Kindle ("Send to Kindle"). Clay asked whether something similar can be built for Barnes & Noble Nook and the other major e-readers. This document (1) explains exactly how Kindle delivery works today, (2) separates the general *classes* of e-reader delivery, (3) records what each vendor officially documents (with source URLs, and an explicit marker where I could not verify a claim), and (4) lays out design options and trade-offs. **Decision (Boss, 2026-12-23):** build **Option C** ("Send to my e-reader" picker, existing Kindle wizard unchanged, per-reader instructions, optional one-time link/QR; device downloads count against `max_downloads`), **force membership for any cart containing a downloadable e-product** (no guest checkout for digital), and fix the Kindle housekeeping bugs. **Later the same day Boss revised the download model: a permanent member library with unlimited downloads** (per-title entitlements, no expiry/limits, with a per-download log, daily rate limit, anomaly report and optional per-product cap as the safety net) — this supersedes the earlier expiry/limit/renewal parts. The plan is in "Design & Implementation Guide"; §1–§4 and "Guest purchaser access" remain as the research it rests on (the options not chosen — A, B, D and guest options G1–G3 — are kept for reference).

**Headline finding on Nook (two product families, two answers):**

- **NOOK GlowLight e-readers:** the official B&N pages I read document **USB copy to the "My Files" folder** and **Adobe Digital Editions** (including Adobe DRM). No cloud or email route is documented for them.
- **NOOK tablets:** B&N's official "NOOK Tablet Devices – Sideloading Files" article documents USB/MTP **and** says "You can also transfer files to your NOOK using Dropbox or any other file-sharing app you have installed on your NOOK." That is a **customer-side cloud path** — the customer pulls the file with an app on the tablet; it is not a merchant push.
- **Email-to-NOOK:** **no official B&N page found** describes emailing a file to a NOOK (the help-center search for "email" returns only account/membership email articles). I could not read every B&N page (see §3.1), so "not found" is *not* proof that it does not exist.

---

## Status History

| Date | Status | Note |
|------|--------|------|
| 2026-12-23 | draft | Initial design exploration requested by Clay |
| 2026-12-23 | draft | QA revision: NOOK split into GlowLight e-readers vs. tablets (tablet Dropbox/file-sharing path); PocketBook trusted-sender list recorded; Amazon pages upgraded from snippet to READ |
| 2026-12-23 | draft | Second QA pass: the PocketBook Verse Pro Color manual and the two Amazon pages were downloaded by QA and read first-hand (✅ READ); claims confirmed, a few details added (60-day Amazon delivery retry, no subject needed, PocketBook download folder) |
| 2026-12-23 | draft | Added "Guest purchaser access" section (code trace of the guest purchase/download flow; options for Boss; no decision) |
| 2026-12-23 | in-planning | **Decisions (Boss/Clay):** (1) Option C chosen as the e-reader delivery design; Kindle wizard unchanged. (2) Device downloads count against `max_downloads` (default 5). (3) Kindle housekeeping WILL be fixed (16 MB limit, rate limit, retry/idempotency, encrypt `kindle_email`, PRD drift). (4) Guests: **force membership for downloadable e-products** — no guest checkout for any cart containing a digital product ("simplest method, and it serves other purposes, like encouraging membership/subscription"). G1–G3 not chosen. Design & Implementation Guide written: 4 phases, ~13–18 days. |
| 2026-12-23 | in-dev | **Revision (Boss/Clay):** migrate to a **permanent member library with unlimited downloads** — per-(user, title) entitlements, no expiry, no download-count limit, authenticated downloads only; safety net = per-download log (user, title, format, channel, time, ip hash, UA, success), per-user-per-title daily rate limit (default 10, configurable), staff anomaly report, optional per-product cap (null = unlimited). Supersedes the earlier expiry / `max_downloads` / renewal plan (P3 self-renew cap, "keep 5 downloads", device downloads counting against `max_downloads`); the broken customer "Request renewal" button is removed with it. Backfill entitlements from paid orders + `digital_downloads` (guest orders reported to staff). Phases re-ordered/re-estimated (~16–22 days). Implementation started. |
| 2026-12-23 | in-testing | Boss accepted the five defaults (refund/staff-cancel revokes; 16 MB cap on all digital files for now; link-free signed-in downloads, token links only for device links; stamped name = account name or email; daily limit 10 + current anomaly thresholds) and asked for the remaining work. Built: Kindle housekeeping, data fix, Option C (device links + picker + landing page), PRD 09/11 updates. Four migrations written, **none applied**. Not deployed. |
| 2026-12-24 | in-testing | Clay: go ahead; keep the warning on untested device links until tested, and automate the test (first use asks for confirmation; after the first confirmed success the warning is removed). Built: per-method verification (reader id on the link, in-app prompt + emailed confirmation link, first "yes" verifies, "no" flagged, admin status/history/reset). Fifth migration written, **none applied**. Not deployed. |

---

## How to read the verification markers

| Marker | Meaning |
|---|---|
| ✅ READ | I (or a fetch agent) read the official page body this session and the claim is on it. |
| ✅ READ (QA) | The page was read by the QA reviewer in a separate check and the claim passed to me; I could **not** read it myself, so it is second-hand (from the official page). Used only for the B&N NOOK-compare page. |
| 🔶 SNIPPET | The official URL was surfaced by a search and a search summary describes it, but I could **not** read the page body (fetch returned 503/403/JS-only shell). Treat as **unverified until re-checked**. |
| ❌ UNVERIFIED | No official source found/readable. Do not rely on it. |

Several vendor sites blocked or failed my own fetches (Amazon 503 on every retry, B&N Press 403, the B&N NOOK-compare page over the 10 MB fetch limit, reMarkable JS shell, Adobe 403, and the PocketBook manual URL returned only a cover file). For the **PocketBook Verse Pro Color manual and two Amazon pages the QA reviewer saved local copies, which I then read directly** (PocketBook: the text extraction, Send-to-PocketBook section at lines 1261-1354; Amazon: the saved HTML), so those are marked plain ✅ READ. Remaining gaps are listed explicitly in §3 and §6.

---

## 1. Existing Kindle delivery in AECMS

### 1.1 Files and modules

| Piece | Path | Role |
|---|---|---|
| Module wiring | `backend/src/digital-products/digital-products.module.ts:5-22` | Registers `KindleController`, `KindleService`; exports them |
| Controller | `backend/src/digital-products/kindle.controller.ts:21-98` | `@Controller('kindle')` behind `JwtAuthGuard` (line 22). Routes: `GET devices` (29), `GET devices/default` (37), `GET devices/:id` (45), `POST devices` (56), `PUT devices/:id` (67), `DELETE devices/:id` (79), `POST send` (91) |
| Service | `backend/src/digital-products/kindle.service.ts` | Device CRUD (58-217) and `sendToKindle` (226-391) |
| DTOs | `backend/src/digital-products/dto/kindle.dto.ts` | `CreateKindleDeviceDto` (11-25), `UpdateKindleDeviceDto` (27-36), `SendToKindleDto` (38-52), response DTOs (54-71) |
| Entitlement / download tokens | `backend/src/digital-products/digital-products.service.ts:239-300` (`createDownloadTokensForOrder`), `:353-440` (`downloadFile`), `:609-611` (`generateDownloadToken` → `randomBytes(32).toString('hex')`) |
| File upload | `digital-products.service.ts:41-117`; controller `digital-products.controller.ts:61-81` (`product.edit` capability) |
| Personalization | `backend/src/digital-products/personalization.service.ts` — EPUB: `adm-zip` inserts a page into the zip + OPF (lines 31-103); PDF: `pdf-lib` inserts a cover page (lines 110-227) |
| Email abstraction | `backend/src/email/email.interface.ts:9-33` (`EmailProvider.sendWithAttachment`), `:70-81` (`KINDLE_EMAIL_DOMAINS`, `isKindleEmail`) |
| SMTP provider | `backend/src/email/smtp-email.provider.ts:73-102` (`sendWithAttachment`), config read lazily from ISM `email.*` keys (18-41) |
| Sender setting | ISM key `email.kindle_from` ↔ env `KINDLE_FROM_ADDRESS` (`backend/src/settings/settings.service.ts:37`); UI field `frontend/app/admin/settings/SettingsClient.tsx:651-652` ("Must be on Amazon's Approved Personal Document Email List") |
| Exposed to wizard | `backend/src/setup/setup.service.ts:29-44` returns `kindleFromEmail` (falls back to the system from-address); the wizard reads `/setup/profile` (`frontend/components/digital/KindleWizard.tsx:170-171`) |
| Wizard UI | `frontend/components/digital/KindleWizard.tsx` (605 lines); mounted from `DigitalDownloadsPanel.tsx:199` and `DigitalLibraryPanel.tsx:194` |
| Screenshots | `frontend/public/kindle-guide/` (4 JPEGs + `README.txt`) |
| Tests | `backend/src/digital-products/kindle.service.spec.ts` (378 lines) |
| Docs | `docs/prd/11-digital-products-ebooks.md` (Kindle sections at 451-531+); `docs/phases/PHASE_14_COMPLETION_REPORT.md` (Area 14-D, lines 87-98) |
| Migration | `backend/prisma/migrations/20260616112731_add_kindle_send_count_personalization_tested/migration.sql` |

### 1.2 Data model

All in `backend/prisma/schema.prisma`:

- **`DigitalProductFile`** (488-504): per product + format (`@@unique([product_id, format])`), `file_id` (storage path), `personalization_enabled`, `personalization_tested`, `max_downloads` (default 5).
- **`FileFormat` enum** (506-509): **only `epub` and `pdf`** (mirrored by `FileFormat` in `dto/digital-product.dto.ts:13-16`). There is no MOBI/AZW3 and no conversion.
- **`DigitalDownload`** (511-530): the entitlement. `download_token` (unique), `download_count`, **`kindle_send_count`** (added by the 2026-06-16 migration, `migration.sql:1-2`), `max_downloads`, `expires_at`, `user_id?` (nullable → guest purchases), `order_id`.
- **`KindleDevice`** (532-546): `user_id`, `friendly_name`, **`kindle_email`** (plain `String`, no encryption), `is_default`, `last_used_at`. Relation from `User` at line 85. There is **no "approved sender" field per user** — the approved-sender address is a single *global* setting (`email.kindle_from`) that every customer must whitelist in their own Amazon account.
- The migration also added `digital_product_files.personalization_tested` (`migration.sql:4-5`), a gate/indicator for the admin personalization test (`digital-products.service.ts:518`).

Entitlements are created automatically after payment: `createDownloadTokensForOrder` is invoked from `backend/src/payments/payments.service.ts:222, 290, 491, 663, 677` (default expiry 30 days, `digital-products.service.ts:241`). The order-confirmation email only says "Your download link(s) will arrive in a separate email shortly" (`backend/src/payments/order-email.service.ts:67-69`) — it does **not** push to a Kindle.

### 1.3 How a send works (`KindleService.sendToKindle`, `kindle.service.ts:226-391`)

1. Load the `DigitalDownload` + file + product + order (231-241); 404 if missing.
2. **Authorization:** `download.user_id !== userId` → 403 (248-250). Consequence: guest-checkout downloads (`user_id = null`) can never be sent to a Kindle; only logged-in owners can.
3. **Entitlement checks:** expired → 403 (253-255); `download_count >= max_downloads` → 403 (257-259).
4. **Resolve target address** (261-290): explicit `kindleEmail` (must pass `isKindleEmail`) → else `kindleDeviceId` owned by the user → else the user's default device → else 400.
5. **Format check:** only EPUB or PDF, else 400 (292-298).
6. Download bytes from the storage provider (301-303) — the ESM `StorageProvider` (private digital bucket, streamed through the backend).
7. **Personalize** if enabled (306-326): uses the logged-in user's decrypted first/last name (falls back to email), order number, purchase date. (Note: the plain download path resolves the name differently, from the order's `customer_name_enc` first — `digital-products.service.ts:384-399`.)
8. **Send** via `emailProvider.sendWithAttachment` (337-349): `to` = Kindle address, `from` = ISM `email.kindle_from` (334; falls back to the SMTP system-from inside the provider, `smtp-email.provider.ts:31,87`), `subject` = product title, one attachment `"<title>.<epub|pdf>"` with content type `application/epub+zip` or `application/pdf` (329-330, 335).
9. On provider failure: log + return `{success:false, message}` (351-360). **No exception, no retry, no counters touched.**
10. On success: `download_count += 1`, `kindle_send_count += 1`, `last_downloaded_at` (363-370) and device `last_used_at` (373-378). **A Kindle send consumes one of the download allowances** (default 5).

### 1.4 Transport, sender and approved-sender model

- Transport is **plain SMTP via nodemailer** (`smtp-email.provider.ts:2,33-38`), configured from ISM `email.smtp_*` keys. `EmailProviderType` also names `sendgrid|ses|mailgun` (`email.interface.ts:60`) but only `console` and `smtp` providers exist in `backend/src/email/`.
- **Amazon, not AECMS, is the gatekeeper.** Amazon only accepts documents from addresses on the customer's *Approved Personal Document E-mail List* (✅ READ, §3.7). The wizard therefore walks the customer to Amazon to (a) find the device address and (b) approve our sender address (`KindleWizard.tsx:417-480`, copy-to-clipboard of `storeKindleEmail` at 464-470).
- Amazon converts/ingests the file; AECMS does **no** format conversion and gets **no delivery receipt** — "success" means "the SMTP server accepted the message" (`kindle.service.ts:351`), not "it reached the device".

### 1.5 Limits, errors, abuse controls

| Topic | What the code does | Evidence |
|---|---|---|
| File size | **No check** in the digital-products code (searched for size/limit). The PRD says "Maximum 16 MB per file" (`docs/prd/11-digital-products-ebooks.md:18`) but nothing enforces it; Multer upload has no `limits` (`digital-products.controller.ts:64`). Effective ceilings: the SMTP provider's message cap and Amazon's cap of "a total size of 50 MB or less" per email (✅ READ, §3.7) | grep of `digital-products.{service,controller}.ts` |
| Retries | None. Failure returns `success:false` and the user must click again (`KindleWizard.tsx:304-313`) | `kindle.service.ts:351-360` |
| Idempotency | None — double-click sends twice and burns two downloads | `kindle.service.ts:363-370` |
| Rate limiting | None on `/kindle/*`. `@nestjs/throttler` is a dependency (`backend/package.json:50`) but is **not used anywhere in `backend/src`** (searched). The only effective limit is `max_downloads` per entitlement | — |
| Open-relay risk | Low today: recipient must end with `@kindle.com` / `@free.kindle.com` (DTO regex `kindle.dto.ts:17-19,48-50` **and** service check `kindle.service.ts:66,266`); attachment is only the caller's own purchased file; one send consumes a download. The wizard's own gate is weaker (`includes('@kindle')`, `KindleWizard.tsx:440`) but the server enforces the strict check | — |
| Address ownership | Not verified by AECMS (cannot be). A user could type someone else's `@kindle.com`; Amazon discards it unless our sender is on *that* account's approved list | — |
| PII | `kindle_email` stored plaintext (`schema.prisma:536`); not part of the FR-010 encrypted columns as far as the schema shows | — |
| Devices | CRUD is scoped by `user_id` on every query (`kindle.service.ts:79,128,147,178`); duplicate address per user rejected (86-88) | — |

### 1.6 UX

`KindleWizard.tsx` is a modal state machine (`WizardState`, 152-160): returning users with saved devices see `device-select` (183-190) and a 2-step flow; first-time users get 4 steps — **find your Kindle email → whitelist our email → name the device → confirm & send** (205-212, 417-560). Annotated Amazon screenshots load from `/kindle-guide/` and degrade gracefully (`frontend/public/kindle-guide/README.txt`). Opened from the customer's digital-downloads/library panels (`DigitalDownloadsPanel.tsx:199`, `DigitalLibraryPanel.tsx:194`). It posts `POST /kindle/devices` then `POST /kindle/send` (277-304) and shows success/error text (305-313).

### 1.7 Tests and docs

- `kindle.service.spec.ts`: device add/validate/duplicate/default (73-141), list/get/update/delete incl. default promotion (142-262), `sendToKindle` default device / explicit email / not-found / not-owner / expired / no-device / personalization (263-378). **Not covered:** download-limit exhaustion, non-epub/pdf format rejection, provider failure path, concurrency.
- PRD drift worth noting: PRD 11 declares `kindle_delivery_enabled` on `Product` (`docs/prd/11-digital-products-ebooks.md:34`) — **no such column exists** in `schema.prisma`. The Phase 14 report says the sender comes from `NEXT_PUBLIC_KINDLE_SENDER_EMAIL` (`PHASE_14_COMPLETION_REPORT.md:96`); the current code instead uses ISM `email.kindle_from` via `/setup/profile`.

### 1.8 What is reusable for other readers

Reusable almost as-is: entitlement (`DigitalDownload`) + ownership/expiry/limit checks, storage fetch, personalization, `EmailProvider.sendWithAttachment`, ISM-held sender address, the wizard shell. Kindle-specific today: `KindleDevice` naming, `isKindleEmail`/DTO regexes, the Amazon-specific wizard copy/screenshots, the `/kindle/*` routes.

---

## 2. First principles: what "delivery to an e-reader" means

**Definition.** Delivery = getting a file the device can open onto a device the customer controls. Three things must be true: **(1) format** the device can render, **(2) rights** — DRM/licence state the device accepts, **(3) a path** from our server to the device's storage, initiated by us, by the customer, or by a vendor service in between.

**What constrains it.** Vendors run walled gardens: the *only* programmatic push paths are the ones the vendor chose to expose, almost always **customer-authorized, account-bound** (an address the customer enables, a cloud folder the customer links, an account the customer logs in). A merchant cannot push to an arbitrary device — and that is also what protects us from being an abuse vector. DRM adds a second wall: Adobe DRM requires the device/app to be authorized to an Adobe ID; vendor DRMs are only for that vendor's own store.

| Class | Mechanism | Needs from the reader | Needs from us (merchant) | Typical friction |
|---|---|---|---|---|
| **(a) Email-to-device** | We email an attachment to a per-device/per-account address the vendor operates | Customer discovers their address; often must **approve our sender**; device online | SMTP sending, attachment ≤ vendor cap, SPF/DKIM-clean sender, per-customer address storage | One-time setup; no delivery receipt; size caps |
| **(b) Cloud-storage sync** | Device syncs a folder from Dropbox/Google Drive/OneDrive/WebDAV; we write the file into the customer's cloud | Customer links device to their cloud account | OAuth app with write access to *their* storage (token custody), file naming, quotas | Needs our OAuth app review/scopes; token = sensitive secret; folder conventions are vendor-defined |
| **(c) Vendor upload API / web uploader** | A vendor portal/app accepts uploads into the customer's cloud library | Customer account; sometimes a paid plan | *Only possible if the vendor offers a third-party API* — typically **no**; otherwise customer uploads manually | Manual step; vendor TOS |
| **(d) Direct download + sideload** | Customer downloads from us, then copies via USB/app/Share sheet (or Adobe Digital Editions) | Any device that can open the file | Authenticated, time-boxed, count-limited download (**already built**), good per-device instructions | Most friction; universally works; no vendor dependency |
| **(e) Store-catalog / DRM routes** | Distribute through a vendor storefront (B&N Press, Kobo Writing Life, Apple Books, Play Books) or sell Adobe-DRM `.acsm` licences | Customer buys/gets it *in that vendor's store*; or authorizes device with Adobe ID | Publisher accounts, vendor review, royalties/price rules; or an Adobe Content Server licence + licence server | Changes the business model (vendor owns the customer); no per-customer personalization; loses our direct sale |

---

## 3. Per-device feasibility (official sources)

Summary table first; details and quotes below. "Push for a third-party store" = *can AECMS itself get a file onto the customer's device without the customer manually moving it?*

| Reader | Official push/email/upload a third-party store can use? | Formats (official) | Limits (official) | Evidence |
|---|---|---|---|---|
| **Kindle** (baseline) | **Yes — email** to the customer's `@kindle.com` address; "Only approved email addresses can send files to your Kindle library" (Approved Personal Document E-mail List); also Send to Kindle web/app | PDF, DOC, DOCX, TXT, RTF, HTM, HTML, PNG, GIF, JPG, JPEG, BMP, EPUB | Up to **25 attachments** per email, from up to **15 approved addresses**, **total size 50 MB or less** | ✅ READ [Send to Kindle email](https://www.amazon.com/sendtokindle/email), ✅ READ [help G7NECT4B4ZWHQ8WV](https://www.amazon.com/gp/help/customer/display.html?nodeId=G7NECT4B4ZWHQ8WV); 🔶 [help G5WYD9SAF7PGXRNA](https://www.amazon.com/gp/help/customer/display.html?nodeId=G5WYD9SAF7PGXRNA), 🔶 [troubleshooting T48rsVm3gY7KeGkKUk](https://www.amazon.com/gp/help/customer/display.html?nodeId=T48rsVm3gY7KeGkKUk) |
| **B&N NOOK tablets** | **No merchant push found, but a customer-side cloud path is documented:** USB/MTP drag-and-drop, **and** "You can also transfer files to your NOOK using Dropbox or any other file-sharing app you have installed on your NOOK." No email route found | Not listed on the article (it mentions only PDF viewing via NOOK software, from the `NOOK/copy` folder) | None stated | ✅ [NOOK Tablet Devices – Sideloading Files](https://help.barnesandnoble.com/hc/en-us/articles/5601646565403-NOOK-Tablet-Devices-Sideloading-Files) (last updated 2026-05-15). That B&N currently sells NOOK tablets (e.g. NOOK Reading Tablet 8.7) is from the QA reviewer: ✅ READ (QA) [NOOK compare](https://www.barnesandnoble.com/collections/ebooks-nook/nook-compare) (page exceeded my fetch size limit); the article itself names no specific model |
| **B&N NOOK GlowLight e-readers** | **No merchant push found.** Documented: USB copy to "My Files", Adobe Digital Editions (+ Adobe DRM; GlowLight Plus authorizes the Adobe ID on the device). No email or cloud route documented | EPUB, PDF, PagePerfect, CBZ, PDB (sideload); Office files listed for personal library | None stated on pages read | ✅ [Transfer eBooks to NOOK Device](https://help.barnesandnoble.com/hc/en-us/articles/5400964191771-Transfer-eBooks-to-NOOK-Device), ✅ [Transfer eBooks with Adobe DRM](https://help.barnesandnoble.com/hc/en-us/articles/5445429982235-Transfer-eBooks-with-Adobe-DRM), ✅ [NOOK Library Content](https://help.barnesandnoble.com/hc/en-us/articles/5400853504283-NOOK-Library-Content), ✅ [GlowLight Plus Transfer Files](https://help.barnesandnoble.com/hc/en-us/articles/5586096491163-NOOK-GlowLight-Plus-Transfer-Files), ✅ [GlowLight transferring files](https://help.barnesandnoble.com/hc/en-us/articles/5599565083547-NOOK-GlowLight-Devices-Transferring-Files-from-Your-Computer) |
| **Kobo** | **Yes, two routes:** (1) **Send to Kobo** email address (requires a paid **Kobo Stack** subscription, per-user generated address, selected regions); (2) **Dropbox / Google Drive** sync into a "Rakuten Kobo" folder (select models) | EPUB/EPUB2/EPUB3, PDF, FlePub, MOBI, comics, text etc.; Stack accepts PDF, EPUB, LCP EPUB only; Adobe DRM + Social DRM | Stack: **200 MB/file**, 50 GB storage; Google Drive sync max **100 files**; Dropbox: none stated | ✅ [Dropbox](https://help.kobo.com/hc/en-us/articles/360033830114-Add-books-to-your-eReader-using-Dropbox), ✅ [Google Drive](https://help.kobo.com/hc/en-us/articles/15335985512983-Add-books-to-your-eReader-using-Google-Drive), ✅ [Kobo Cloud / Stack upload](https://help.kobo.com/hc/en-us/articles/42850160943511-Kobo-Cloud-upload-eBooks-and-documents-with-Kobo-Stack), ✅ [About Kobo Stack](https://help.kobo.com/hc/en-us/articles/38802863972503-About-Kobo-Stack-features-supported-devices-and-how-to-sign-up), ✅ [File formats](https://help.kobo.com/hc/en-us/articles/360017763713), ✅ [Adobe Digital Editions](https://help.kobo.com/hc/en-us/articles/360017814074) |
| **Apple Books** | **None found for a third-party store.** Customer-driven import (Mac: File > Import / drag-drop); iPhone Books opens **PDFs received in Mail**. EPUB open-from-Mail/Files on iPhone/iPad **not confirmed** from pages read | EPUB ("many"), PDF; ACSM/AZW/ODM not opened by Books | none stated | ✅ [Import on Mac](https://support.apple.com/guide/books/import-books-audiobooks-or-pdfs-ibkseed72068/mac), ✅ [Read PDFs on iPhone](https://support.apple.com/guide/iphone/read-pdfs-iphab2193d5/ios); EPUB-on-iOS ❌ UNVERIFIED; store distribution (Apple Books for Authors) 🔶 [Publish to Apple Books](https://authors.apple.com/epub-upload) |
| **Google Play Books** | **No third-party push/API found.** Customer uploads their own PDF/EPUB (Android "Open with"/Upload; **emailing the file to themselves** from Gmail and tapping the attachment). Publisher route exists separately (Partner Center) | EPUB, PDF (uploads); partner: `.epub`, `.pdf` | Personal upload limits **not stated** on the help page (old press: 1,000 files / 50→100 MB — ❌ UNVERIFIED); partner: <2 GB per file, PDFs not password-protected | ✅ [Upload PDF and EPUB](https://support.google.com/googleplay/answer/11012086), ✅ [Partner book file guidelines](https://support.google.com/books/partner/answer/3424254) |
| **PocketBook** | **Yes — email** via *Send-to-PocketBook*: device address "can only be in the @pbsync.com domain"; books auto-download on Wi-Fi. **Trusted-sender ("white list") model, similar to Amazon's approved list:** the registration address is on the list by default; mail from an unknown address triggers a message proposing to add the sender, and files arrive after the customer confirms | Verse Pro Color manual lists ACSM, AZW, AZW3, CBR, CBZ, CHM, DJVU, DOC, DOCX, EPUB, EPUB (DRM), FB2, FB2.ZIP, HTM, HTML, MOBI, PDF, PDF (DRM), PRC, RTF, TXT (lists differ per model) | Attachment size limit: **not found** | ✅ READ [Verse Pro Color manual](https://support.pocketbook-int.com/fw/634K3/u/6.10.2544/manual/User_Manual_Verse_Pro_Color_EN.pdf) (Send-to-PocketBook section, text extraction lines 1261-1354; format list lines 289-291 and 1360) |
| **Boox / Onyx** | **No email-to-device found.** Official: **cloud sync** (Dropbox, Google Drive, OneDrive, WebDAV), **BOOXDrop** over LAN, **send2boox / Push** web + app transfer, BOOX Assistant app. Android-based; Google Play on some models | Not enumerated on pages read | none stated | ✅ [Cloud storage](https://help.boox.com/fa5fa/48481/3c6d7), ✅ [Computer transfer](https://help.boox.com/fa5fa/48481/36dc4), ✅ [Phone transfer](https://help.boox.com/fa5fa/48481/0f020), ✅ [Apps](https://help.boox.com/fa5fa/af413/bc035). Whether our file can be pushed to a customer's Push account without their login: ❌ UNVERIFIED |
| **reMarkable** | **Not for inbound ebook delivery as far as found.** "Send by email" is documented as the tablet *exporting* to email (PDF/PNG/SVG, 25 MB). Imports are via apps/web/USB; no official inbound address found | Import: PDF, EPUB (DRM ebooks not supported) | Send-by-email 25 MB; USB/web upload 100 MB (as summarized) | 🔶 [Send by email](https://support.remarkable.com/s/article/Send-by-email), 🔶 [Importing and exporting](https://support.remarkable.com/s/article/Importing-and-exporting-files), 🔶 [File types](https://support.remarkable.com/s/article/Which-file-types-are-supported-on-reMarkable) — pages rendered only a JS shell when fetched; relying on search summaries ⇒ ❌ UNVERIFIED until re-read |
| **Adobe DRM (cross-reader)** | Licensing route: Adobe Content Server issues `.acsm` licences that Adobe Digital Editions / compatible readers redeem | EPUB, PDF | n/a | 🔶 [Adobe Content Server](https://www.adobe.com/uk/solutions/ebook/content-server/faq.html), 🔶 [ADE FAQ](https://www.adobe.com/uk/solutions/ebook/digital-editions/faq.html); current licensing terms/pricing ❌ UNVERIFIED |

### 3.1 Barnes & Noble NOOK — details (the one Clay asked about specifically)

NOOK is two product families with different documented paths. Both are covered below; the tablet article was added in the QA revision.

#### 3.1(a) NOOK tablets (customer-side cloud path documented)

✅ I read "NOOK Tablet Devices – Sideloading Files" (https://help.barnesandnoble.com/hc/en-us/articles/5601646565403-NOOK-Tablet-Devices-Sideloading-Files, "Last Updated: May 15, 2026"). Verbatim points:

- Definition: "Sideloading means transferring files from your personal computer to your NOOK over the USB cable."
- USB/MTP: connect the cable; swipe down and tap "USB for charging"; select "Transfer files (MTP)"; drag and drop files to the NOOK's storage in the computer's File Explorer; view them with the NOOK's File Manager app.
- PDFs: "You can view PDF documents using the NOOK software by copying the PDF file from your computer to the NOOK/copy folder location in internal storage."
- **Cloud / file-sharing:** "You can also transfer files to your NOOK using Dropbox or any other file-sharing app you have installed on your NOOK."

What this does and does not establish:

- It is a **customer-side pull**: the customer installs/opens a file-sharing app on the tablet and gets the file. The article does **not** say the tablet syncs a folder automatically, and it describes no email address, no account-linked push and no web upload. So it gives us a path where a file placed in the *customer's own* cloud storage is reachable from the tablet, but it is not a merchant push.
- The article names **no specific tablet model** and lists **no supported formats** (only PDF viewing is mentioned). Applying it to a particular current tablet (e.g. NOOK Reading Tablet 8.7) relies on the QA reviewer's read of B&N's compare page (https://www.barnesandnoble.com/collections/ebooks-nook/nook-compare), which was too large for my fetch tool (10 MB limit). Supported formats for tablets are ❌ UNVERIFIED from this article.
- It is *not* limited to a discontinued line: it was updated 2026-05-15 and B&N currently sells NOOK tablets (per QA). The earlier draft wrongly dismissed this Dropbox sentence as belonging to an older, discontinued device line; that was incorrect.

#### 3.1(b) NOOK GlowLight e-readers (USB / ADE / Adobe DRM)

What I read (✅), all `help.barnesandnoble.com`:

- *Transfer eBooks to NOOK Device* (updated 2026-05-28) names **only** these methods: Adobe Digital Editions on a computer (drag the book to the NOOK device icon), manual USB copy ("Your NOOK will appear as a new disk drive… Files go in the 'My Files' folder"), and library apps (Libby / 3M Cloud Library / OverDrive) downloading over Wi-Fi. It states "NOOK supports ePub, PagePerfect, CBZ, PDF, and PDB eBook formats for sideloading." **Cloud sync, email and Dropbox are not mentioned on that page.**
- *Transfer eBooks with Adobe DRM*: authorize the device in ADE ("Authorize Device…").
- *NOOK GlowLight Plus – Transfer Files* (updated 2025-01-07): the update "added support for Adobe DRM ePub and PDF files"; the device must be authorized **on the device** (Settings → Adobe DRM Settings → Add Adobe ID) and "does not appear as a connected device in Adobe Digital Editions."
- *NOOK Library Content* (updated 2026-05-28): "Personal files can include EPUB files, PDF files, and Microsoft Office files, such as Word, PowerPoint and Excel spreadsheets."
- A B&N help-center search for "email file" returned 175 results, none describing emailing documents to a NOOK (search snippets only; individual articles not opened).

#### 3.1(c) What I could not read (❌ UNVERIFIED)

The NOOK GlowLight 4 / 4 Plus user guide PDF (host unreachable), the legacy `/app/answers/detail/a_id/400` article (404), the NOOK-compare product page (over fetch size limit), and B&N Press's "Maximum File Size" article (403; a search summary says the *publisher* eBook limit is under 20 MB — 🔶, irrelevant to personal delivery). I also did not confirm whether B&N documents a NOOK *app* (phone/tablet) upload path.

#### 3.1(d) Summary for NOOK (as documented)

| Family | Documented | Not found |
|---|---|---|
| GlowLight e-readers | Class (d): USB to `My Files`, Adobe Digital Editions, Adobe DRM | email, cloud sync, web upload |
| Tablets | Class (d): USB/MTP; plus customer-side **cloud/file-sharing app (Dropbox or any installed app)** | email, account-linked push, automatic folder sync |

An email-to-NOOK path **may** still exist undocumented in pages I could not read; checking directly with B&N support is recorded as open question Q1.

### 3.2 Kobo

- **Send to Kobo (email):** a *personal* address "automatically generated and cannot be changed", shown as `yourname-XXXXXXXX@cloud.kobo.com`; requires **Kobo Stack** (a paid subscription "for bringing your own eBooks and documents", "not the same as Kobo Plus"), formats "PDF, EPUB, LCP EPUB only", **200 MB per file**, 50 GB storage, listed countries incl. US/CA/GB/AU/FR/MX/BR/AR; devices: Libra Colour, Clara Colour, Clara BW (software 6.0+) plus iOS/Android apps. Whether our sender must be approved/registered is **not stated** on the pages read. *(kobo.com/stack itself returned 403 — pricing/trial UNVERIFIED.)*
- **Dropbox:** link at `kobo.com/dropbox` with a code from the device; files go in `Apps > Rakuten Kobo`; models: Forma, Sage, Elipsa, Elipsa 2E, Libra Colour (Clara Colour/BW with active Stack); software ≥ 4.18; free Dropbox accounts limit linked devices to 3 (Kobo account doesn't count).
- **Google Drive:** same pattern at `kobo.com/googledrive`, software ≥ 4.37, **max 100 files** synced.
- **Adobe DRM:** "Your eReader supports Adobe DRM and Social DRM"; `.acsm` opened in ADE and authorized over USB; the ADE sign-in is changing (ByteBooks ID).
- **Third-party push API:** none found (❌ UNVERIFIED). Kobo Writing Life is a *publishing* portal (`/360017771754`), and aggregators deliver on the publisher's behalf — a catalogue route, not per-customer delivery.
- Note a model-list discrepancy between the Dropbox and Stack pages; any Kobo channel needs a per-model capability matrix.

### 3.3 Apple Books / Google Play Books

Both are **customer-initiated** on the personal-file side. Apple: import on Mac; iPhone documents PDFs from Mail; EPUB handling on iOS not confirmed from pages read. Google: officially documents emailing the file to yourself and tapping the attachment — meaning *"we email the customer the EPUB and they tap it"* is a **supported customer action** on Android, even though there is no merchant API. Store-catalog distribution (Apple Books for Authors; Google Partner Center) is a separate publisher route (class e).

### 3.4 PocketBook

✅ READ: the official PocketBook *Verse Pro Color* user manual (model PB634K3; https://support.pocketbook-int.com/fw/634K3/u/6.10.2544/manual/User_Manual_Verse_Pro_Color_EN.pdf), Send-to-PocketBook section (lines 1261-1354 of the text extraction), states under "The list of trusted senders":

> "Documents can be downloaded on the Device, if they are sent from the address, contained in the 'white list' (a list of the trusted senders). The address, specified at registration, is contained in the list by default. If the mail is sent to your Device from the unknown address, you will receive the letter with a proposal to add a sender to the 'white list'. After your confirmation you will receive files from the added address to your Device. Thus, spam won't get on the Device."

Also from the same section (✅ READ), under "How to start using": the customer registers from the on-device Send-to-PocketBook application (Applications, or Settings > Accounts and synchronization), enters "your contact email address and password", and follows the emailed activation link to "receive the email address of your Device (for example, username@pbsync.com)". The NOTE states: "The contact email address is used only for the authorization of the application, and the service address of the Device username@pbsync.com is used for sending books to it… The email address of your Device can only be in the @pbsync.com domain." Under "How to get files": sent files "will be automatically downloaded to the download folder in the Device Library, when the internet connection is on" (default folder `SendToPb`; manual refresh via Settings > Accounts and synchronization > Send-to-PocketBook > Receive files now). The Wi-Fi connection must be on for registration. Format list in the same manual (lines 289-291, 1360): ACSM, AZW, AZW3, CBR, CBZ, CHM, DJVU, DOC, DOCX, EPUB, EPUB (DRM), FB2, FB2.ZIP, HTM, HTML, MOBI, PDF, PDF (DRM), PRC, RTF, TXT — lists differ for other PocketBook models.

*Source note:* an earlier version of this draft relied on the QA reviewer's quote because my own fetch of this URL returned only a cover file. The reviewer then supplied the PDF and a text extraction, and I read the section directly; the quote above matches it.

**What this means for AECMS:** the model matches Kindle's approved-sender list in spirit, with one difference — an unknown sender is *not* silently dropped: the customer receives an email proposing to add the sender and files flow after they confirm. A first send from AECMS may therefore be held until the customer confirms, and the delivery UI should say so. **Attachment size cap: not stated anywhere in the manual** (the text extraction has no size limit in the Send-to-PocketBook section). The manual calls the address "the email address of your Device" (issued when the device registers), but it does not say whether one account can hold several devices or whether a customer with several PocketBooks has several addresses → Q4.

### 3.5 Boox / Onyx

Strong customer-side sync (cloud services incl. WebDAV; Push/BOOXDrop) but no documented email-in. Because it is Android with optional Google Play, a customer may also read via the Kindle/Kobo/Play Books apps (unverified for these apps — ❌).

### 3.6 reMarkable

Not primarily an ebook store reader; "Send by email" is outbound (🔶). Listed for completeness; low priority.

### 3.7 Amazon (Kindle) — official facts and caveat

**Source note:** my own fetches of every Amazon help URL returned **503**, so the QA reviewer saved local copies of two pages and I read those directly (they are the Amazon pages as served to QA). The other Amazon URLs I never read stay 🔶.

- ✅ READ https://www.amazon.com/sendtokindle/email (saved HTML) — "Supported File Types: PDF, DOC, DOCX, TXT, RTF, HTM, HTML, PNG, GIF, JPG, JPEG, BMP, EPUB"; "Only approved email addresses can send files to your Kindle library. Before sending, make sure the account you'll use is on your **Approved Personal Document E-mail List** in your **Personal Document Settings.**"; "Send your file as an attachment to your Send to Kindle email address. You don't need to include a subject line."
- ✅ READ https://www.amazon.com/gp/help/customer/display.html?nodeId=G7NECT4B4ZWHQ8WV (saved HTML, "Learn How to Use Your Send to Kindle Email Address") — "Send up to 25 attachments in one email."; "Send to your Send to Kindle email from up to 15 approved email addresses."; "Send a total size of 50 MB or less. Compress your documents into a ZIP file to send more than 50 MB. The conversion service automatically opens the ZIP files and converts them to the Kindle format."; delivery requirements: "Add the sender's email address to your Approved Personal Document Email List on the Manage Your Content and Devices page", "Verify that the document is a supported file type", "Attach the document to your email", and "Be sure that your device is connected to the internet. The delivery for your documents will be attempted for up to 60 days." (Amazon itself retries delivery for up to 60 days — relevant because AECMS has no delivery receipt or retry of its own, §1.5.)

**The 50 MB wording, resolved:** on the two pages read, the limit is a **total** per email ("a total size of 50 MB or less"), not per attachment. A search summary of a *third* Amazon page (the troubleshooting page, nodeId `T48rsVm3gY7KeGkKUk`) worded it as each attachment under 50 MB; I never read that page, so that variant stays 🔶. My earlier "25 files / 15 recipients" note was wrong: the pages say **25 attachments per email** and **up to 15 approved email addresses** (approved *senders*), not recipients. For AECMS the safe, wording-independent rule is: keep the **whole message** (attachment plus MIME overhead — base64 inflates by ~33%) under 50 MB, which also satisfies the stricter per-attachment reading. MOBI/AZW are not in the READ list; any mention of them came from an unread page (🔶).

---

## 4. Design options for AECMS

*These are alternatives, not a recommendation. They are not mutually exclusive and can be combined in any way Clay prefers. All schema changes must be additive per the Live Deployment Policy in `CLAUDE.md`.*

### Option A — Generic "Send to my e-reader" with pluggable channels

**Idea.** Generalize today's Kindle path into a `DeliveryChannel` abstraction: each channel knows how to validate a target, deliver a file, and describe its setup steps.

- **Email-attachment channels** reuse `EmailProvider.sendWithAttachment` as-is: *Kindle* (existing), *PocketBook* (`@pbsync.com`), *Send to Kobo* (`@cloud.kobo.com`, requires the customer's Kobo Stack). Differences per channel: address-domain allow-list (replacing `isKindleEmail` with a per-channel matcher), sender address (`email.kindle_from` → `email.ereader_from` or per-channel), allowed formats, max bytes (enforced up-front — which also fixes today's missing size check), setup-wizard content.
- A reader with no documented push route (e.g. NOOK GlowLight e-readers and NOOK tablets — only customer-side routes are documented) would have no email channel; whether such readers fall back to a download/instructions experience (Option C) is a choice for Clay, not assumed here.

**Reuses.** Entitlement, ownership/expiry/limits, storage fetch, personalization, SMTP provider, wizard shell.

**Data-model sketch (additive).**
- Add `channel String @default('kindle')` and optional `vendor_meta Json?` to `kindle_devices` (or create `reader_devices` and backfill). Keep `KindleDevice`/`/kindle/*` working during transition (stable-API rule), and add `/delivery/*` routes.
- New `delivery_attempts` table (`download_id`, `channel`, `status`, `attempts`, `error`, timestamps) to support retries, idempotency keys and an audit trail; replace `kindle_send_count` with per-channel counts later (do not drop the column in the same deploy).
- Per-channel sender/size settings as ISM keys (`email.pocketbook_from`, etc.; treat names as a stable API).

**UX.** Wizard becomes "Choose your reader" → channel-specific 2–4 step flow (device address, approve sender if needed, confirm). Screenshots per vendor.

**Security / abuse.** Per-channel recipient domain allow-list (the existing control that prevents open relay); activate `@nestjs/throttler` (already installed, unused) on send routes; idempotency key to stop double-sends; `max_downloads` stays the hard cap; one sender address per channel with SPF/DKIM aligned; encrypt stored device addresses (FR-010 pattern) since they are customer identifiers. Address ownership is *not* verifiable by us, only by the vendor's approval step — same as today.

**Effort.** Medium–large: ~4–6 days for abstraction + PocketBook + Kobo email channels + tests; +1–2 days per vendor wizard content. Kobo email is only useful to customers who pay for Stack.

**PocketBook channel notes (from the Verse Pro Color manual, ✅ READ, §3.4).**
- Recipient allow-list: device address "can only be in the @pbsync.com domain" — a clean per-channel domain matcher, analogous to `isKindleEmail`.
- Sender approval: PocketBook has a **trusted-sender ("white list")** model. The customer's registration address is trusted by default; mail from an unknown address makes PocketBook email the customer "a proposal to add a sender"; files arrive after they confirm. So, like Kindle, the wizard needs a "trust our sender" step, but the confirmation happens by replying to a PocketBook email rather than in an Amazon account page.
- Suggested wizard shape (still a design sketch): (1) customer enters their `@pbsync.com` address (found in the on-device Send-to-PocketBook app); (2) we tell them our sender address and that if they have not trusted it, PocketBook will email them a confirmation request — after confirming, the file is delivered (the first send may be held until then); (3) confirm and send; (4) result copy that sets the expectation "your reader downloads it next time it is on Wi-Fi".
- Delivery: the manual says received files land in the `SendToPb` folder on the device (auto-download, or manual "Receive files now").
- Size cap: not stated in the manual's Send-to-PocketBook section — would need a conservative internal limit and a hands-on test.

**Open questions.** Does Send-to-Kobo require sender approval (not stated on pages read)? Is the Stack requirement acceptable? Per-channel sender addresses or one shared one? For PocketBook: is the address per-device or per-account, and what is the attachment cap?

### Option B — Cloud-folder push (Kobo/Boox via Dropbox or Google Drive)

**Idea.** Customer links their Dropbox/Google Drive to AECMS (OAuth); on purchase or on demand AECMS writes the file into the folder their reader syncs.

**NOOK tablets (new in the QA revision).** B&N documents that a NOOK tablet can transfer files "using Dropbox or any other file-sharing app you have installed on your NOOK" (§3.1(a)). That makes a **customer-side** cloud path real for NOOK tablets: if AECMS wrote the purchased file into the customer's own Dropbox/Drive, the customer could fetch it on the tablet with that app. Caveats: (1) the article describes a manual transfer through an installed app, **not** automatic sync, so delivery still needs customer action on the device; (2) it does not say which formats the tablet opens or which file-sharing apps work; (3) it names no tablet model; (4) the same token-custody and OAuth costs below apply, and AECMS would be writing into an arbitrary customer-chosen folder (no vendor-defined sync folder as with Kobo). It does **not** apply to GlowLight e-readers, whose documented routes are USB/ADE only.

**Feasibility concerns.** Kobo syncs the **`Apps/Rakuten Kobo`** folder (✅ Dropbox page; Google Drive uses a "Rakuten Kobo" folder). A third-party Dropbox app normally gets its *own* app folder; writing into Kobo's folder would require a **full-Dropbox** scope (broader than most reviewers like) — **UNVERIFIED** whether Dropbox policy/approval would permit that for a small shop. Boox cloud sync lets the customer choose the synced folder, which is easier. Google Drive: a drive-wide or picker-scoped permission model — also needs verification.

**Data model.** `cloud_links` (`user_id`, `provider`, encrypted refresh token via EncryptionService, `folder_path`, `status`), plus `delivery_attempts` from Option A.

**UX.** "Connect Dropbox" once; then one-click "Deliver to my reader" with a note that the reader syncs on Wi-Fi.

**Security.** We would hold long-lived tokens granting write (and possibly read) access to a customer's personal cloud — a significant liability; encrypt at rest, minimal scope, revoke-on-delete, privacy-policy update, possible OAuth app verification. Token theft = access to customers' storage. File-name collisions/overwrites inside their folder.

**Effort.** Large: ~6–10 days per provider including OAuth consent screens, token refresh, error handling, review/verification lead time (calendar time may dominate).

**Open questions.** Is the audience big enough on Kobo/Boox to justify holding customer cloud tokens? Is a read-nothing/write-only scope possible for Kobo's folder?

### Option C — Reader-agnostic "Get it on your device" (signed link + per-reader instructions)

**Idea.** Don't push; make the *pull* excellent. A single "Get on my e-reader" experience that offers: the existing authenticated download (tokenized, count-limited, expiring — `digital-products.controller.ts:171-195`), an optional **short-lived signed one-time link / QR code** to open on the device or phone browser, and a **per-reader instruction page** (NOOK GlowLight: USB copy to `My Files` or ADE/Adobe DRM; NOOK tablets: USB/MTP, **or open the download link / Dropbox / any file-sharing app installed on the tablet** (per B&N's tablet article — whether the tablet's browser can download directly is not stated there, so instructions should lead with the documented methods); Kobo: USB/Dropbox/Stack; Apple Books: Share → Books; Google Play Books: email-to-self; Boox: Push/BOOXDrop; PocketBook: Send-to-PocketBook if enabled).

**Reuses.** The entire existing download path and personalization; this is mostly content + a small token endpoint.

**Data model.** Minimal: optionally `short_links` (random id → `download_id`, `expires_at`, `used_at`) so links shared outside the order page are one-time and short (e.g. 15 minutes). Or none at all (reuse `download_token`).

**UX.** "Choose your reader" picker → shows the right steps; for phone-based readers (Apple/Google) a single "Open in Books/Play Books" experience.

**Security / abuse.** Link sharing is the risk: mitigate with short TTL, single use, binding to the logged-in user (or, for guests, to the order email), and the existing `max_downloads`; no outbound email, so no open-relay surface and no sender reputation to manage. Messaging note: for NOOK GlowLight e-readers the documented methods are USB/ADE, and for NOOK tablets USB/MTP plus a file-sharing app — so this option can describe an official route for both NOOK families.

**Effort.** Small–medium: ~1–3 days (instruction pages are the bulk); lowest risk.

### Option D — Store-catalog / DRM distribution (ACSM / vendor storefronts)

**Idea.** Instead of delivering our own sale, (i) list the title on B&N Press / Kobo Writing Life / Apple Books / Google Play Books and let those stores deliver to *their* customers, and/or (ii) sell Adobe-DRM EPUB/PDF via an Adobe Content Server so the customer redeems an `.acsm` licence in ADE or on an Adobe-DRM-capable reader (Kobo and NOOK both document Adobe DRM support — ✅ above).

**Trade-offs.** (i) is a distribution/marketing decision, not delivery from AECMS: the vendor owns checkout, price rules, royalties and customer relationship; no per-buyer personalization; separate file specs (B&N Press ePub guide, 🔶 <20 MB per a search summary). (ii) needs an Adobe Content Server licence and a licence server — Adobe's current licensing/pricing terms could **not** be verified (❌); it adds DRM friction for customers, contradicts the "no vendor lock-in / personalized watermarking" ethos of PRD 11, and significantly increases ops. LCP (Readium) EPUBs are accepted by Kobo Stack (✅) but merchant-side licensing for LCP is **UNVERIFIED**.

**Effort.** Option D(i): mostly manual/admin workflow, small code. D(ii): very large and recurring cost; likely out of scope for a "personal CMS for low-traffic sites".

### Comparison

| | A: Channels (email) | B: Cloud push | C: Pull + instructions | D: Store/DRM |
|---|---|---|---|---|
| NOOK GlowLight e-readers | ❌ (no email route documented) | ❌ (no cloud route documented) | ✅ (USB/ADE) | ✅ via B&N Press/ADE-DRM (very different model) |
| NOOK tablets | ❌ (no email route found) | 🔶 customer-side only: file in customer's Dropbox/file-sharing app, pulled manually on the tablet | ✅ (USB/MTP, Dropbox/file-sharing app) | ✅ via B&N Press (very different model) |
| Kobo | ✅ email (Stack only) | ✅ (folder-scope risk) | ✅ | ✅ |
| PocketBook | ✅ (details open) | — | ✅ | — |
| Boox | — | ✅ | ✅ (Push/BOOXDrop is customer-side) | — |
| Apple / Google | — | — | ✅ (share/email-to-self) | ✅ storefronts |
| Reuses Kindle code | high | low | high (download path) | none |
| New abuse surface | email (domain allow-list) | customer cloud tokens | link sharing | n/a |
| Effort | M–L | L | S–M | L–XL / manual |

---

## 5. Open questions for Clay

**Resolution status after Boss's decisions (2026-12-23).** The questions below are kept as originally asked; this table records what is now settled. Remaining decisions are in "Design & Implementation Guide → Open questions for Boss".

| # | Status | Resolution |
|---|---|---|
| 1 Nook | Resolved | Option C gives both NOOK families their own instruction screen (GlowLight: USB/ADE; tablet: USB/MTP or file-sharing/link). No email/cloud push is built. |
| 2 Audience | Moot | Option C covers all readers with one picker; no per-vendor channel is built, so audience size no longer gates the work. |
| 3 Kobo Stack | Moot | Send-to-Kobo (Option A) not chosen. |
| 4 PocketBook | Moot | No PocketBook email channel; instructions only. |
| 5 Cloud tokens | Resolved — no | Option B not chosen; no customer cloud tokens held. |
| 6 Adobe DRM | Resolved — no | Option D not chosen. |
| 7 Guests | Resolved | **No guests for digital**: forced membership. Guests cannot buy ebooks, so they never reach Kindle/device delivery. |
| 8 Sender address | Moot | No new email channels; the existing ISM `email.kindle_from` stays. |
| 9 Quota semantics | Resolved | Device downloads (and Kindle sends) **count against `max_downloads`**. Whether to change the default 5 is a new open question (plan Q2). |
| 10 Housekeeping | Resolved — yes | Folded in as Phase 2 (and Phase 3 for the related side bugs). |

1. **Nook:** Which NOOK products do your readers actually own — GlowLight e-readers, tablets, or both? Should we ask B&N support (or a NOOK owner) whether any email-to-NOOK or automatic cloud path exists (none found in the official pages read), and which file formats NOOK tablets open? For tablets, is a customer-side Dropbox/file-sharing path (manual pull on the tablet) worth supporting beyond giving instructions?
2. **Audience:** Which readers do your customers actually use? (Any analytics/surveys?) That decides whether per-vendor channels are worth building.
3. **Kobo Stack:** Is it acceptable that Send-to-Kobo only works for customers with a paid Stack subscription (and only in some countries)?
4. **PocketBook:** The manual says senders must be on a trusted-sender ("white list") list and that an unknown sender triggers a confirmation email to the customer. Are you comfortable with a first delivery being held until the customer confirms (and with wizard copy explaining it)? The manual states no attachment size cap and does not say whether the `@pbsync.com` address is per-device or per-account — worth a hands-on test.
5. **Cloud tokens (Option B):** Are you comfortable holding customers' Dropbox/Drive tokens (privacy policy, liability)?
6. **Adobe DRM (Option D):** Is any DRM acceptable given the personalization/no-lock-in goals?
7. **Guests:** Today guest purchases cannot use Send to Kindle (`kindle.service.ts:248-250`). Should guest orders (email-verified) be allowed to push, or stay download-only?
8. **Sender address:** one shared sender address for all email channels or one per vendor?
9. **Quota semantics:** should an email push keep consuming a download (current behaviour) or have its own allowance (e.g. 3 sends per entitlement)?
10. **Housekeeping we found along the way (independent of this FR):** enforce a real file-size limit (PRD says 16 MB; nothing enforces it), add rate limiting to `/kindle/send`, add idempotency/retry, encrypt `kindle_email`, and fix PRD/Phase-14 drift (`kindle_delivery_enabled`, `NEXT_PUBLIC_KINDLE_SENDER_EMAIL`). Want these folded into the first implementation phase?

---

## 6. Verification gaps (re-check before building)

- Amazon help pages: the Send to Kindle email page and help page G7NECT4B4ZWHQ8WV are ✅ READ (QA-supplied saved copies). The other Amazon pages (G5WYD9SAF7PGXRNA, troubleshooting T48rsVm3gY7KeGkKUk) are still 🔶 and were never read; re-check the troubleshooting page's "each attachment" wording against the "total size" wording before changing limits in code. Amazon's own pages mention "Personal Document Settings" (email page) and "Manage Your Content and Devices" (help page) for the approved list — confirm the current Amazon UI path before updating wizard copy/screenshots.
- PocketBook Send-to-PocketBook: trusted-sender behaviour, the `@pbsync.com` rule, registration steps and format list are ✅ READ in the Verse Pro Color manual. **No attachment size cap is stated** in that section; whether one account can hold several device addresses is not stated; format lists differ per model; the behaviour of other firmware versions/models was not checked.
- B&N NOOK tablets: the sideloading article is ✅ read, but it names no tablet model and lists no formats; the "B&N currently sells NOOK tablets" claim rests on the QA reviewer's read of the compare page (✅ READ (QA) — too large for my fetch; I have not read it myself). NOOK app (phone/tablet) upload paths not checked.
- reMarkable support pages rendered as a JS shell — inbound delivery not verified.
- Adobe pages (403) — merchant licensing/pricing for ACS4 not verified.
- B&N: GlowLight 4/4 Plus guide unreachable; B&N Press help (403); no email-to-NOOK page found in the help-center search for "email" (account/membership email only) — absence, not proof.
- Apple: EPUB opening on iPhone/iPad not confirmed from official pages read.
- Kobo: `kobo.com/stack` (403) — pricing/trial unknown; any third-party push API not found.
- Boox: whether Kindle/Kobo/Play Books apps run on Boox models not confirmed from official pages read.

---

## Design & Implementation Guide

*The chosen plan (Boss, 2026-12-23). The research in §1–§4 and "Guest purchaser access" below is kept as the evidence base. Paths are relative to `backend/src/` unless prefixed `frontend/`. Line numbers are from `main` @ cf12aaf as read during the QA passes and **will drift** — re-check before editing. Nothing here has been built or run.*

### Overview

> **REVISION 2026-12-23 (Boss/Clay, later the same day): permanent member library with unlimited downloads.** This **supersedes** the earlier expiry / `max_downloads` / renewal parts of this plan ("keep 5 downloads", the P3 self-renewal cap, device downloads counting against `max_downloads`, atomic `download_count`). Phase 1 (members-only checkout) is unchanged; the **current** plan is: Phase 1 members-only checkout → Phase 2 permanent member library (entitlements, per-download log, daily rate limit, anomaly report, optional per-product cap, backfill) → Phase 3 Kindle housekeeping → Phase 4 remaining fixes → Phase 5 Option C. Sections headed "Archived" are the earlier plan, kept for history.

*Original four-scope overview (partly superseded):* four scopes, shipped as four sequential deploys:

1. **Members-only digital checkout** — no guest checkout for any cart containing a digital product. Guests may still *add* digital items to the cart; the gate is at checkout (sign in / register), and the cart survives login via the existing cart merge. Removes every guest-purchaser dead end found in the QA trace (no guest downloads, no guest Kindle, orphaned orders) for digital goods rather than fixing them one by one.
2. **Kindle housekeeping** — the five defects found in §1.5 (no 16 MB enforcement, no rate limit, no retry/idempotency, plaintext `kindle_email`, PRD drift). Done *before* Option C so that C inherits the shared download/atomic-count code and the throttler setup.
3. **Side bugs from the guest QA** — the unsent "separate email", the customer "Request renewal" button, the `orders/number` guest check, the `guest_purchaseable` default mismatch, order-UUID PII exposure (now physical-only).
4. **Option C** — "Send to my e-reader" picker. Kindle opens the existing wizard **unchanged**; every other reader gets a per-reader instruction screen (content from §3); an optional ~15-minute **one-time link / QR** lets the customer fetch the file in the e-reader's or phone's browser. Device downloads count against `max_downloads`.

Out of scope (explicitly not chosen): pluggable email channels (Option A), cloud-folder push (Option B), store/DRM distribution (Option D), and the guest options G1–G3. No new outbound e-reader email channel is added, so there is no new sender-reputation or open-relay surface beyond the existing Kindle send.

### Phase 1 — Members-only digital checkout

**Policy rule (single source of truth).** *Any order whose items include a product with `product_type === 'digital'` requires an authenticated user, regardless of that product's `guest_purchaseable`, the guest role's `purchase.digital` capability, or the payment method.* Implement once as a small helper (e.g. `orders/digital-account-policy.ts`: `orderRequiresAccount(items)`) and call it from every place below so the rule cannot drift between paths.

#### 1a. Backend gates

| Where (current code) | Change |
|---|---|
| `orders/orders.service.ts:90-103` (`createFromCart`, guest branch) | For a guest (`!userId`) with `hasDigital` (`:86`): reject with `ForbiddenException` ("An account is required to purchase digital products") **before** the capability checks. This also covers mixed physical+digital carts. Keep the physical/service guest rules as they are. The existing `purchase.digital` guest-capability check at `:98-100` becomes unreachable for guests — remove it or leave a comment; do **not** remove the capability from the role model (the capability test that fails on unreferenced capabilities, and live Role Manager data, are unaffected by leaving it). |
| `payments/payments.service.ts:92-110` (`createPaymentIntent`) | This is the single entry point for **both** Stripe Checkout sessions (`providers/stripe.provider.ts:67-113`) and PayPal orders (`providers/paypal.provider.ts:78-151`). The current query is `include: { items: true }` (`:96`), which has no product type; change to include `product: { select: { product_type: true } }`, then after the existing ownership check (`:103-106`) reject when `!order.user_id && orderRequiresAccount(order.items)`. Authenticated callers are unaffected. |
| `payments/payments.service.ts:272-276` (`completeFreeOrder`) | Already enforces login for free digital (`UnauthorizedException`, status 401). Switch it to the shared helper and keep its behaviour (or align the status code with the new 403 — pick one and test it; the frontend gate is the primary UX either way). |
| `payments/payments.service.ts:187-237` (`capturePayPalPayment`) and webhook `:455-501` | **Deliberately not gated.** These only settle a payment the buyer already approved/made; gating them would strand money for an order that was created before the deploy. After this phase no new guest digital order can be created, so these paths only ever see pre-deploy in-flight guest orders. (Trivial to gate later if Boss prefers; see Open Question 2.) |
| `orders/orders.service.ts:164-169` | Optional defence in depth: when `user_id` is null and the cart has digital items the earlier gate has already thrown; no extra change needed. Keep `email: userEmail ?? dto.guest_email ?? ''` as is. |

**Edge — expired session at checkout.** `POST /orders` and the payment endpoints use `OptionalJwtAuthGuard` (`orders.controller.ts:35`, `payments.controller.ts:42`), which treats an expired access token as "no user". A logged-in buyer whose token has just expired will therefore hit the new 403 as if they were a guest. The checkout page should treat that specific 403 as "your session expired — sign in again" and keep the cart (the cart is keyed by the session id header, `frontend/lib/api.ts:69-74`). (Existing behaviour for physical items is unchanged.)

#### 1b. Force `guest_purchaseable = false` for digital products

- **Service (authoritative, so MCP/API/script paths are covered too):** in `products/products.service.ts` — `create` (`:100`, currently `dto.guest_purchaseable ?? false`) set `false` whenever `(dto.product_type ?? 'physical') === 'digital'`; `update` (`:463`, passes `dto.guest_purchaseable` straight through; effective type is already computed at `:432`) force `false` when the effective type is `digital`, including when the type is *changed* to digital in the same or an earlier edit. Ignore (do not error on) a conflicting submitted value so older clients keep working. Because the rule above makes the flag irrelevant for digital at checkout, this is belt-and-braces and keeps the stored data honest.
- **Admin form:** `frontend/components/admin/ProductForm.tsx:103` currently defaults a new product to `true` ("Open — guests may purchase"); the "Purchase Access" select is at `:355-362` and the value is posted on create/update (`:177`, `:201`, `:211`). When `product_type === 'digital'`: set the value to `false`, disable the select, and show helper text ("Digital products require a signed-in account"). Switching the type back to physical/service re-enables it (leave the value `false`; owner can reopen). Watch `product_type` with an effect so toggling the type updates the field.
- **Existing data (additive, no schema change):** one-off normalisation `UPDATE products SET guest_purchaseable = false WHERE product_type = 'digital'` (check the real table name via `@@map` in `prisma/schema.prisma` before writing it — Phase 24 had table-name bugs). Ship as a data migration or a script under `backend/scripts/` alongside the other one-offs. Safe against the Live Deployment Policy (data-only, idempotent, code already treats digital as members-only).
- The schema default (`prisma/schema.prisma:420`, `@default(false)`) and DTO default (`create-product.dto.ts:92`) stay as they are.

#### 1c. Cart — recommendation: **allow adding, gate at checkout**

`cart/cart.service.ts:108-110` rejects a guest adding a product whose `guest_purchaseable` is false. With digital now forced to `false` this would make guests unable to add ebooks at all. **Recommendation (matching Boss's/our side's lean): allow guests to add digital products and gate at checkout**, because (a) the guest cart merges into the account cart on login and **preserves digital items** (`cart/cart.service.ts:329-338`, `frontend/contexts/AuthContext.tsx:68-76`), so "add → sign in → pay" works; (b) rejecting at add-to-cart shows a hard error on the product page and loses the buyer's momentum at the earliest point; (c) browsing and building a cart is harmless — nothing is charged or issued. Implementation: change the guard at `:108` to `if (!userId && !product.guest_purchaseable && product.product_type !== 'digital')`. I do not disagree with the lean; the only argument for rejecting at add-time is clarity for a shop with *only* ebooks — which can be served by a message on the product page ("Sign in to buy") rather than a hard error.

Frontend copy only: `frontend/app/(site)/shop/[slug]/ProductPageClient.tsx` (add-to-cart at `:49-54`, button `:214-226`) — for guests on a digital product, show a small note ("A free account is required to buy and download ebooks"); `frontend/app/(site)/cart/CartPageClient.tsx:224-226` currently says "Sign in for faster checkout" — for carts with digital items make it "Sign in or create an account to check out" and route the checkout button to login/register with `?redirect=/checkout`.

#### 1d. Checkout UI

- `frontend/app/(site)/checkout/CheckoutPageClient.tsx`: `hasDigital` already exists (`:77`) and a sign-in/register panel already exists for *free* digital carts (`:550-560`, buttons use `/auth/login?redirect=/checkout` and `/auth/register?redirect=/checkout`). Generalise the condition from `isFreeCart && hasDigital && !isAuthenticated` to `hasDigital && !isAuthenticated`, so paid digital carts (and mixed carts) show the gate **instead of** the contact form and payment buttons (guest email/name fields at `:417`, `:567`, `:622` are not needed for digital any more). Update the panel copy to cover paid carts and mention that the account is where downloads live ("…so you can download your purchases any time from your account").
- The `guest_email` plumbing (`:217`, `:251`, `:307`) stays for physical/service guest orders.
- **Friction to expect (not fixable here):** new accounts must verify their email before they can log in (`auth/auth.service.ts:127`, `:158-160`), so a first-time buyer leaves checkout to click an email link and then signs in. The guest cart is keyed by a browser session id and is only merged after login **in the same browser** (`AuthContext.tsx:57-76`); if the buyer opens the verification link on a different device/browser (e.g. phone), the cart will not follow. Mitigation in this phase: copy on the register-success screen and verification email ("open the link in this same browser to keep your cart"), and a friendly empty-cart state. UNVERIFIED (not traced): whether the login page honours `?redirect=` after register→verify→login, and whether OAuth sign-up (Google/Apple per the project summary) marks `email_verified` and could offer a one-click path — check both; if OAuth is verified-on-arrival it should be offered first in the gate.

#### 1e. Existing guest digital orders (orphans)

After this phase no *new* guest digital order can be created, but any that exist today have `orders.user_id = null` and `digital_downloads.user_id = null` (`digital-products/digital-products.service.ts:274-282`), invisible to `GET /orders/my` and `my-downloads`. Count is **unknown — do not guess; check before deciding**:

- Read-only check (run by a human against the live DB or a throwaway script; this plan does not run it): orders where `user_id IS NULL` and some `order_items.product_id` belongs to a product with `product_type = 'digital'` and `status IN ('processing','completed')`; and `digital_downloads WHERE user_id IS NULL`. In Prisma terms: `order.findMany({ where: { user_id: null, items: { some: { product: { product_type: 'digital' } } } } })`. Also a pre-existing guest order may include physical lines — report those separately.
- **Handling (one-off, not a product feature):** a script under `backend/scripts/` that lists them (id, order number, email, date, token status) for the owner. For each, either (a) the owner handles by hand when the customer asks — an admin can mint fresh tokens with the existing staff endpoint (`digital-products.controller.ts:127-136`; note it creates *additional* `DigitalDownload` rows rather than reusing old ones), or (b) if Boss approves, a script that re-parents `order.user_id` and matching `digital_downloads.user_id` to an existing **verified** account whose email matches exactly (normalised), with an `auditLog` entry per change. (b) is a one-time cleanup, not the rejected G3 claim flow. If the count is zero or tiny, do (a) only.
- In-flight guests at deploy time: any Stripe/PayPal session created before the deploy can still complete (webhook/capture are not gated — §1a), so a handful of new orphans is possible for the first ~24 h; re-run the count after a day.

#### 1f. Phase 1 tests

- Backend unit: `createFromCart` guest + digital-only → 403; guest + mixed physical/digital → 403; guest + physical-only → still allowed (with caps); authenticated + digital → allowed; `createPaymentIntent` for a pre-existing guest digital order → rejected for Stripe and PayPal; guest physical order → unchanged; `completeFreeOrder` guest digital → rejected; products `create`/`update` force `guest_purchaseable=false` for digital, including type switch; `cart.addItem` guest + digital → allowed, guest + physical-not-guest-purchaseable → still 403; `mergeCart` keeps a guest digital item (regression guard for `cart.service.ts:329-338`).
- Existing specs likely touched: `orders.checkout-lifecycle.spec.ts`, `payments.checkout-lifecycle.spec.ts`, `kindle.service.spec.ts` untouched this phase.
- Frontend: gate renders for guest + paid digital cart and for mixed carts; hidden for authenticated users; admin ProductForm disables the select for digital.
- Manual: guest adds ebook → cart → checkout shows gate → register → verify (same browser) → login → cart intact → pay → order confirmation shows downloads (the panel works because the buyer is authenticated, `DigitalDownloadsPanel.tsx:34-37`).

**Effort:** ~2.5–3.5 days (incl. the orders/number tidy and PRD fixes in Phase 3's list that are one-liners, if bundled).

### Entitlement model — the permanent member library (Phases 2–5 build on this)

**Verified current behaviour this replaces** (code audit, `main` @ cf12aaf): one `DigitalDownload` row per order-item × file, each with its own random token, `expires_at` (fixed 30 days from payment, `digital-products.service.ts:241,264-265`), `max_downloads` copied from the file (default 5, `schema.prisma:495,519`) and a non-atomic read-then-write `download_count` (`:422-428`, `kindle.service.ts:362-370`). Personalisation takes `customerName` from a **client-controlled query parameter** (`digital-products.controller.ts:174-180`, `service:391-393`). Renewal is staff-only and the customer "Request renewal" button is refused (`controller:197-206`). There is no per-download log.

**New model (additive; old tables/columns stay until a later cleanup):**

```prisma
model DigitalEntitlement {                 // one row per (user, title): permanent
  id             String    @id @default(uuid())
  user_id        String
  product_id     String
  order_id       String?                   // first order that granted it
  source         String    @default("purchase")   // purchase | backfill | admin
  granted_at     DateTime  @default(now())
  revoked_at     DateTime?                 // set on refund / staff revoke
  revoked_reason String?
  created_at     DateTime  @default(now())
  updated_at     DateTime  @updatedAt
  user    User    @relation(fields: [user_id], references: [id], onDelete: Cascade)
  product Product @relation(fields: [product_id], references: [id], onDelete: Cascade)
  @@unique([user_id, product_id])
  @@index([product_id])
  @@map("digital_entitlements")
}

model DigitalDownloadLog {                 // one row per attempt, any channel
  id               String   @id @default(uuid())
  user_id          String
  product_id       String
  digital_file_id  String?
  format           String?
  channel          String                  // download | kindle | device_link
  success          Boolean
  failure_reason   String?                 // rate_limited | cap_reached | not_entitled | too_large | send_failed | …
  ip_hash          String?                 // sha256 (never the raw IP — FR-010 convention)
  user_agent       String?                 // truncated to 255
  created_at       DateTime @default(now())
  @@index([user_id, product_id, created_at])
  @@index([created_at])
  @@map("digital_download_logs")
}
// Product: digital_download_cap Int?   // optional lifetime cap per user per title; null = unlimited
```

Plus the setting `digital.daily_download_limit` (default **10**; env fallback `DIGITAL_DAILY_DOWNLOAD_LIMIT`; read lazily through `SettingsService.getEffective`).

**Grant.** On every paid-order path — Stripe webhook (`payments.service.ts:486-498`), PayPal capture (`:219-228`), free completion (`:289-296`), both reconcile branches (`:662-663`, `:676-677`) — replace `createDownloadTokensForOrder` with `grantEntitlementsForOrder(orderId)`: for each digital product in the order, `upsert` the `(user_id, product_id)` entitlement (a revoked row is re-activated by a new paid purchase). Idempotent by the unique constraint. An order with `user_id = null` is **not** granted; it is written to the audit log (`digital.guest_order_unentitled`) so staff can handle it by hand. A **self-heal** (`ensureEntitlementsForUser`) runs when a user opens their library or requests a file: any paid, non-refunded order of theirs containing digital items without an entitlement gets one, so a payment landing between a migration and a code deploy cannot strand a buyer.

**Refund.** A successful refund revokes the entitlements the order granted, unless another paid, non-refunded order of that user covers the same product (`payments.service.ts:332-340` area). *Safest default chosen; change if you want refunds to keep access.*

**Delivery (all authenticated).**

| Channel | Endpoint | Auth | Notes |
|---|---|---|---|
| Library list | `GET /digital-products/library` | `JwtAuthGuard` | entitlements → titles with formats; no counters, no expiry |
| In-app download | `GET /digital-products/library/files/:fileId/download` | `JwtAuthGuard` | no URL/token at all — an authenticated request; streams the personalised file |
| Kindle send | `POST /kindle/send` (body `fileId`, was `downloadId`) | `JwtAuthGuard` | entitlement + log + rate limit |
| Device link (Phase 5) | mint `POST /digital-products/library/files/:fileId/device-link`; redeem `POST …/device-links/:token/redeem` | mint: `JwtAuthGuard`; redeem: single-use token, ≤15 min | the **only** token-bearing path; hash at rest |

Every channel runs the same gate: **entitled (not revoked) → per-product cap → daily rate limit → deliver → log**. Personalisation takes the name from the **authenticated account** (decrypted first/last name, else email) — never from a query parameter; the `customerName` parameter is removed. Personalisation stays per copy, generated per request.

**Safety net.**
1. *Per-download log* (`digital_download_logs`): user, product, file/format, channel, timestamp, `ip_hash`, user agent, success + failure reason; written for every attempt including refusals. Replaces `last_downloaded_at` as the history.
2. *Daily rate limit*: successful deliveries by `(user, product)` in the trailing 24 h must be `< limit` (default 10). Over the limit → 429 and a `rate_limited` log row; the first refusal per user+title per day also writes an audit-log event (`digital.rate_limited`). It is a count query, not a locked counter, so a burst can overshoot by a few — acceptable for an abuse net.
3. *Anomaly report* (staff-visible in backstage): `GET /digital-products/anomalies` (`digital.deliver`, backstage) lists users with ≥ 3 rate-limit refusals in 7 days, ≥ 25 successful deliveries in 24 h across titles, or ≥ 3 distinct IP hashes on one title in 24 h; a small panel on the Digital Storage admin page shows it. Thresholds are constants, adjustable in code.
4. *Optional per-product cap* (`products.digital_download_cap`, null = unlimited): lifetime successful deliveries of the title per user; exceeding returns 403 `cap_reached` and logs. On the admin product form for digital products.

**Retired from the code paths (tables/columns stay):** reads/writes of `expires_at`, `max_downloads`, `download_count`, `kindle_send_count` on new activity; `GET download/:token`, `GET validate/:token`, `GET my-downloads`, `GET/POST orders/:id/downloads`, `POST downloads/:id/regenerate|extend`; the admin token UI; the customer **Request renewal** button (broken) and the "N of M remaining / expires" displays. `DigitalProductFile.max_downloads` is no longer editable in the UI (column kept).

**Backfill (inside the migration SQL so it is live at deploy; idempotent).** One entitlement per `(user_id, product_id)` from (a) paid, non-refunded, non-cancelled orders with non-null `user_id` and digital items (`order_items` ⨝ `products` where `product_type = 'digital'`) and (b) `digital_downloads` joined to `orders` (same filter) — `UNION`, `ON CONFLICT (user_id, product_id) DO NOTHING`, earliest `paid_at` as `granted_at`, `source = 'backfill'`. Guest orders (`orders.user_id IS NULL`) are **not** backfilled: `backend/scripts/report-guest-digital-orders.js` (read-only, raw `pg`, run by a human) lists them (order number, email, date, items) for staff. Count unknown; with digital now members-only none appear except in-flight pre-deploy sessions.

### Phase 2 — Permanent member library (entitlement core)

**Backend.** `schema.prisma` (two models + `Product.digital_download_cap` + back-relations); migration `…_digital_entitlements_and_logs` (create tables/indexes/FKs + backfill DML); `digital-products/entitlements.service.ts` (grant/revoke/self-heal/list/access gate); `digital-products/digital-download-log.service.ts` (write, rate-limit count, anomalies); library routes above; `DigitalProductsService.downloadFile` rewritten to the gate/log pipeline with the account name; `payments.service.ts` call sites + refund revoke; `ENV_KEY_MAP['digital.daily_download_limit']`; `digital_download_cap` in product DTO/service; removal of the retired endpoints.

**Frontend.** `DigitalLibraryPanel.tsx` (account page) and `DigitalDownloadsPanel.tsx` (order confirmation) switch to `/digital-products/library`; counters, expiry text, **Request renewal** and the regenerate `fetch` are removed; Download uses the authenticated endpoint; Kindle button behaviour unchanged. `AdminDigitalPanel.tsx`: remove token regenerate/extend, add the anomaly list. `ProductForm.tsx`: optional "lifetime download cap per member" for digital. `types/index.ts` library item type.

**Tests.** Grant on each paid path (idempotent; guest order not granted; refund revokes; re-purchase reactivates); unlimited downloads (no count/expiry check, across days); rate limit (limit+1 → 429 + log + audit; other title/user unaffected; configurable); log writes (success, refusal, ip hash, truncated UA); name from account not query; cap enforcement; self-heal; revoked denied.

**Effort:** ~4–6 days.

### Phase 3 — Kindle housekeeping on the new core

1. **16 MB limit** (PRD `docs/prd/11-digital-products-ebooks.md:18`): constant `MAX_DIGITAL_FILE_BYTES`; `FileInterceptor('file', { limits: { fileSize } })` at `digital-products.controller.ts:64` + buffer check in `uploadDigitalFile`; Kindle send checks the (personalised) buffer before sending → friendly 400.
2. **Throttler** (`@nestjs/throttler` is in `package.json:50` but unused): module-local `ThrottlerModule`, guard tracking `req.user.id`, `@Throttle` on `send` (5/min/user); per-instance memory storage on Cloud Run (accepted).
3. **Idempotency / retry / logging:** optional `requestId` on `SendToKindleDto`; additive table `kindle_send_attempts(id, user_id, file_id, request_id, status, created_at, unique(user_id, file_id, request_id))`; a repeated `requestId` returns the stored outcome (no second email, no second log row). Bounded retry (≤3 attempts) only for transient send errors — classification is by message text and **unverified** against the real SMTP provider. Every send writes a `digital_download_logs` row (`channel = 'kindle'`) and goes through entitlement + cap + daily rate limit. The old read-modify-write counter (`kindle.service.ts:362-370`) is deleted, since counts are retired.
4. **Encrypt `kindle_email`:** additive `kindle_devices.kindle_email_enc TEXT NULL`, `kindle_email` relaxed to nullable (loosening) in the same migration; dual-write, read `_enc` first; `backend/scripts/encrypt-kindle-emails-backfill.js` (raw pg, idempotent); a later deploy stops plaintext writes; column drop deferred.
5. **Shared file builder** for download, Kindle and device links so personalisation is identical (account name).

**Tests:** over-limit upload/attachment; 6th send in a minute → 429; duplicate `requestId` → one email/one log; entitlement/rate-limit/cap on Kindle; read-fallback for `kindle_email`/`_enc`; backfill script idempotent. **Effort:** ~3–4.5 days (two deploys for encryption).

### Phase 4 — Remaining fixes

| # | Item | Plan |
|---|---|---|
| 4.1 | Confirmation email promises "Your download link(s) will arrive in a separate email shortly" (`payments/order-email.service.ts:67-70`); nothing sends it | Replace with a link to the member's **library** (`/account`, which renders `DigitalLibraryPanel`, `AccountPageClient.tsx:297`) in the same email, text + HTML (`:138`). **No token URL in any email.** |
| 4.2 | `GET /orders/number/:orderNumber` guest check (`orders.service.ts:347`) | Keep guests **denied** (order numbers are `ORD-<timestamp>-<4 random chars>`, `:587-591` — enumerable); make the intent explicit with a test. |
| 4.3 | Customer "Request renewal" button | **Removed with the expiry model** (Phase 2). |
| 4.4 | PRD vs schema `guest_purchaseable` default (`docs/prd/09-user-management-auth.md:371`, schema `:420`) + forced-membership rule | Docs: backend default false, admin form pre-selects "Open" for physical/service, digital forced false. |
| 4.5 | `GET /orders/:id` PII for guest orders (`orders.service.ts:322-331`) | Moot for digital; remains for guest physical/service orders — follow-up bug, not in this FR. |
| 4.6 | Setup/seed copy promising emailed links (`setup/setup.service.ts:128,144`, `AccountPageClient.tsx:575`) | Reword to "available in your account library". |
| 4.7 | PRD 11 | Rewrite download/limit/expiry/renewal sections to the entitlement model; fix `kindle_delivery_enabled` (`:34`), 16 MB, sender env drift (`email.kindle_from`, `settings.service.ts:37`). |

**Effort:** ~1–1.5 days.

### Phase 5 — Option C: "Send to my e-reader" (optional in the first build run)

- **Picker** (`DigitalLibraryPanel` / confirmation panel): Kindle → existing `KindleWizard` (behaviour unchanged); NOOK GlowLight (§3.1(b)), NOOK tablet (§3.1(a)), Kobo (§3.2), PocketBook (§3.4), Boox (§3.5), Apple Books / Google Play Books (§3.3), Other. Guide content only from what §3 verified; unverified items worded cautiously.
- **Device link:** `POST /digital-products/library/files/:fileId/device-link` (authenticated; entitlement + cap + rate limit; supersedes earlier unused links) → `{ url, expiresAt }`, TTL ≤ 15 min. Additive table `digital_delivery_links(id, user_id, digital_file_id, token_hash unique, expires_at, consumed_at, created_at)`. The landing `GET` is read-only (scanners/previews harmless); the file is released only by `POST …/redeem`, which atomically consumes the link (`UPDATE … WHERE consumed_at IS NULL AND expires_at > now`), writes a `channel = 'device_link'` log row and streams the account-personalised file. SHA-256 at rest; no permanent token anywhere. QR rendered client-side (new small dependency — confirm).
- **Tests:** single-use under concurrency, expiry, GET does not consume, rate-limit/entitlement/log, owner-only mint. **Hands-on device matrix** needs hardware; e-ink browser support is unverified.

**Effort:** ~5–7 days (+0.5–1 for device tests).

### Phase order and total estimate (revised)

| Order | Phase | Effort | Deploy notes |
|---|---|---|---|
| 1 | Members-only digital checkout | ~2.5–3.5 d | code only (+ data normalisation script) |
| 2 | Permanent member library: entitlements, log, rate limit, anomaly report, backfill, retire expiring flows | ~4–6 d | one migration (2 tables + 1 nullable column + backfill DML); old tables kept |
| 3 | Kindle housekeeping | ~3–4.5 d | 2 deploys for `kindle_email` encryption; `kindle_send_attempts` table |
| 4 | Remaining fixes (email link, orders/number, PRD, copy) | ~1–1.5 d | code/docs |
| 5 | Option C | ~5–7 d (+device tests) | `digital_delivery_links` table |
| | **Total** | **~16–22 working days** | five independently safe deploys |

### Migrations summary (additive per the Live Deployment Policy; none applied by the authoring run)

| Phase | Migration | Notes |
|---|---|---|
| 1 | *(data only)* `products.guest_purchaseable = false` where digital | idempotent |
| 2 | create `digital_entitlements`, `digital_download_logs`; add `products.digital_download_cap INT NULL`; **backfill** entitlements | new tables/nullable column; backfill is `INSERT … ON CONFLICT DO NOTHING`; `digital_downloads` untouched |
| 3 | create `kindle_send_attempts`; add `kindle_devices.kindle_email_enc TEXT NULL`; relax `kindle_email` to nullable | loosening only; later deploys stop plaintext, drop last |
| 5 | create `digital_delivery_links` | new table |
| 5b | `20261224100000_device_link_verification`: add `digital_delivery_links.reader_id TEXT NULL`; create `device_link_confirmations`, `device_link_method_status` | additive only; no FK from confirmations to delivery links (purged separately) |
| scripts | `report-guest-digital-orders.js` (read-only), `encrypt-kindle-emails-backfill.js` | human-run |

Settings: new key `digital.daily_download_limit` (env `DIGITAL_DAILY_DOWNLOAD_LIMIT`, default 10). No existing key renamed.

### Defaults chosen (change if you disagree — none blocks work)

1. Refund **revokes** the entitlement (unless another paid order covers it).
2. Daily limit **10** per user per title; anomaly thresholds fixed in code (≥3 refusals/7 d, ≥25 deliveries/24 h, ≥3 IP hashes/title/24 h).
3. In-app downloads are authenticated requests with **no URL at all**; token URLs exist only for Phase 5 device links.
4. Existing guest digital orders are **reported to staff, not auto-linked**.
5. Personalisation name = account first/last name, else email (order-entered name no longer used).
6. Backfill runs inside the migration so existing buyers keep access at deploy; a self-heal covers orders paid around the deploy.

### Device-link verification (added 2026-12-24 — Clay: "automate the test")

**Request (Clay, 2026-12-24):** keep the "untested" warning on device links until they are tested; automate the test — the first use of a link should ask for confirmation (link or email), and once the first successful delivery is confirmed, remove the warning thereafter.

**Decisions made in the build** (all reversible; flagged for Clay at the end of this section):

| Question | Choice | Why |
|---|---|---|
| Granularity | One flag **per reader/method** (7 ids: `nook-tablet`, `kobo`, `pocketbook`, `boox`, `apple-books`, `google-play-books`, `other`) | The warning is per reader; a Kobo success says nothing about a Boox. Kindle (email) and NOOK GlowLight (no link) are not verifiable methods. |
| How to ask | **Both**: an in-app prompt in the library **and** a short email with one opaque confirmation link | The in-app prompt is the strongest binding (authenticated session = the member who minted the link, no token, no mail dependency) but it only reaches a member who comes back to the library tab. The email reaches them on the device/phone they just used and needs no sign-in. Both write the same row, so a link can still only be answered once. Email volume is bounded: only while a method is unverified, only for consumed links, max 3/member/day. |
| Reader on the link | New nullable `digital_delivery_links.reader_id`, sent in an **optional** mint body `{ readerId }`, validated against a server-side list (unknown → 400; absent → `null`) | Old clients (no body) keep working; their links never produce a prompt because we cannot know the method. A frontend test and a backend test pin the two copies of the id list to the guides' `deviceLink: 'untested'` set. |
| "Signed" links | Opaque random token (24 bytes), SHA-256 stored, looked up server-side, rather than an HMAC-signed payload | Same properties the device links already have: unguessable, tamper-proof (any change misses the hash), bound to one row, expiring (7 days), single use (compare-and-set), revocable — and no signing key to manage or rotate. The Yes/No choice is **not** in the URL: one link → landing page → button POST. |
| GET vs POST | GET `/confirm-delivery/<token>` renders the question and records nothing; only the button POSTs | Mail scanners and link previews prefetch GETs. |

#### Where the verified flag lives (new source of truth) — and why

**Chosen: a dedicated table `device_link_method_status`** (`reader_id` PK, `verified_at` nullable, `verified_by_confirmation_id`, `reset_at`, `reset_by_user_id`, timestamps). Absent row or `verified_at IS NULL` = unverified. Evidence lives in `device_link_confirmations` (one row per consumed link: reader, answer yes/no, channel, timestamps, hashed email token). Reads: public status endpoint (`SELECT … WHERE verified_at IS NOT NULL`) and the admin overview.

Alternatives considered:

| Alternative | Why not |
|---|---|
| **ISM / `site_settings` keys** (`digital.device_link_verified.kobo = true`) | The settings store is *configuration an owner edits through Settings → capability-gated atoms* (`system.configure.*`) and is read through `SettingsService` with an env-var fallback and (for `_enc` keys) encryption. This flag is **earned state written by public, unauthenticated-adjacent flows**, not configuration: it would need a new write path that bypasses the settings capability model, there is no per-key history, no actor/timestamp columns, and ISM keys are treated as a stable API (CLAUDE.md) — adding keys that the app itself flips is the wrong contract. It would also make "reset" indistinguishable from "an owner edited a setting". |
| **A column derived on the fly** (`verified = EXISTS yes-confirmation`) with no status table | Elegant, but "reset" cannot be expressed without deleting evidence or adding exclusion flags to every answer, and "first yes wins" would be an aggregate query on every page load of the library. A tiny status table makes the flag an O(1) read, makes reset a single audited UPDATE, and keeps the evidence intact. |
| **Hard-code in `readerGuides.ts`** (set `deviceLink: 'verified'` after hands-on testing) | Still the right outcome for the *hands-on matrix* eventually (and the guides remain the default), but it needs a code deploy per method and cannot use member evidence. The table complements it: a method can later be promoted to permanent in code. |
| **Redis / cache** | Not durable; the instance keeps no other state like this. |

**Audit:** every state change is written to the existing tamper-evident `AuditLog` (hash-chained): `device_link.method_verified` (confirming user, reader, confirmation id, channel), `device_link.confirmed_no`, and `device_link.method_reset` (acting admin). Past answers are never deleted by a reset.

**Migration** (additive per the Live Deployment Policy; **written, not applied**): `20261224100000_device_link_verification` — `ALTER TABLE digital_delivery_links ADD COLUMN reader_id TEXT` (nullable), `CREATE TABLE device_link_confirmations`, `CREATE TABLE device_link_method_status`. No `FOREIGN KEY` on `delivery_link_id` on purpose: delivery-link rows are purged about 7 days after expiry and the answer history must outlive them. Old code never touches these; the new code treats a missing row as "unverified", so the deploy is safe in either order.

#### Flow end to end

1. Member picks e.g. Kobo in the picker; the UI shows "Untested on Kobo — it may not work" (public status says `kobo: false`) and mints a link with `{ readerId: 'kobo' }`.
2. Member opens the link on the device and presses *Download to this device* (existing `POST …/redeem`). After the link is atomically consumed and the delivery logged, the server — fire-and-forget, never affecting the file — checks `reader_id` is a known method that is not yet verified, creates **one** `device_link_confirmations` row (unique on the consumed link's id, expires in 7 days), and emails the member a link `…/confirm-delivery/<token>` (skipped if they already received 3 such emails in 24 h; the in-app prompt is still created).
3. The member answers **either** in the library ("Did *My Book* arrive and open on your Kobo?" → Yes / No) **or** on the emailed landing page. The answer is claimed with `UPDATE … WHERE id = ? AND answer IS NULL AND expires_at > now` — exactly one answer per link even under races; a second answer, an expired one, a foreign member's id or an unknown/tampered token is refused (404/410).
4. **Yes** → compare-and-set on `device_link_method_status.verified_at` (first yes wins; the winner is audited). The public status flips to `kobo: true`; the UI hides the "link is untested" guide step and replaces the panel warning with "Readers have confirmed this works on Kobo." — for everyone, other methods unaffected. **No** → stored, audited (`device_link.confirmed_no`), counted in the admin "no in the last 30 days" flag; the method stays unverified.
5. Admin (Owner/Admin, `digital.deliver`) sees all methods in the Digital Files tab (status, yes/no/waiting, flagged "no" answers, history without member identifiers) and can **Reset** a method (confirmation dialog → audited → warning returns for everyone; a later yes verifies it again).

#### Endpoints added

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /digital-products/device-link-methods` | public (throttled) | `{ methods: { <readerId>: boolean } }` — ids and booleans only |
| `GET /digital-products/library/device-link-prompts` | member (JWT) | the caller's open prompts (id, reader, title, format) |
| `POST /digital-products/library/device-link-prompts/:id/answer` | member (JWT) | `{ answer: 'yes'\|'no' }`; own prompt only |
| `GET /digital-products/device-link-confirmations/:token` | public (throttled) | read-only landing data (title, format, reader label, expiry); records nothing |
| `POST /digital-products/device-link-confirmations/:token/answer` | public (token, throttled) | `{ answer }`; single use |
| `GET /digital-products/device-link-methods/admin` | backstage + `digital.deliver` | status, counts, history |
| `POST /digital-products/device-link-methods/:readerId/reset` | backstage + `digital.deliver` | un-verify a method |
| (changed) `POST /digital-products/library/files/:fileId/device-link` | member | accepts optional body `{ readerId }` |

Frontend: `/confirm-delivery/[token]` (landing), `DeviceLinkPrompts` (library), `DeviceLinkMethodsAdmin` (Digital Files tab), `ReaderPicker` reads the public status; steps carrying `about: 'device-link'` in `readerGuides.ts` are the ones hidden on verification.

#### Admin notification — what exists, what was used

Checked (QA follow-up, 2026-12-24): there is **no** notification table, no admin-recipient/owner-email setting and no dashboard badge system (`email.notification_from` is only the *sender* for member subscription mail; the anomaly report is a pull-only panel). The one existing staff-email path is `AuthService.notifyApprovers`: email every user who holds a capability (via role or direct grant) when a registration awaits approval. The verification feature reuses that pattern with **`digital.deliver`** (the capability that gates the admin panel itself), plus the Owner (who holds every capability implicitly and has no role-capability rows) — **no new recipient setting**. Staff are emailed (best effort, fire-and-forget, no member details) when a method becomes verified, and on a "no" — but only the first "no" per method per 24 h, so a flurry cannot flood them. Always available as well: the audit log events and the admin panel ("new" badge, flagged count of recent "no" answers).

**Reset semantics.** A reset is a deliberate "start again": a "yes" on a confirmation **created before the reset** is recorded as history but does not re-verify the method, and such stale prompts are no longer offered in the library (the emailed link still records the answer as history). A "no" on an old prompt is recorded, audited and counted as usual (it is evidence about the device whenever it arrives). Confirmations created after the reset verify normally.

**Reserved slugs.** `get` and `confirm-delivery` are reserved page slugs (`pages.service.ts`), so a CMS page cannot be shadowed by the static `/get/[token]` or `/confirm-delivery/[token]` routes.

#### Limits worth knowing

- One member's honest "yes" verifies a method for everyone; it is self-report, not proof — hence the admin Reset and the audit trail. The abuse bound is: every answer needs an entitled member, a real consumed link (≤ 10/title/day), and a single answer per link; "no" answers cannot un-verify (only an admin can).
- Per-instance throttling of the public endpoints (same as the other device-link routes).
- The member may never answer; unanswered prompts simply expire after 7 days.

### Risks (revised)

- Conversion cost of forced membership; email-verification detour; cross-browser cart loss (§1d).
- **Permanent access means a leaked account is permanent access to that library** — mitigated by daily limit, per-product cap, log, anomaly report, and per-copy personalisation (a leaked file traces to the buyer's name).
- Rate limit is a count query (soft); the throttler is per-instance memory.
- Device-browser capabilities unverified (Phase 5); Apple/Google/Boox guide sources partial (§6).

---

## Archive — earlier plan (2026-12-23 morning), **superseded** by the entitlement model above

*Kept for history. Wherever the text below describes per-copy download limits, expiry, renewal, atomic `download_count`, or device downloads counting against `max_downloads`, it is **retired**. Phase 1 above is still current.*

### Archived Phase 2 — Kindle housekeeping (`/kindle/send` and upload path)

Current code: `kindle/send` is in `digital-products/kindle.controller.ts:91-97` under a class-level `JwtAuthGuard` (`:22`; `@Controller('kindle')` is `:21`); the send flow is `digital-products/kindle.service.ts:226-391`.

1. **Enforce the 16 MB limit** (PRD `docs/prd/11-digital-products-ebooks.md:18`, `:696`, `:867`; nothing enforces it today — §1.5).
   - Upload: define one constant (e.g. `MAX_DIGITAL_FILE_BYTES = 16 * 1024 * 1024`) in the digital-products module; pass `limits: { fileSize }` to `FileInterceptor('file')` at `digital-products.controller.ts:64` and re-check `file.buffer.length` in `uploadDigitalFile`. Show the limit in `frontend/components/digital/AdminDigitalPanel.tsx`.
   - Send: after personalisation (`kindle.service.ts:301-326`, which can grow the file) check `fileBuffer.length` and return a friendly 400 ("too large to email — use Download instead") **before** `sendWithAttachment` (`:337`). Remember email base64 inflation (~4/3) and the SMTP provider's own cap — the 16 MB figure is the product limit; Amazon's documented limit is "a total size of 50 MB or less" per email (§3.7, ✅ READ), so 16 MB is not Amazon-bound. The provider's cap is UNVERIFIED.
   - Existing files already >16 MB (count unknown; size is known at upload time via the buffer and presumably on the Media record — field not checked): stay downloadable but cannot be emailed; list them with a read-only check before deploying.
2. **Rate-limit `/kindle/send`.** `@nestjs/throttler ^6.5.0` is in `backend/package.json:50` but has no module or guard anywhere in `backend/src` (searched). Register `ThrottlerModule` locally in `digital-products.module.ts` (not as a global `APP_GUARD`, so nothing else changes), add a guard subclass that tracks by `req.user.id` (falls back to IP), apply it **after** `JwtAuthGuard` so the user exists, and put `@Throttle` on `send` (suggested starting point: 5 requests/minute/user — tune after seeing real use). Default throttler storage is per-process memory; with multiple Cloud Run instances the effective limit is per instance — acceptable at this traffic. Whether production has Redis available for shared storage is UNVERIFIED. Also cover Option C's `device-link` and `redeem` endpoints (Phase 4) with the same machinery. Whether `trust proxy` is set (affects IP-based tracking) was not found in `main.ts` — check before relying on IP tracking.
3. **Atomic counting, idempotency and retry.**
   - Today the count is a read-modify-write after sending (`kindle.service.ts:362-370`, `download_count: download.download_count + 1`), so two concurrent requests can both pass the check (`:257-259`) and over-send/over-count. Replace with a conditional atomic update **before** sending: `updateMany({ where: { id, download_count: { lt: max_downloads }, expires_at: { gt: now } }, data: { download_count: { increment: 1 }, kindle_send_count: { increment: 1 }, last_downloaded_at } })`; `count === 0` → 403 "Maximum downloads reached". If the send ultimately fails, compensate (decrement). Same pattern is reused in Phase 4.
   - Idempotency: add an optional `requestId` (UUID) to `SendToKindleDto` (`dto/kindle.dto.ts:38-50`; hidden field only — the wizard UI is unchanged; `KindleWizard.tsx` generates one UUID per send click). New additive table `kindle_send_attempts(id, download_id, request_id, status, created_at, unique(download_id, request_id))`. A repeated `requestId` returns the stored outcome (no second email, no second count). If the client sends none, derive a key from `downloadId + target address + 30 s window`. Opportunistically purge rows older than ~30 days.
   - Retry: wrap `sendWithAttachment` (`:337-349`) in up to 3 attempts with short backoff (~0.5 s, ~1.5 s) **only for transient errors** (timeouts/connection resets/4xx SMTP). `EmailResult` exposes only `success` and an `error` string (`email/email.interface.ts:55-57`), so classification has to match on the message — fragile and **UNVERIFIED against the real SMTP provider's error text**; if too fragile, ship without auto-retry and rely on idempotency + the user's retry button. No queue infrastructure exists, so no background retries.
   - Consistency fix while here: the Kindle path personalises with the *logged-in user's* name only (`:306-319`) while the download path prefers the order's name (`digital-products.service.ts:389-406`). Extract one shared "build the file for this `DigitalDownload`" function used by download, Kindle send and Phase 4's redeem so all three personalise identically.
4. **Encrypt `kindle_email`** (`prisma/schema.prisma:532-546`, `kindle_email String`; read/written at `kindle.service.ts:82`, `:99`, `:278`, `:289`, `:398`). Use the existing `EncryptionService` (as for FR-010) and the same multi-deploy pattern as other PII columns (`backend/scripts/encrypt-*-backfill.js`):
   - **Deploy 1:** migration adds `kindle_email_enc String?` **and relaxes `kindle_email` to nullable** (loosening only; old code never writes null). Code **dual-writes** (plaintext + `_enc`) and **reads `_enc` first, falling back to plaintext**.
   - **Backfill script** `backend/scripts/encrypt-kindle-emails-backfill.js` (raw pg, idempotent, same style as the existing four) encrypting every row where `kindle_email_enc IS NULL`.
   - **Deploy 2:** code stops writing plaintext (writes null); a scrub script nulls the old plaintext. The later column drop is a separate future deploy per the Live Deployment Policy (never drop in the same migration that changes readers).
   - Note `sendToKindle` also accepts an ad-hoc `dto.kindleEmail` that is **not** stored (`:264-269`) — no change. `mapToDeviceResponse` (`:393-401`) must decrypt.
5. **Sync the PRD with the code.** `docs/prd/11-digital-products-ebooks.md`: `kindle_delivery_enabled` (`:34`) does not exist in the schema; the Phase 14 report names `NEXT_PUBLIC_KINDLE_SENDER_EMAIL` (`docs/phases/PHASE_14_COMPLETION_REPORT.md:96`) while the code uses the ISM key `email.kindle_from` (`settings/settings.service.ts:37`, read at `kindle.service.ts:334`); record the real 16 MB enforcement, atomic counting, rate limit, encryption, and the members-only rule. Also fix `docs/prd/09-user-management-auth.md:371` (`guest_purchaseable @default(true)`, schema says `false`) and add the forced-membership rule next to `:535` ("Guests can purchase products marked as `guest_purchaseable`…").

**Tests (Phase 2):** upload >16 MB rejected / ≤16 MB accepted; send of an oversize attachment returns the friendly error without sending; throttle returns 429 on the 6th request in a minute for the same user and does not affect another user; concurrent sends with `max_downloads - 1` used → exactly one succeeds; duplicate `requestId` → one email, one count; compensating decrement on failed send; read-fallback (plaintext-only row, enc-only row, both) for `kindle_email`; backfill script idempotent (re-run touches nothing). Extend `kindle.service.spec.ts`.

**Effort:** ~3.5–5 days (encryption is the long pole because of the two-deploy sequence + backfill).

### Archived Phase 3 — Side bugs from the guest QA (superseded: renewal/expiry rows retired; email, orders/number, PRD items moved to Phase 4 above)

| # | Bug (evidence) | Plan |
|---|---|---|
| 3.1 | The order-confirmation email promises "Your download link(s) will arrive in a separate email shortly" (`payments/order-email.service.ts:67-70`); nothing sends it (repo-wide search, G.10). Affects every digital buyer. | **Recommend implement, but in the *same* confirmation email — not a second one.** Replace the sentence with a button/link to the member's library on the account page (`frontend/app/(site)/account/AccountPageClient.tsx:297` renders `DigitalLibraryPanel`), e.g. "Your downloads are ready — view them in your account". **No raw `download/:token` URL in any email**: that endpoint counts on any GET (`digital-products.service.ts:422-428`), so link previews/scanners would burn the allowance, and emailed tokens bypass login. Build the URL from `APP_URL` as the service already does (`order-email.service.ts:39`). Covers paid (webhook `payments.service.ts:496`, PayPal capture `:226`) and free (`:294`) paths. Update the plain-text part too (`:138`). The alternative (just delete the sentence) is a one-line fix and is the fallback if the account link is not wanted. |
| 3.2 | Customer "Request renewal" button posts to a staff-only endpoint (`DigitalDownloadsPanel.tsx:73-84` → `digital-products.controller.ts:197-206`, `BackstageGuard` + `digital.deliver`); it silently fails for customers. | **Recommend a customer self-renewal endpoint** with a cap, rather than removing the button, because device downloads now count against the limit (Phase 4) and customers *will* hit "Limit reached". `POST /digital-products/downloads/:id/renew` (`JwtAuthGuard` only — customer scope; ownership `download.user_id === user.id`, same pattern as `kindle.service.ts:248-250`): allowed when expired or exhausted; resets `download_count` to 0 and extends expiry by 30 days; additive column `digital_downloads.renewal_count Int @default(0)` (default 0), refuse past a cap (ISM key, e.g. `digital.max_self_renewals`, default **2** — see Open Question 1) with "contact us" copy. Audit-log each renewal. Panel: call via the normal `api` client (the current raw `fetch` with `localStorage.access_token` at `:73-76` goes away), show success/failure. The staff endpoints (`:197-219`) stay. Fallback if Boss prefers: remove the button and show "Contact us to renew". |
| 3.3 | `GET /orders/number/:orderNumber` denies guest orders by accident (`orders.service.ts:347`, `null !== undefined`). | **Do not make it allow guests.** The order number is `ORD-<base36 timestamp>-<4 random chars from Math.random>` (`orders.service.ts:587-591`) — guessable/enumerable — so permitting unauthenticated lookup would expose guest-order PII. The current effective behaviour (guests denied) is the safe one. Fix = make the intent explicit (clear comment, explicit branch, test that a guest gets 403 for a guest order), mirroring the clearer structure of `findById` (`:322-328`). Unused by the frontend today. |
| 3.4 | PRD vs schema `guest_purchaseable` default mismatch (PRD 09:371 `true`, schema `:420` `false`; admin form default `true`, `ProductForm.tsx:103`). | Docs-only: update PRD 09 to describe reality — backend default `false`, admin form pre-selects "Open" for physical/service, digital forced `false` (Phase 1). No default change in code. |
| 3.5 | `GET /orders/:id` returns email/name/shipping address to anyone holding a guest order's UUID (`orders.service.ts:322-331`, `:645-666`). | **Moot for digital** (no guest digital orders after Phase 1). **Remains for guest physical/service orders** — note it, do not fix in this FR; suggested follow-up bug in `docs/bugs/` (e.g. strip address/email from the response for unauthenticated callers, or require an order-view token). |
| 3.6 | Setup copy says "delivered by download link or email after payment" (`setup/setup.service.ts:128,144`); policy/seed copy mentions emailed download links. | Reword to "available in your account after payment" (matches 3.1). Check `setup/policy-templates.ts:91-92,148` and `backend/scripts/seed-fvr-policies.js:71,128` and `AccountPageClient.tsx:575` ("sent with your download links"); only change text that is now untrue. |

**Tests:** confirmation email for digital order contains the account link and no `/digital-products/download/` URL; renewal endpoint — owner OK, other user 403, cap enforced, audit entry written, counters reset; `orders/number` guest → 403 for a guest order.

**Effort:** ~1.5–2.5 days.

### Archived Phase 4 — Option C: "Send to my e-reader" (superseded by Phase 5 above: no `max_downloads` counting, entitlement + log + rate limit)

#### 4a. UX

- In `frontend/components/digital/DigitalDownloadsPanel.tsx` the per-file buttons are Download and **Kindle** (`:157-173`, Kindle opens `KindleWizard` via `kindleTarget`, `:38`, `:198-203`). Replace the Kindle button with **"Send to my e-reader"**, opening a new picker (`ReaderPicker`) listing: **Kindle** (opens the existing `KindleWizard` **unchanged**), **NOOK GlowLight**, **NOOK tablet**, **Kobo**, **PocketBook**, **Boox**, **Apple Books**, **Google Play Books**, and **Other / just download**.
- Each non-Kindle reader opens a guide screen (data-driven: `frontend/components/digital/readerGuides.ts` + one renderer) with steps derived **only** from what §3 verified, and a "Get the file on this device" / "Get a link for my reader" action:
  - **NOOK GlowLight:** USB copy to `My Files` or Adobe Digital Editions (§3.1(b); no cloud/email route documented — ✅ READ B&N pages).
  - **NOOK tablet:** USB/MTP, or open the link / Dropbox / any file-sharing app **on the tablet** (§3.1(a); B&N's article states the file-sharing route but does not say the tablet browser downloads directly — lead with the documented methods).
  - **Kobo:** USB, or Dropbox/Google Drive linked on the account (§3.2). Send-to-Kobo (Stack) is *not* used.
  - **PocketBook:** USB, or the reader's browser link; the account Send-to-PocketBook trusted-sender route exists (§3.4, ✅ READ) but is not built here.
  - **Boox:** the Android browser/apps and BOOXDrop (§3.5 — whether Kindle/Kobo/Play Books apps run on Boox models is UNVERIFIED; do not state it).
  - **Apple Books / Google Play Books:** open the link on the phone/tablet and use Share → Books / upload (§3.3; Apple EPUB opening on iPhone/iPad is UNVERIFIED in §6 — re-check before wording).
  - Guide copy gets a QA pass against the official URLs recorded in §3 before shipping; each screen says "(how this works varies by model/firmware)" where the research notes gaps.
- Optional action on each screen: **"Get a link/QR for my reader"** → calls the device-link endpoint, shows the URL, a QR code, and a ~15-minute countdown, plus "This will use 1 of your N downloads (X remaining)" so the cost is visible. QR generation needs a small client-side library (none is in `frontend/package.json` today — confirm licence/size before adding).
- Format handling: the product file is `epub` or `pdf` (`prisma/schema.prisma:506-509`, `FileFormat`). The picker should state which formats each reader opens only where §3 verified it; otherwise omit.

#### 4b. Device link — design

**Requirement:** counted against `max_downloads`; the link works from an e-reader/phone browser that has **no AECMS session**; email/chat link scanners and previews must not consume downloads; the permanent `download_token` must never be put in a QR or URL.

- **New table `device_links` (additive):** `id`, `download_id` (FK → `digital_downloads`), `token_hash` (SHA-256 of the random token; the raw token is shown once and never stored), `created_by` (user id), `expires_at` (now + 15 min), `consumed_at` (nullable), `created_at`; index on `download_id`, unique on `token_hash`.
- **Endpoints** (`digital-products.controller.ts`; new routes next to `:154-192`):

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/digital-products/downloads/:id/device-link` | `JwtAuthGuard` (customer session), owner-only (`download.user_id === user.id`), throttled | Pre-checks expiry/limit, supersedes older unconsumed links for this download, creates a link, returns `{ url, expiresAt, remaining }` (`url = APP_URL + /get/<token>`). **Does not touch `download_count`.** |
| GET | `/digital-products/device-links/:token` | none (token is the credential), throttled by IP | **Read-only** metadata for the landing page (title, format, expiry, remaining downloads). Never counts, never consumes — so a scanner/preview that fetches it is harmless. Same generic 404/410 for unknown/expired/consumed. |
| POST | `/digital-products/device-links/:token/redeem` | none, throttled by IP | The only mutating step: see below. Returns the file as an attachment. |

- **Frontend landing page** `frontend/app/(site)/get/[token]/…` (outside the product/article/page route config, so `lib/routes.ts` rules are unaffected): shows the title, format, "This will use 1 of your N downloads", and a plain HTML `<form method="POST" action="…/redeem">` button (works on limited e-reader browsers that lack fetch/blob download support — **device browser capabilities are UNVERIFIED**; hands-on tests below). Send `noindex`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`; add `/get/` to `frontend/app/robots.ts` disallow.
- **Redeem algorithm (atomic, exactly-once):**
  1. Look up the link by `token_hash`; build the file buffer (storage download + personalisation via the shared function from Phase 2) **before** committing any state, so a failure here costs nothing.
  2. In one transaction: `UPDATE device_links SET consumed_at = now WHERE id = ? AND consumed_at IS NULL AND expires_at > now` (0 rows → 410 "link already used or expired"); then `UPDATE digital_downloads SET download_count = download_count + 1, last_downloaded_at = now WHERE id = ? AND download_count < max_downloads AND expires_at > now` (0 rows → roll back and 403 "Maximum downloads reached").
  3. Stream the buffer with `Content-Disposition` attachment. The existing download route builds the header as `filename="<encodeURIComponent(name)>"` (`digital-products.controller.ts:186-189`), which leaves `%20` etc. in the saved filename on some clients; use `filename*=UTF-8''…` for the new route.
- **Why a POST for the counting step.** The existing `GET /digital-products/download/:token` increments the counter on any GET (`digital-products.service.ts:422-428`), so anything that auto-fetches the URL (mail scanners, chat/social link previews, messenger apps, browser prefetch) would burn the allowance. Link scanners follow GETs, essentially never submit forms. A GET landing page + POST redeem therefore solves it without relying on user-agent sniffing. The existing GET endpoint is left alone for the in-app authenticated button (token never leaves the page); the rule going forward is **no download token URL in emails, QR codes or messages** (a test greps the email templates for it).
- **Security notes.** Link = short-lived bearer credential: 15-minute TTL, single use, 24+ random bytes (base64url) from `crypto.randomBytes`, hash at rest, owner-only creation, IP throttling, supersede-on-new-link, no PII on the landing page. Mint rate is bounded by `max_downloads` too. Since the redeemer need not be the buyer, anyone who obtains the URL in its 15-minute window can take that one download; accepted, and visible to the owner (`last_downloaded_at`). Old/consumed links are purged opportunistically (e.g. >7 days).
- **Count semantics (as decided):** a successful redeem = **one** download, same as a direct download or a Kindle send (`kindle.service.ts:362-367`). If the device transfer then fails after the stream starts, the link is spent and the count used — the same exposure as today's direct download; the customer can create a new link while allowance remains. (Renewal in Phase 3 is the escape hatch.)
- **Admin visibility:** consider a `device_download_count` analogue of `kindle_send_count` — skipped for now (YAGNI); `download_count` + `last_downloaded_at` are enough.

#### 4c. Phase 4 tests

- Backend: link create owner-only (other user 403, expired/exhausted download refused); GET metadata does not consume or count; redeem happy path counts exactly once; **two concurrent redeems of the same link → exactly one 200** (the other 410); redeem with `download_count = max_downloads - 1` succeeds once then 403; expired link 410; superseded link 410; cannot redeem after the underlying download expired; token not stored (only hash); throttles; response headers; personalised output identical to the direct download path for the same `DigitalDownload` (guards the shared function).
- Frontend: picker lists all nine entries; Kindle entry opens the **unchanged** wizard; each guide renders; QR/URL/countdown; copy shows remaining downloads; landing page uses POST form and has noindex.
- **Hands-on device matrix (needs physical devices/accounts — a dependency, not a code task):** open the landing page and complete a redeem on a NOOK GlowLight (browser likely absent — USB route only), NOOK tablet, Kobo (browser support unknown), PocketBook, a Boox, iPhone/iPad (Books), Android (Play Books). Record per device: page loads, POST download works, file opens, filename correct. Results go back into §3/§6 as ✅ READ-equivalents ("tested"), and guide screens are trimmed to what works.

**Effort:** ~5–7 days (table + endpoints + shared download function + landing page + picker + 8 guide screens + QR + tests), plus ~0.5–1 day for the device matrix when hardware is available.

### Archived — earlier phase order and estimate (superseded)

| Order | Phase | Why here | Effort | Deploy notes |
|---|---|---|---|---|
| 1 | Members-only digital checkout | Smallest, highest value, removes the guest dead ends; everything later can assume digital buyers are authenticated | ~2.5–3.5 d | Code + data-normalisation script; no schema change; no maintenance window |
| 2 | Kindle housekeeping | Builds the shared download function, atomic counting and throttler that Phase 4 reuses; fixes live bugs | ~3.5–5 d | 2 deploys for encryption; new table `kindle_send_attempts` + `kindle_email_enc` + relax NOT NULL, all additive/loosening |
| 3 | Side bugs (email, renewal, docs) | Renewal is needed once device downloads start consuming the allowance | ~1.5–2.5 d | Additive column `renewal_count` |
| 4 | Option C | The feature itself; needs 1–3 | ~5–7 d (+0.5–1 d device tests) | New table `device_links` |
| | **Total** | | **~13–18 working days** (~3 weeks), plus device testing | Four separate deploys to `deploy`; each independently safe to roll out |

Phases 1 and 3 are independent of 2 and could be reordered, but 2 must precede 4. Size: `large`.

### Archived — earlier migrations summary (superseded)

| Phase | Migration | Notes |
|---|---|---|
| 1 | *(data only)* `products.guest_purchaseable = false` where digital | Idempotent; table name via `@@map` — verify |
| 2 | add `kindle_devices.kindle_email_enc String?`; relax `kindle_devices.kindle_email` to nullable | Loosening only; deploy 1 dual-writes; deploy 2 stops plaintext; column drop deferred to a later deploy |
| 2 | create `kindle_send_attempts` | New table |
| 3 | add `digital_downloads.renewal_count Int @default(0)` | Default present |
| 4 | create `device_links` | New table; FK to `digital_downloads` |
| 2 (script) | `backend/scripts/encrypt-kindle-emails-backfill.js` | Idempotent raw-pg script like the existing `encrypt-*-backfill.js` |

ISM / env additions (new keys only, existing names untouched): `digital.max_self_renewals` (Phase 3, default 2). No existing ISM key or env var is renamed (`email.kindle_from` stays).

### Docs to update when building

`docs/feature-requests/FEATURE_REQUESTS.md` (add FR-021 row), `docs/prd/11-digital-products-ebooks.md`, `docs/prd/09-user-management-auth.md:371,535`, Owner's Manual digital/checkout chapters if they mention guest purchase (not checked), `CLAUDE.md` project status line (FR-021) when work starts, and this FR's Completion Report / Testing Guide after each deploy.

### Archived — earlier risks and dependencies (superseded; see Risks above)

- **Conversion cost** of forced membership (+ email-verification detour, and cross-browser cart loss, §1d). Accepted by Boss as a feature (encourages membership/subscription); watch for abandoned digital carts.
- **Device-browser capabilities are unknown** (UNVERIFIED) — the link/QR path may not work on some e-ink browsers; that is why every reader has a USB/app instruction route and why the link is optional.
- Guide content for Apple/Google/Boox rests on partial sources (§6) — QA before shipping.
- Throttler storage is per-instance; email retry classification is guesswork without real provider error strings.

### Archived — earlier open questions (renewal policy and default allowance are **moot** under the permanent library; guest-order handling is now "report to staff"; see "Defaults chosen" above)

1. **Renewal policy (Phase 3.2).** Customer self-service renewal is recommended, capped (default **2** renewals, each resetting the count and extending 30 days). Choose: (a) self-service with that cap, (b) different cap/period, or (c) remove the button and handle renewals by contacting you. Because device downloads now spend the allowance, this matters more than before.
2. **Default allowance.** With direct downloads, Kindle sends *and* device links all counting, is the default `max_downloads = 5` (`prisma/schema.prisma:495,519`) still right? Recommendation: keep 5 and raise per product where wanted (it is already editable per file); changing the default would only affect files created afterwards.
3. **Existing guest digital orders.** After someone runs the count (§1e), decide: handle by hand on request only, or approve a one-off script that re-parents them to a verified account with a matching email. (No decision needed if the count is zero.)
4. **Gate strictness for in-flight payments.** The plan leaves PayPal capture and the Stripe/PayPal webhooks ungated so no already-approved payment is stranded (§1a). Say so if you would rather hard-reject even those.

Everything else in this plan is a recommendation with a default and does not need a decision before work starts (cart add allowed + checkout gate; same-email download notice instead of a second email; `orders/number` stays guest-denied; PRD fixes; no schema default change).

### Archived — earlier acceptance outline (superseded; per-phase tests above are current)

- [ ] Guest cannot create an order, Stripe session or PayPal order for any cart with a digital item (digital-only and mixed); authenticated buyer can.
- [ ] Guest can add an ebook to cart, sign in, and find it in the cart; checkout shows the sign-in/register gate for paid and free digital carts.
- [ ] New digital products are saved with `guest_purchaseable = false`; the admin form locks the select for digital; existing digital products were normalised.
- [ ] Upload >16 MB rejected; Kindle send of an over-limit/personalised-over-limit file refuses with a clear message.
- [ ] `/kindle/send` returns 429 after the configured burst; concurrent sends cannot exceed `max_downloads`; duplicate `requestId` sends once.
- [ ] Saved Kindle addresses are stored encrypted; legacy rows still work during rollout; backfill idempotent.
- [ ] Digital order confirmation email links to the account library and contains no download token URL.
- [ ] Customer renewal works within the cap and is refused beyond it; staff endpoints unchanged.
- [ ] Reader picker shows all readers; Kindle wizard is unchanged; link/QR is one-time, expires after ~15 minutes, and a scanner-style GET of the link or landing page does not change `download_count`.
- [ ] Device redeem counts exactly once under concurrency.
- [ ] Hands-on device matrix recorded.

## Completion Report / Testing Guide

### Implementation progress (branch `feat/fr-021-ereader-delivery`, local commits only — not deployed)

**Built (2026-12-23):**
- Permanent library: `DigitalEntitlement` (unique user+title), granted on every paid path (Stripe webhook, PayPal capture, free order, reconcile), idempotent, revoked on refund unless another paid order covers the title, self-heal on library load.
- Safety net: `DigitalDownloadLog` (ip hash, UA, channel, success/failure reason), per-title daily rate limit (default 10, ISM `digital.daily_download_limit` / env `DIGITAL_DAILY_DOWNLOAD_LIMIT`; 429 + one audit event per window), optional per-product cap (`products.digital_download_cap`), staff anomaly report `GET /digital-products/anomalies` shown in the admin order page panel.
- Authenticated downloads (`GET /digital-products/library/files/:fileId/download`); personalisation uses the account name, never a query parameter. Token download/regenerate/extend/renewal routes and UI removed; old tables/columns left in place.
- Members-only digital: `createFromCart` and `createPaymentIntent` refuse guests with digital items; cart still lets guests add; checkout page gates all digital carts; products force `guest_purchaseable=false` for digital; `orders/number` closed to guests.
- Kindle sends go through the same gate/log (`SendToKindleDto.fileId`); order confirmation email points to the library instead of promising a second email.
- Migration `20261223120000_digital_entitlements_and_logs` (additive; idempotent backfill from paid orders and `digital_downloads`) — **written, never applied**.
- Read-only `backend/scripts/report-guest-digital-orders.js` lists guest digital orders for staff.

**Built (second run, 2026-12-23):**
- Revocation consistency: a refund via the refund endpoint **or** staff moving a paid order to `refunded`/`cancelled` (`PATCH /orders/:id/status`) revokes the entitlement unless another paid, non-refunded order covers the title. Boss accepted this as a default.
- Kindle housekeeping: 5/min per-user throttle on `POST /kindle/send` (module-local `ThrottlerModule`, per-instance memory); `kindle_send_attempts` idempotency (`requestId`; repeat returns the stored outcome; failed attempts re-claimed atomically, max 3; stale `sending` rows reclaimable after 2 min); `kindle_devices.kindle_email_enc` dual-write + read-first + duplicate check on decrypted values (`kindle_email` relaxed to nullable); 16 MB check on the personalised buffer. *Not implemented:* automatic server-side retry on transient SMTP errors (error classification is unverified against the real provider) — retries are client-driven with the same `requestId`.
- Data fix: existing digital products set to `guest_purchaseable = false` (idempotent SQL migration).
- Option C: `digital_delivery_links` (SHA-256 token hash, 15-min TTL, single use, supersede-on-mint); mint (signed-in owner, entitlement + cap + daily limit + log, channel `device_link`), read-only GET landing, POST redeem with atomic consume; `/get/[token]` landing page (plain HTML POST form, noindex, no-referrer, no-store, `robots.txt` disallow, `get` reserved as a page slug); "Send to e-reader" picker (Kindle → unchanged wizard; NOOK GlowLight, NOOK tablet, Kobo, PocketBook, Boox, Apple Books, Google Play Books, Other) with data-driven guides (`frontend/components/digital/readerGuides.ts`) and QR via the existing `react-qr-code`.
- Docs: PRD 09 (guest purchase rule, `guest_purchaseable` default) and PRD 11 v2.0 (permanent library) updated; FEATURE_REQUESTS index row added.

**Built (third run, 2026-12-24) — automated device-link verification** (design: "Device-link verification" above):
- Backend: optional `readerId` at mint (`digital_delivery_links.reader_id`, validated list in `device-link-methods.ts`); `DeviceLinkVerificationService` (confirmation per consumed link, fire-and-forget email, in-app + token answers with compare-and-set, first-yes verification into `device_link_method_status`, public status, admin overview and reset, audit events); `DeviceLinkVerificationController` (7 routes, see endpoint table).
- Frontend: picker sends the reader id and shows "Untested on <reader> — it may not work" until the public status says verified (steps tagged `about: 'device-link'` disappear, other unverified notes stay); library `DeviceLinkPrompts`; `/confirm-delivery/[token]` landing (GET records nothing, button POSTs; `robots.txt` disallow); `DeviceLinkMethodsAdmin` in the admin Digital Files tab.
- Tests added (mocks only): backend service spec (creation rules, first yes verifies, no does not, foreign/unknown/expired/unconsumed-by-construction cannot confirm, double answer and races, token tamper/expiry/single use, GET records nothing, public status shape, admin overview/reset incl. re-verify), HTTP spec for the new controller (guards: anonymous/member/non-capable backstage cannot reset; validation; GET never records), mint/redeem hook specs, id-list sync test; frontend: warning shown until verified and hidden after (only for that method, other notes kept, safe default on error), prompts, landing page, admin panel.
- Migration `20261224100000_device_link_verification` written, **not applied**.

**Device-guide verification status** (guide steps are data in `readerGuides.ts`; each step has `verified`):
- ✅ from official pages read in §3: NOOK GlowLight USB → "My Files"; NOOK tablet USB/MTP and Dropbox/file-sharing app; Kobo Dropbox/Google Drive folders (select models); PocketBook Send-to-PocketBook (@pbsync.com, trusted-sender default); Boox cloud sync/BOOXDrop/Push (existence only); Apple Books Mac import and iPhone PDF-from-Mail; Google Play Books upload and "email it to yourself" on Android.
- ❌ shown in the UI as **"not verified"**: Kobo and PocketBook USB copy; whether any e-reader/tablet **browser** can use a device link (NOOK tablet, Kobo, PocketBook, Boox, Apple Books, Play Books, Other — all untested **until members confirm**; each method's note is removed automatically after its first confirmed "yes", see "Device-link verification"); NOOK tablet format support; EPUB opening on iPhone/iPad; Play Books personal upload limits. NOOK GlowLight deliberately offers **no** device link (documented route is USB only). The hands-on device matrix still needs physical devices.

**Migrations written — NONE APPLIED** (all additive/loosening; apply in this order with or before the code deploy):
1. `20261223110000_digital_products_members_only` — data-only, idempotent `UPDATE products SET guest_purchaseable=false WHERE product_type='digital'`. (Its timestamp sorts before the next one; `migrate deploy` applies all pending migrations regardless of order.)
2. `20261223120000_digital_entitlements_and_logs` — `digital_entitlements`, `digital_download_logs`, `products.digital_download_cap`, idempotent backfill.
3. `20261223130000_kindle_send_attempts_and_email_enc` — `kindle_send_attempts`, `kindle_devices.kindle_email_enc`, `kindle_email` DROP NOT NULL.
4. `20261223140000_digital_delivery_links` — `digital_delivery_links`.
5. `20261224100000_device_link_verification` — nullable `digital_delivery_links.reader_id`, `device_link_confirmations`, `device_link_method_status` (additive; must be applied with or before the code that reads them — the code does not tolerate missing tables).
Human-run scripts (never run by automation): `backend/scripts/report-guest-digital-orders.js` (read-only), `backend/scripts/encrypt-kindle-emails-backfill.js` (run after deploy 1 of the Kindle email encryption; a later deploy stops writing plaintext; dropping `kindle_email` is deferred).

**Not done / left:** hands-on device matrix (hardware); manual QA against a real database and the real SMTP/Kindle path; automatic transient-error retry for Kindle sends; second deploy that stops writing plaintext `kindle_email`, and the later cleanup that drops `max_downloads`, `digital_downloads` and `kindle_email`; Phase 4.5 (guest PII on `GET /orders/:id` for physical/service guest orders — separate bug); a PRD 11 pass to delete (rather than mark historical) the old token sections; Owner's Manual/setup copy beyond the two reworded lines. Deploy-order note: apply the migrations before/with the code (self-heal covers payments landing in between); the throttler is per-instance memory on Cloud Run (accepted).

---

## Guest purchaser access

> **DECISION (Boss/Clay, 2026-12-23, 2:25 PM ET): force membership for downloadable e-products.** No guest checkout for any cart containing a digital product. Options **G1 (capability link + download email), G2 (magic-link library) and G3 (account claim) are NOT chosen** — the analysis below is kept as the evidence behind the decision. Rationale in Boss's words: *"The other option is to make products based on downloads dependent on being signed into an account. That's probably the simplest method, and it serves other purposes, like encouraging membership/subscription."* The G.9 open decisions are superseded by this decision (1: guests cannot get ebooks; 2–4: moot; 5: partly carried into plan Q2; 6: moot; 7: bugs folded into Phases 1–3). Implementation is specified in "Design & Implementation Guide → Phase 1"; residual items for guests that remain in scope are physical/service guest orders only (e.g. G.6 #5 order-UUID PII exposure).

*Read-only trace of the code as of `main` @ cf12aaf. Everything below was read in source, **not executed** — no guest purchase was run end-to-end, so "would 401/403" statements are from reading guards and logic, not from observed responses. Paths are relative to `backend/src/` unless prefixed `frontend/`.*

### G.1 Can a guest buy a digital product at all? — Yes, with two switches

- **Per-product switch:** `guest_purchaseable` (`prisma/schema.prisma:420`). A guest adding a product that is not guest-purchaseable gets 403 "Login required to purchase this product" (`cart/cart.service.ts:108-110`). There are **two different defaults**, and they differ:
  - **Backend / DB default = false:** `@default(false)` in the schema (`prisma/schema.prisma:420`), `dto.guest_purchaseable ?? false` in `products/products.service.ts:100`, `@ApiPropertyOptional({ default: false })` in `products/dto/create-product.dto.ts:92`. Any product created *without* the field — API/MCP/script/seed paths that omit it — is members-only. (Other creation paths were not enumerated; UNVERIFIED which of them omit the field.)
  - **Admin form default for a NEW product = true ("Open"):** `frontend/components/admin/ProductForm.tsx:103` sets `guest_purchaseable: initialData?.guest_purchaseable ?? true`. The "Purchase Access" select offers "Open — guests may purchase" (`value="true"`) and "Members only — login required" (`value="false"`) (`:355-362`), registered with `setValueAs: v === 'true' || v === true` (`:357`). The form **does submit the value on both create and edit**: it is in the payload (`:177`), posted via `adminApi.post('/products', payload)` for a new product (`:211`) and `adminApi.patch` for an existing one (`:201`). So a product created through the admin form is guest-purchaseable unless the owner switches it to "Members only". (Read from source; not run in a browser.)
  - **Net effect:** an ebook made through the normal admin UI is guest-buyable **by default**; it is members-only only if the owner picks "Members only" there, or if it was created through a path that omits the field. The earlier wording "guest-buyable only if the owner ticked that box" was wrong for the admin form.
  - **PRD drift:** `docs/prd/09-user-management-auth.md:371` shows `guest_purchaseable Boolean @default(true)`, matching the admin form, but the actual schema is `@default(false)` (`prisma/schema.prisma:420`). The PRD and schema disagree; the form default (true) agrees with the PRD, the backend default (false) does not.
- **Role switch:** guest checkout needs the virtual guest role to hold `checkout.guest` **and** `purchase.digital` (`orders/orders.service.ts:90-103`). The seed gives guests `checkout.guest, purchase.physical, purchase.digital, purchase.service` (`backend/scripts/seed-minimal.js:100-102`); the owner can remove these in the Role Manager.
- **No login forced for paid digital carts.** `POST /orders` uses `OptionalJwtAuthGuard` (`orders/orders.controller.ts:34-44`); guest email comes from `guest_email` (`orders.service.ts:168`, frontend `CheckoutPageClient.tsx:217,251,307`). Digital-only carts skip the shipping step (`CheckoutPageClient.tsx:144`).
- **Exception — free ($0) digital:** blocked for guests in the backend (`payments/payments.service.ts:272-276`, "Log in to claim free digital products") and the checkout UI shows a sign-in/register gate (`CheckoutPageClient.tsx:550-560`).
- **Payment paths for guests:** Stripe Checkout (`payments/providers/stripe.provider.ts:81,97` — success URL `/order-confirmation?order=<orderId>`), PayPal (`PayPalSuccessClient.tsx` → `POST /payments/capture-paypal` → `/order-confirmation?order=<id>`), all behind `OptionalJwtAuthGuard` (`payments/payments.controller.ts:41-69`). Paid state is applied by webhook (`payments.service.ts:486-498`) or PayPal capture (`payments.service.ts:219-228`).
- **Guest cart** is keyed by an `x-session-id` header that `frontend/lib/api.ts:69-74` always sends.

### G.2 At time of purchase (current behaviour)

1. **Download tokens ARE created for guest orders.** After payment, `createDownloadTokensForOrder` writes one `DigitalDownload` per digital file with `user_id: order.user_id` — i.e. **null for guests** — a random `download_token` (from `generateDownloadToken()`; its entropy/length was not checked), `max_downloads` copied from the file (default 5, `prisma/schema.prisma:495,519`), and **30-day expiry** (`digital-products/digital-products.service.ts:239-294`). Called from webhook (`payments.service.ts:491`), PayPal capture (`:222`), free completion (`:290`).
2. **What a token authorizes:** `GET /digital-products/download/:token` and `GET /digital-products/validate/:token` have **no guard at all** (`digital-products.controller.ts:160-192`). The token alone is the credential: checked for existence, expiry, and `download_count < max_downloads` (`digital-products.service.ts:369-381`); each successful download increments the count (`:422-428`). Personalization falls back to the order's customer name, then the order email (`:389-406`), so guest files carry the checkout name/email.
3. **Confirmation page shows no download buttons to a guest.** `/order-confirmation?order=<uuid>` loads the order via `GET /orders/:id` (`OrderConfirmationClient.tsx:23`; `hooks/useOrders.ts:40`), which works for guests: the order UUID acts as the credential, and a `user_id = null` order is readable by any unauthenticated caller (`orders/orders.service.ts:322-328`). **But** the downloads panel it renders (`OrderConfirmationClient.tsx:178-180`) calls `GET /digital-products/orders/:orderId/downloads`, which is `@UseGuards(JwtAuthGuard)` (`digital-products.controller.ts:141-149`) and, for non-admins, requires `order.user_id === requestingUserId` (`digital-products.service.ts:325-334`). A guest therefore gets 401; `DigitalDownloadsPanel` then has no data and `return null` (`DigitalDownloadsPanel.tsx:34-37,64-65`). The guest sees "Order Confirmed!", the summary, **and nothing else** — no download, no Kindle button, no account hint (the hint lives inside the hidden panel, `:190-195`). (Edge: if a guest browser still holds a stale `refresh_token`, the 401 interceptor path can redirect to `/auth/login`, `frontend/lib/api.ts:88-120`; not reproduced.)
4. **Confirmation email contains no links.** `OrderEmailService.sendOrderConfirmation` sends order number, items, totals, and — for digital — the sentence *"Your download link(s) will arrive in a separate email shortly."* (`payments/order-email.service.ts:67-70`). It includes no download link, no order link, no account prompt (`:88-139`). **No code sends that "separate email"**: a repo-wide search of `backend/src` for download-link emails finds only that sentence plus unrelated strings (the policy template and setup copy at `setup/policy-templates.ts:91-92`, `setup/setup.service.ts:128,144` describe it too). So the email promises something nothing delivers — for guests **and** logged-in buyers. (Logged-in buyers still reach downloads through the account page; guests have no path.)
5. **Net result at purchase:** the guest has paid, tokens exist in the DB, and **the guest cannot see or obtain any of them.** The only thing they hold is the confirmation URL (order UUID), which renders no downloads.

### G.3 Later (days/weeks after)

- **No guest library, no order lookup, no magic link.** Searched the backend for any email+order-number lookup, magic-link/token-by-email, or claim route: none exists. Every downloads-listing endpoint requires `JwtAuthGuard`: `GET /digital-products/my-downloads` (`digital-products.controller.ts:154-158`, filters `user_id = me`, `digital-products.service.ts:306-320`) and `GET /orders/:orderId/downloads` (`:141-149`). `GET /orders/my` is also `JwtAuthGuard` and filters by `user_id` (`orders.controller.ts:55-61`, `orders.service.ts:305-307`), so guest orders never appear.
- **The one thing that still works:** re-opening `/order-confirmation?order=<uuid>` shows the order summary (it carries `email`, customer name and shipping address for physical items — decrypted, `orders.service.ts:645-666` — to anyone holding the UUID; see G.6) but still no downloads.
- **Download tokens expire after 30 days** (`digital-products.service.ts:264-265`) and renewal ("Request renewal", `DigitalDownloadsPanel.tsx:146-154`) posts to `POST /digital-products/downloads/:id/regenerate`, which requires a backstage session with `digital.deliver` (`digital-products.controller.ts:197-206`) — so even a logged-in customer's button fails (G.6), and a guest cannot reach it at all.
- **Practical recovery for a guest today:** email the shop owner; an admin can regenerate/extend tokens in backstage and must hand over a link manually. The admin-side `POST /digital-products/orders/:orderId/downloads` (`:127-136`) can mint new tokens (note: it creates *additional* `DigitalDownload` rows, it does not reuse existing ones).

### G.4 Which guards protect what

| Endpoint | Guard | Guest reachable? |
|---|---|---|
| `POST /orders` | `OptionalJwtAuthGuard` (`orders.controller.ts:35`) | Yes (needs caps, G.1) |
| `GET /orders/:id` | `OptionalJwtAuthGuard` (`:96`) | **Yes** — any caller holding the UUID of a `user_id = null` order |
| `GET /orders/number/:orderNumber` | `OptionalJwtAuthGuard` (`:104`) | **No — looks broken for guests** (see G.6 #3) |
| `GET /orders/my` | `JwtAuthGuard` | No |
| `GET /digital-products/orders/:id/downloads` | `JwtAuthGuard` + owner/`digital.deliver` | No |
| `GET /digital-products/my-downloads` | `JwtAuthGuard` | No |
| `GET /digital-products/download/:token`, `/validate/:token` | none | Yes — token is the credential |
| `POST /kindle/send` | class-level `JwtAuthGuard` (`kindle.controller.ts:22`) + `download.user_id === user.id` (`kindle.service.ts:248-250`) | **No** |
| `POST /payments/create-intent`, `capture-paypal` | `OptionalJwtAuthGuard` | Yes |

### G.5 Linking guest orders to an account later — **not implemented**

- `Order.user_id` is set only at order creation, from the JWT (`orders.service.ts:166`). No code updates `user_id` on existing orders: every `order.update/updateMany` in `backend/src` only touches status/payment/fulfilment fields (`orders.service.ts:369,429,506,563`; `payments.service.ts:162,278,333`). `DigitalDownload.user_id` is likewise set only at token creation (`digital-products.service.ts:278`).
- Registration (`auth/auth.service.ts:52-127`) creates the user and sends a verification email; it does not look at orders. Login does not either. There is no claim route.
- **Consequence:** a guest who buys, then registers with the same email, still has an empty order list and empty library. Their guest orders and tokens stay orphaned (`user_id = null`) forever.
- **Useful building block that already exists:** accounts require email verification before login (`auth.service.ts:158-160`, `:215`), and `User.email` is unique (`:60-67`). A verified-email match could therefore serve as proof of ownership for a claim — but note guest `Order.email` is whatever was typed at checkout (`orders.service.ts:168`) with **no case-normalization seen** at order creation (UNVERIFIED whether the DTO lowercases it; `forgotPassword` does lowercase, `auth.service.ts:701-702`) and Stripe/PayPal do not verify it, so a claim must only run on exact normalized match to a *verified* account email.

### G.6 Gaps, dead ends and bugs (all from reading code)

1. **Guest buyer receives nothing after paying** — no downloads on the confirmation page (JwtAuthGuard 401 → panel renders null), no link in email. *Dead end #1.* (`digital-products.controller.ts:141-149`, `DigitalDownloadsPanel.tsx:64-65`, `order-email.service.ts:67-70`.)
2. **Email promises a "separate email" that no code sends** (`order-email.service.ts:68`). Affects all digital buyers.
3. **`GET /orders/number/:orderNumber` denies guests:** the check is `order.user_id !== userId` (`orders.service.ts:347`); for a guest order that is `null !== undefined` → `true` → 403. (`findById` handles this correctly with separate branches, `:322-328`.) Unused by the frontend today (no caller found in `frontend/`), so latent. Not run — reasoning from the code.
4. **Orphaned guest purchases after registration** (G.5). *Dead end #2.*
5. **Order UUID is a bearer credential exposing PII.** For a guest order, `GET /orders/:id` returns email, customer name and decrypted shipping address to any unauthenticated caller who knows the UUID (`orders.service.ts:322-331,645-666`). UUIDs are unguessable, but the Stripe success URL, browser history, referrers and shared screenshots carry it. Worth a conscious decision before building anything that makes order links more shareable.
6. **Payment endpoints accept guest orders from anyone with the order ID** (`payments.service.ts:103-106,197-200,252-255`; the comment at `:252` says so explicitly). Low risk (paying someone else's order), noted for completeness.
7. **"Request renewal" is broken for customers.** The button posts to `/api/digital-products/downloads/:id/regenerate` using `localStorage.access_token` (`DigitalDownloadsPanel.tsx:73-76`), but the endpoint demands a **backstage** session plus `digital.deliver` (`digital-products.controller.ts:197-206`). A customer session gets 403; the button silently does nothing visible (`if (res.ok)` only). Affects logged-in customers too. UNVERIFIED by execution.
8. **Download tokens vs limit** — a guest who somehow got a link could burn all 5 downloads for the order (the token is unauthenticated and uncounted by IP); no rate limit on `/download/:token` (`@nestjs/throttler` installed but unused, per §1). Applies equally to logged-in buyers.
9. **Guest cart merge on login — corrected: it does NOT drop digital items (earlier draft was wrong).** Full read of `cart/cart.service.ts:292-347` (`mergeCart`): for each guest item, if the user's cart **already holds that product** (`existingItem`, `:316-320`), physical quantities are summed (`:322-326`) and a non-physical guest item is simply left behind to be deleted with the guest cart (`:328`) — harmless, because the user cart already has that item at qty 1. If the user's cart does **not** have the product (`else`, `:329-338`), the guest item is **moved** to the user cart by re-pointing its `cart_id`/`user_id` — this applies to digital, service and physical alike. The guest cart is then deleted (`:342-344`); the moved items are no longer attached to it, so they survive. So a guest who adds an ebook and then signs in keeps it. The frontend calls this after login (`frontend/contexts/AuthContext.tsx:68-76`, non-fatal on failure) via `POST /cart/merge` (`cart.controller.ts:98-108`). Not a gap; no action needed. (Not run; also not checked: the registration flow, which never logs in directly and so would not trigger the merge until the first login.)
10. **Docs drift:** setup copy says buyers get "a timed download link" and "delivered by download link or email after payment" (`setup/setup.service.ts:128,144`) — nothing emails it.

### G.7 What this means for Kindle send and Option C

- **Send to Kindle is unreachable for guests today, doubly:** the route is session-gated (`kindle.controller.ts:22,91-97`) and ownership requires `download.user_id === userId` (`kindle.service.ts:248-250`), which is `null` for guest tokens. And since the confirmation page never shows the panel to a guest (G.2 #3), the Kindle button never appears. (Existing Open Question 7 in §5 should be read with this.)
- **Option C (reader picker + one-time link/QR):**
  - A one-time/short-lived link is a natural fit for guests *if* it is minted from something the guest can hold (see options below). Today the guest has no authenticated surface to mint it from.
  - `download/:token` already works unauthenticated and without cookies, so a device-side link would work for guests without any new session machinery; the missing piece is **getting the guest the token (or a way to mint a device link) in the first place**.
  - The Boss decision that device downloads count against `max_downloads` means a leaked/shared link spends the buyer's allowance — higher stakes for a guest, who has no account to see the count or request renewal (and renewal is broken for everyone, G.6 #7).
  - QR on the confirmation page would only help if the page can show it — which today it cannot for guests.
  - Kindle email push for guests (if wanted) would need the same ownership relaxation as the options below *plus* the housekeeping Boss already approved (rate limit, size check, idempotency), since an unauthenticated-ish send-by-email path is an abuse vector (arbitrary `@kindle.com` addresses from our sender).

### G.8 Options for a proper guest flow

*These are alternatives, not a recommendation; they can be combined. All schema changes must be additive (Live Deployment Policy).*

**Option G1 — Fix the immediate dead end: show downloads on the confirmation page via a capability link**
- Mint the downloads list for a guest order on the confirmation page using the order UUID as credential (same trust level as `GET /orders/:id` today), and add a "Download" link block to the confirmation email (links to `/order-confirmation?order=<id>` or direct `download/:token` URLs — fixing the "separate email" gap).
- *Effort:* small (~1–2 days): relax `getOrderDownloads` for `user_id = null` orders (or add a token-gated variant), send a real download email from `OrderEmailService`, adjust panel for no-session mode (hide "Request renewal"/account hint, or show "Create account").
- *Tradeoffs:* fastest, no schema change, matches what the site already exposes (UUID bearer). Weakest security: anyone with the confirmation URL or the emailed link can spend the download allowance and read the order PII (G.6 #5); no recovery after the 30-day expiry except by emailing the owner. Does nothing for "come back in 3 weeks" unless the email is kept.
- *Option C interaction:* panel can show reader picker + QR/link directly; device link = the existing `download/:token`. Works for guests with no new auth.
- *Download limit:* device downloads decrement the same counter; a guest cannot see it or renew.

**Option G2 — Emailed magic-link library ("get my downloads")**
- Public form: enter purchase email → if any paid orders with digital items exist for that email, email a short-lived signed link (e.g. 30–60 min, single-use, hashed token stored in a new additive table) to a guest library page that lists that email's downloads (and offers fresh tokens/renewal within policy). Always return the same "if we found purchases, we emailed you" message (enumeration-safe, like `forgotPassword`, `auth.service.ts:700-720`). Email also goes out automatically at purchase.
- *Effort:* medium (~3–5 days): new table/migration (additive), endpoints (request link, redeem link, list downloads, mint tokens), guest library page, email template, rate limiting (throttler is installed but unused), tests.
- *Tradeoffs:* solves "later" cleanly and with no password; email possession is the proof of ownership (same trust root as password reset). Risks: link leakage via forwarded email/referrer (mitigate: short expiry, single-use, POST redemption, `Referrer-Policy: no-referrer`); email typos at checkout mean the buyer never gets the link (no verification of guest email at purchase); abuse as an email-spam vector (needs throttling + CAPTCHA — Turnstile already exists via FR-005); the lookup must match `Order.email` case-insensitively (G.5).
- *Option C interaction:* the guest library page is where the reader picker and QR live; the QR encodes a fresh single-use device link minted at click time (not a permanent token).
- *Download limit:* shared per-`DigitalDownload` counter as decided; library can display remaining count; renewal policy still needs a rule (Open Decision 3).

**Option G3 — Post-purchase account claim ("save this purchase to an account") + claim-on-verify**
- On the confirmation page and in the email, offer "Create an account to keep your downloads", pre-filled with the checkout email. When a **verified** account's email equals guest `Order.email` (exact, normalized), re-parent the guest orders and tokens: `order.user_id` and `digital_download.user_id` set to the new user (an update of existing nullable columns — additive-compatible, no schema change needed). Triggers: on email verification, and on login for existing accounts (one-time sweep). Optionally a "set a password" link in the confirmation email for a pre-created passwordless account.
- *Effort:* medium (~2–4 days) for claim-on-verify + UI prompts; more (+1–2 days) if adding a passwordless/pre-created account flow, which touches registration, verification, and Resend sync (`resendBroadcast.syncNewContact`, `auth.service.ts:117-121`).
- *Tradeoffs:* gives guests the full existing experience afterwards — library, order history, **Send to Kindle, Option C** — with no new token-bearing public surface, and fixes the orphaned-orders gap. Only works for buyers willing to make an account (which is what Boss's "ebook downloads depend on seeing prior orders" model already assumes); does nothing for the guest who never returns to register. Security: the claim must require a verified email match — claiming on an *unverified* matching email would let anyone register a victim's address and take their purchases; re-parenting is irreversible without an audit trail (write an `auditLog` entry, `orders.service.ts:375` pattern). Registration already requires verification (`auth.service.ts:158-160`).
- *Option C interaction:* after claim, everything is the logged-in path; before claim, guests still see nothing — so G3 alone leaves the "at time of purchase" dead end unless paired with G1 or G2.
- *Download limit:* unchanged; counters travel with the re-parented rows.

*Combinations that cover both "now" and "later":* G1 (+ real email) for the purchase moment and G3 for long-term access; or G2 alone; or G1+G2. Boss's call.

### G.9 Open decisions for Boss

1. **Which guests should be able to get ebooks at all?** Today it is per-product `guest_purchaseable` (backend default off, admin-form default on) plus the guest role caps. Note the two defaults (G.1): the backend/DB default is false, but the admin form pre-selects "Open — guests may purchase" for new products, so ebooks created in the admin UI are guest-buyable unless the owner changes it. Should the new-product default stay "Open", become "Members only" (and should the schema/PRD be reconciled — PRD 09 says `@default(true)`, schema says `false`), or should guest checkout for digital goods be removed in favour of "log in/register first" (as is already enforced for free digital, `payments.service.ts:272-276`)? Requiring login would sidestep most of G.2–G.5 at the cost of conversion.
2. **At purchase:** is it acceptable that the confirmation URL (order UUID) alone grants downloads and shows order PII, or should downloads on that page need a stronger credential (e.g. a separate unguessable download-access token distinct from the order UUID)?
3. **Later access:** magic-link library (G2), account-claim (G3), or both? And what is the renewal rule — can a guest self-renew an expired/exhausted token (and how many times), or only by contacting the owner? (The existing self-service button is broken for customers regardless, G.6 #7.)
4. **Email as proof of ownership:** are you comfortable with "can receive mail at the purchase address" as sufficient, given guest emails are unverified at checkout and typos are possible (consider a confirm-email field or sending the first download email as the verification)?
5. **Download allowance for devices and guests:** with device downloads counting against `max_downloads`, should the allowance be larger, per-file, or reset on renewal for guests? Should link-opening by email scanners/previews be prevented from consuming downloads (`download/:token` is a plain GET that counts on any fetch, `digital-products.service.ts:422-428`)?
6. **Kindle/Option C for guests:** keep Send-to-Kindle account-only (guests get downloads and the device link only), or extend it to guests with abuse controls? (Relates to §5 Q7.)
7. **Fix scope:** should the unsent "separate email" (G.6 #2), the broken `orders/number` guest check (G.6 #3), the broken "Request renewal" button (G.6 #7) and the `guest_purchaseable` default/PRD mismatch (G.1) be folded into this work or tracked as separate bugs in `docs/bugs/`?

### G.10 Not verified

- Nothing here was executed; no live guest purchase, webhook, or email was observed. The "separate email" claim: I searched the whole repo (excluding `node_modules`, `.next`, `dist`, `.git`, `docs`) for "separate email", "download link(s)", `sendDownload` and download-link-by-email patterns. The only hits are `backend/src/payments/order-email.service.ts:68-69` (the promise itself), copy text (`backend/src/setup/policy-templates.ts`, `backend/src/setup/setup.service.ts`, `backend/scripts/seed-fvr-policies.js:71,128`, `frontend/app/(site)/account/AccountPageClient.tsx:575` "Digital product delivery — sent with your download links"), and download-error strings in `digital-products.service.ts`. **No code that sends a download-link email was found anywhere** (other top-level folders `scripts/`, `deploy/` matched nothing). Still not checked: anything configured outside the repo (e.g. a Resend-side automation/template, Stripe/PayPal receipt settings) and `docs/`, which was excluded as non-executable.
- Whether guest `Order.email` is normalized/validated at order creation (DTO at `orders/dto/create-order.dto.ts:46-49` not re-read for `@Transform`).
- Exact behaviour of the 401 interceptor for guests with a stale refresh token. (Cart-merge behaviour is now fully read and resolved, G.6 #9.)
- How the product page presents the 403 "Login required" to a guest (frontend handling not traced).
- Stripe/PayPal provider-side email collection and receipts (not read).
