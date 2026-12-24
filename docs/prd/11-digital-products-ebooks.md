# PRD 11: Digital Products - eBooks

**Version:** 2.0 (permanent member library — FR-021)
**Date:** 2026-12-23 (v1.1: 2026-01-29)
**Status:** Implemented on branch `feat/fr-021-ereader-delivery` (not yet deployed)

> **v2.0 supersedes the download-token model.** Digital products are **members-only** and are
> delivered through a **permanent member library**: one entitlement per (member, title),
> **no expiry and no download-count limit**, authenticated downloads (no shareable links),
> plus a safety net (download log, daily rate limit, optional per-product cap, staff anomaly
> report). Sections below that describe per-purchase download limits, 7-day expiring links,
> `Download` token tables, renewal, or emailed links are **historical** and marked as such.
> Design record and decisions: `docs/feature-requests/FR-021-ereader-delivery-nook-and-others.md`.

**Parent:** [Master PRD](./00-master-prd.md)
**Related**: [PRD 03: Ecommerce](./03-ecommerce.md)

## Overview

This document defines the digital product functionality for AECMS, specifically focusing on eBook distribution with personalization, download delivery, and "Send to Kindle" functionality.

## Product Type: eBook (MVP)

### Requirements

**File Formats**: EPUB and/or PDF
**File Size**: Maximum 16 MB per file
**Multiple Formats**: A single eBook product can have master files in multiple formats (e.g., EPUB + PDF)
**Delivery Methods** (all require a signed-in member who owns the title — see "Member Library"):
1. Direct download (personalized with the account name) - member selects format
2. Send to Kindle (via email delivery) - works with both EPUB and PDF
3. "Send to my e-reader" picker (v2.0): per-reader guides (NOOK, Kobo, PocketBook, Boox, Apple Books, Google Play Books) and a one-time device link / QR code for opening the file in a device browser

### eBook Product Fields

```typescript
model Product {
  // ... existing product fields

  // Digital product specific
  product_type         ProductType  @default(physical)
  digital_files        DigitalProductFile[]  // Multiple format support
  personalization_enabled Boolean   @default(false)  // (per file in the implementation: digital_product_files.personalization_enabled)
  digital_download_cap Int?         // v2.0: optional lifetime cap on deliveries per buyer; NULL = unlimited
  guest_purchaseable   Boolean      // v2.0: always false for digital (members-only)
  // v2.0: there is NO per-product Kindle on/off flag in the implementation, and NO
  // download_limit / access_duration_days — access is permanent and unlimited.
}

model DigitalProductFile {
  id                  String   @id @default(uuid())
  product_id          String
  product             Product  @relation(fields: [product_id], references: [id], onDelete: Cascade)
  format              FileFormat
  file_id             String   // Reference to Media storage
  file                Media    @relation(fields: [file_id], references: [id])
  file_size_bytes     Int
  personalization_tested Boolean  @default(false)  // Tested during product creation
  created_at          DateTime @default(now())

  @@unique([product_id, format])  // One file per format per product
  @@index([product_id])
}

enum ProductType {
  physical      // Shipped product
  digital       // eBook, PDF, etc.
  subscription  // Future: recurring
}

enum FileFormat {
  epub
  pdf
  // Future: audiobook formats only (no MOBI - Amazon auto-converts EPUB)
}
```

## Member Library (v2.0 — current delivery model)

### Members-only checkout
- A cart containing any digital product cannot be checked out by a guest: order creation, payment-intent creation and the free-order path all refuse with "An account is required to purchase digital products". The shared rule lives in `orders/digital-account-policy.ts`.
- Guests may still **add** digital items to the cart (checkout prompts sign-in/registration; the cart merges on login).
- Digital products are forced to `guest_purchaseable = false` on create/update and the admin form locks "Purchase Access" to "Members only". `GET /orders/number/:n` is closed to guests.
- Existing guest digital orders are **not** auto-linked to accounts; `backend/scripts/report-guest-digital-orders.js` lists them (read-only) so staff can match them by email.

### Entitlements
- `digital_entitlements`: unique `(user_id, product_id)`, `order_id`, `source` (`purchase` | `backfill`), `granted_at`, `revoked_at`, `revoked_reason`.
- **Granted** when an order containing the title is paid (Stripe webhook, PayPal capture/reconcile, free order). Idempotent. A guest order is never granted (audit event `digital.guest_order_unentitled`).
- **Never expires and has no download count.** Re-purchase after a refund re-activates it.
- **Revoked** when the order is refunded (refund endpoint) or staff set a paid order to `refunded`/`cancelled` (`PATCH /orders/:id/status`) — unless another paid, non-refunded order of the same member still covers the title.
- The library self-heals: a paid order missing its entitlement (payment landed around a deploy) is granted when the library loads; a **revoked** entitlement is never silently restored.
- The migration backfills entitlements from paid orders and from legacy `digital_downloads` rows (idempotent). Legacy tables/columns (`digital_downloads`, `digital_product_files.max_downloads`) are kept until a later cleanup.

### Delivery pipeline (every channel)
`entitled (not revoked)` → `per-product cap (optional, lifetime successful deliveries)` → `daily rate limit` → `deliver` → `log`. Channels: `download`, `kindle`, `device_link`.

- **In-app download:** `GET /digital-products/library` lists titles; `GET /digital-products/library/files/:fileId/download` is an authenticated request with **no URL/token**. Personalised copies are stamped with the **account's** name (first + last, else the account email) — never a request parameter. Order number comes from the entitlement's order; date from `granted_at`.
- **Daily rate limit:** default **10 successful deliveries per member per title per rolling 24 h** (ISM `digital.daily_download_limit`, env `DIGITAL_DAILY_DOWNLOAD_LIMIT`). Over the limit → HTTP 429, a log row, and one audit event (`digital.rate_limited`) per window.
- **Optional cap:** `products.digital_download_cap` (admin ProductForm). Over the cap → 403 `cap_reached`. Blank = unlimited (recommended).
- **Log:** `digital_download_logs` — user, product, file, format, channel, success, failure reason (`not_entitled`, `rate_limited`, `cap_reached`, `delivery_failed`, `email_failed`, `too_large`), **hashed IP**, truncated user agent.
- **Staff anomaly report:** `GET /digital-products/anomalies` (`digital.deliver`, backstage): ≥3 rate-limit refusals in 7 days, ≥25 deliveries in 24 h, ≥3 distinct IP hashes on one title in 24 h. Shown on the admin order page.
- **Upload limit:** 16 MB per file (applies to all digital files for now).

### Send to Kindle (v2.0)
`POST /kindle/send { fileId, kindleDeviceId? | kindleEmail?, requestId? }` — same gate/log as downloads (channel `kindle`), 5 sends/minute per user (module-local throttler, per-instance memory), personalised buffer ≤ 16 MB, optional `requestId` for idempotency (`kindle_send_attempts`; a repeated id returns the stored outcome, failed attempts may be retried up to 3 times). Device emails are encrypted (`kindle_devices.kindle_email_enc`, dual-written with the legacy plaintext column during the two-deploy rollout; backfill: `scripts/encrypt-kindle-emails-backfill.js`). The sender address is the ISM key `email.kindle_from` (when unset, the email provider's default sender is used); it must be on the customer's Amazon Approved Personal Document E-mail List.

### Device links — "Get it on your device" (Option C)
- A signed-in owner mints a link (`POST /digital-products/library/files/:fileId/device-link`): same gate (channel `device_link`). Link = `<APP_URL>/get/<token>`, **15-minute** TTL, **single use**, 24 random bytes (base64url); only the **SHA-256 hash** is stored (`digital_delivery_links`); minting again supersedes the owner's unused links for that file.
- `GET /digital-products/device-links/:token` is a **read-only** landing lookup (title, format, expiry): scanners and previews cannot consume the link. The page `/get/[token]` renders a plain HTML `<form method="post">` (works in minimal e-reader browsers), is `noindex`, `no-referrer`, `no-store`, and disallowed in `robots.txt`.
- `POST /digital-products/device-links/:token/redeem` is the only step that releases the file: it re-checks entitlement, cap and the daily rate limit for the link's owner, builds the account-personalised file, then consumes the link atomically (`UPDATE … WHERE consumed_at IS NULL AND superseded_at IS NULL AND expires_at > now`), so concurrent redeems yield exactly one file; logs channel `device_link`. Public routes are throttled per IP.
- **No download token URL appears in emails, QR codes or messages other than these short-lived device links.** The order confirmation email links to the account library.
- Per-reader guide steps are **only** those confirmed from official sources (FR-021 §3); anything else is shown as "not verified". Whether a given e-reader's browser can use a device link is untested **until members confirm it** (see next section); the hands-on device matrix is still pending.
- The picker sends the chosen reader id when minting (`POST …/device-link` body `{ readerId? }`, validated against the known list `backend/src/digital-products/device-link-methods.ts`; optional, so older clients keep working). It is stored in `digital_delivery_links.reader_id`.

### Device-link verification (FR-021, 2026-12-24)
Each device-link method — NOOK tablet, Kobo, PocketBook, Boox, Apple Books, Google Play Books, Other (not Kindle: email; not NOOK GlowLight: no link) — is **untested until a member confirms it works**. While untested the UI says "Untested on <reader> — it may not work" and keeps the "link is untested" guide step; once verified both go away **for everyone**. Steps with other caveats (USB copy, format support, EPUB on iPhone, upload limits) are unaffected.

- **Asking.** When a link minted for an unverified method is redeemed (the atomic consume succeeded), one `device_link_confirmations` row is created for that link (unique per link → one answer per link) and the member is asked "Did it arrive and open?" in two places: an **in-app prompt** in the library (authenticated, answered with Yes/No) and a **short email** with one opaque link to `/confirm-delivery/<token>` (max 3 such emails per member per day; the in-app prompt is always created). Answers are accepted for 7 days. Links minted without a reader id (older clients) or for a verified method create no prompt.
- **Counting.** The first "yes" for a method sets `device_link_method_status.verified_at` (compare-and-set; later yes answers are kept as evidence only). A "no" never verifies; it is stored, audited (`device_link.confirmed_no`) and flagged in the admin panel. A confirmation can only exist for a real, consumed link of the answering member; in-app answers must belong to the signed-in user (a foreign or unknown id is a 404), and an answer is set exactly once (`UPDATE … WHERE answer IS NULL AND expires_at > now`).
- **Emailed link.** 24 random bytes, only the SHA-256 is stored, bound to its confirmation row, 7-day expiry, single use. `GET` (landing) is read-only and records nothing — mail scanners prefetch links — only the Yes/No button POSTs. The page is `noindex`, `no-referrer`, `no-store`, disallowed in `robots.txt`. The email contains the title and reader name only.
- **Public status.** `GET /digital-products/device-link-methods` → `{ methods: { <readerId>: boolean } }` — ids and booleans only. The UI treats a failed request as "unverified".
- **Admin** (backstage session + `digital.deliver`, Owner and Admin): Digital Files tab of the media library shows each method's status, yes/no/waiting counts, "no" answers in the last 30 days (flagged), a "new" badge for recent verifications, the recent-answer history (reader, answer, channel, time — no member identifiers) and a **Reset** button (`POST /digital-products/device-link-methods/:readerId/reset`) that un-verifies a method (history is kept; a later "yes" can verify it again). Notifications: the audit log (`device_link.method_verified`, `device_link.confirmed_no`, `device_link.method_reset`), the admin panel, and an email to the Owner and every holder of `digital.deliver` (same recipient pattern as the registration-approval email; sent when a method is verified and for the first "no" per method per 24 h; no new setting). A reset ignores "yes" answers on confirmations created before it (kept as history).
- **Source of truth:** the table `device_link_method_status` (not a settings key) — see FR-021 "Device-link verification" for the reasoning.

## eBook Product Creation & Testing

### Product Creation Workflow

When creating a digital product (eBook), the admin follows this workflow:

**Step 1: Create Product (Basic Info)**
- Enter product details (title, description, price, etc.)
- Select product type: **Digital**
- Enable/disable personalization
- Enable/disable Kindle delivery
- Set download limits

**Step 2: Upload Master Files**

Admin uploads one or more master files in different formats:

```
┌─────────────────────────────────────────────┐
│ Digital Files                                │
├─────────────────────────────────────────────┤
│ Format: [EPUB ▼]                            │
│ [Choose File] master-book.epub              │
│ [Upload]                                    │
│                                             │
│ ✅ EPUB uploaded (2.4 MB)                   │
│    [Test Personalization] [Remove]          │
│                                             │
│ ─────────────────────────────────────────   │
│                                             │
│ Format: [PDF ▼]                             │
│ [Choose File] master-book.pdf               │
│ [Upload]                                    │
│                                             │
│ ✅ PDF uploaded (5.1 MB)                    │
│    [Test Personalization] [Remove]          │
│                                             │
│ [+ Add Another Format]                      │
└─────────────────────────────────────────────┘
```

**Step 3: Test Personalization (Per Format)**

For each uploaded file, admin clicks **Test Personalization**:

1. System generates test personalized version with sample data:
   ```
   Customer Name: Test Customer
   Purchase Date: 2026-01-29
   Order Number: TEST-00000
   ```

2. System processes file (personalizes EPUB or stamps PDF)

3. Admin downloads test file to review:
   - Check that personalization appears correctly
   - Verify file opens in reader/Kindle
   - Confirm formatting is preserved

4. If test successful → Mark as validated ✅
5. If test fails → Admin can re-upload corrected master file

**Step 4: Validation & Save**

- All formats must have successful personalization test
- Cannot publish product until all files tested
- System stores validation timestamp

### Personalization Testing Implementation

```typescript
async function testPersonalization(productId: string, format: FileFormat) {
  const file = await prisma.digitalProductFile.findUnique({
    where: { product_id_format: { product_id: productId, format } }
  })

  // Generate test personalized file
  const testData = {
    customerName: 'Test Customer',
    purchaseDate: new Date(),
    orderNumber: 'TEST-00000',
    customerEmail: 'test@example.com'
  }

  let personalizedBuffer: Buffer

  if (format === 'epub') {
    personalizedBuffer = await personalizeEpub(file.file.path, testData)
  } else if (format === 'pdf') {
    personalizedBuffer = await personalizePdf(file.file.path, testData)
  }

  // Store test file temporarily (1 hour expiry)
  const testToken = generateSecureToken()
  await storeTemporaryFile(testToken, personalizedBuffer, '1h')

  // Mark as tested
  await prisma.digitalProductFile.update({
    where: { id: file.id },
    data: { personalization_tested: true }
  })

  // Return download URL for admin
  return {
    testDownloadUrl: `/admin/test-downloads/${testToken}`,
    expiresIn: '1 hour'
  }
}
```

**Validation Rules:**
- Cannot publish product without at least one tested format file
- Re-uploading a file resets `personalization_tested` to false
- Admin dashboard shows warning if files not tested

## eBook Personalization (Stamping)

### Purpose
Personalize each eBook with customer information to:
- Discourage piracy/sharing
- Create sense of ownership
- Track distribution

### Personalization Process

**Customer Information to Stamp**:
- Customer name: `{customer.firstName} {customer.lastName}`
- Purchase date: `Purchased on {date}`
- Order number: `Order #{orderNumber}`
- Optional: Customer email (for contact if found on piracy sites)

### EPUB Personalization

**EPUB Front Page Modification**:

1. **Extract EPUB Structure**:
   - EPUB is a ZIP archive containing HTML/XHTML files
   - Locate first content file (usually `OEBPS/Text/titlepage.xhtml` or `OEBPS/Text/chapter01.xhtml`)

2. **Inject Personalization HTML**:
   ```html
   <div class="personalization-stamp" style="page-break-after: always; text-align: center; padding: 2em 0;">
     <h2>This book belongs to:</h2>
     <h3>{Customer Name}</h3>
     <p>Purchased on {Purchase Date}</p>
     <p>Order #{Order Number}</p>
     <p style="font-size: 0.8em; color: #666;">
       This eBook is for personal use only.
       Unauthorized distribution is prohibited.
     </p>
   </div>
   ```

3. **Repackage EPUB**:
   - Modify content file with personalization
   - Re-zip as valid EPUB
   - Store personalized copy temporarily

**Technical Implementation**:

```typescript
// Node.js EPUB processing
import AdmZip from 'adm-zip'
import { JSDOM } from 'jsdom'

async function personalizeEpub(
  originalEpubPath: string,
  customer: Customer,
  order: Order
): Promise<Buffer> {
  // 1. Extract EPUB
  const zip = new AdmZip(originalEpubPath)
  const zipEntries = zip.getEntries()

  // 2. Find content.opf to locate first content file
  const contentOpf = zipEntries.find(e => e.entryName.includes('content.opf'))
  const opfContent = contentOpf.getData().toString('utf8')

  // Parse OPF to find spine/first item
  const firstContentFile = parseFirstContentFile(opfContent)

  // 3. Extract and modify first content file
  const contentEntry = zipEntries.find(e => e.entryName.includes(firstContentFile))
  const contentHtml = contentEntry.getData().toString('utf8')

  // 4. Inject personalization
  const dom = new JSDOM(contentHtml)
  const body = dom.window.document.querySelector('body')

  const stamp = `
    <div class="aecms-personalization" style="page-break-after: always;">
      <h2>This book belongs to:</h2>
      <h3>${customer.firstName} ${customer.lastName}</h3>
      <p>Purchased on ${formatDate(order.createdAt)}</p>
      <p>Order #${order.orderNumber}</p>
      <p>This eBook is for personal use only.</p>
    </div>
  `

  body.innerHTML = stamp + body.innerHTML

  // 5. Update ZIP entry
  zip.updateFile(contentEntry.entryName, Buffer.from(dom.serialize()))

  // 6. Return personalized EPUB as buffer
  return zip.toBuffer()
}
```

**Libraries**:
- `adm-zip`: EPUB (ZIP) manipulation
- `jsdom`: HTML parsing/modification
- `epub-gen`: Alternative EPUB generation library

### PDF Personalization

**PDF Stamp Implementation**:

```typescript
import { PDFDocument, rgb } from 'pdf-lib'

async function personalizePdf(
  originalPdfPath: string,
  customer: Customer,
  order: Order
): Promise<Buffer> {
  // 1. Load PDF
  const existingPdfBytes = await fs.readFile(originalPdfPath)
  const pdfDoc = await PDFDocument.load(existingPdfBytes)

  // 2. Create personalization page
  const page = pdfDoc.insertPage(0) // Insert as first page
  const { width, height } = page.getSize()

  // 3. Add personalization text
  page.drawText('This book belongs to:', {
    x: width / 2 - 100,
    y: height / 2 + 100,
    size: 18,
    color: rgb(0, 0, 0)
  })

  page.drawText(`${customer.firstName} ${customer.lastName}`, {
    x: width / 2 - 120,
    y: height / 2 + 60,
    size: 24,
    color: rgb(0, 0, 0)
  })

  page.drawText(`Purchased on ${formatDate(order.createdAt)}`, {
    x: width / 2 - 80,
    y: height / 2 + 20,
    size: 12,
    color: rgb(0.4, 0.4, 0.4)
  })

  page.drawText(`Order #${order.orderNumber}`, {
    x: width / 2 - 60,
    y: height / 2 - 10,
    size: 12,
    color: rgb(0.4, 0.4, 0.4)
  })

  page.drawText('This eBook is for personal use only.', {
    x: width / 2 - 90,
    y: height / 2 - 60,
    size: 10,
    color: rgb(0.6, 0.6, 0.6)
  })

  // 4. Save personalized PDF
  const pdfBytes = await pdfDoc.save()
  return Buffer.from(pdfBytes)
}
```

**Libraries**:
- `pdf-lib`: PDF manipulation and text insertion
- Alternative: `pdftk` or `ghostscript` via child process

**Performance**:
- Process on-demand (not pre-generate)
- Cache personalized files for 24 hours
- Generate during checkout completion webhook
- Async job queue (Bull/BullMQ)
- Both EPUB and PDF processed in parallel for same order

## Download Delivery — HISTORICAL (superseded by "Member Library" in v2.0)

*The per-purchase token model below (5 downloads per format, 7-day expiry, emailed links, `Download` table) is no longer how AECMS works. It is kept only as design history.*

### Download Flow

1. **Purchase Completed**:
   - Stripe/PayPal/Amazon Pay webhook confirms payment
   - Order status → "Completed"
   - Trigger eBook personalization job(s)

2. **Personalization Job(s)**:
   - Fetch original files from storage (EPUB, PDF, or both)
   - Personalize each format with customer info
   - Store personalized files temporarily (24h TTL)
   - Send download ready email with all available formats

3. **Download Links** (Multiple Formats):
   - Email contains secure download links for each format
   - Customer order page shows:
     ```
     [Download EPUB] (3/5 downloads remaining)
     [Download PDF]  (5/5 downloads remaining)
     ```
   - URL format: `/downloads/{secureToken}/{format}`
   - Token expires after 7 days (configurable)
   - Download limit: 5 downloads per purchase **per format** (configurable)
   - Each format has independent download counter

4. **Download Endpoint**:
   ```typescript
   GET /api/downloads/:token

   // Verify token, check download limit, stream file
   async function downloadDigitalProduct(token: string) {
     const download = await prisma.download.findUnique({
       where: { token },
       include: { order: true, product: true }
     })

     if (!download) throw new NotFoundException()
     if (download.expiresAt < new Date()) throw new ForbiddenException('Link expired')
     if (download.downloadCount >= download.downloadLimit) {
       throw new ForbiddenException('Download limit reached')
     }

     // Get personalized file
     const fileBuffer = await getPersonalizedEpub(download.order.id, download.product.id)

     // Increment download count
     await prisma.download.update({
       where: { id: download.id },
       data: { downloadCount: { increment: 1 } }
     })

     // Log download in audit trail
     await auditLog.create({
       action: 'digital_product_downloaded',
       userId: download.order.customerId,
       metadata: {
         orderId: download.order.id,
         productId: download.product.id,
         downloadCount: download.downloadCount + 1
       }
     })

     // Stream file
     return {
       buffer: fileBuffer,
       filename: `${download.product.slug}.epub`,
       contentType: 'application/epub+zip'
     }
   }
   ```

### Database Schema

```typescript
model Download {
  id              String      @id @default(uuid())
  token           String      @unique // Secure random token (same for all formats of same order)
  order_id        String
  order           Order       @relation(fields: [order_id], references: [id])
  product_id      String
  product         Product     @relation(fields: [product_id], references: [id])
  format          FileFormat  // epub, pdf
  download_count  Int         @default(0)
  download_limit  Int         @default(5)
  expires_at      DateTime    // 7 days from creation
  created_at      DateTime    @default(now())

  @@unique([token, format])  // One download record per format
  @@index([order_id])
  @@index([token])
}
```

**Note**: Multiple Download records are created per order (one per available format), but they share the same token. The URL includes format parameter to specify which file to download.

## Kindle Device Management

### Storing Kindle Device Addresses

Users can save multiple Kindle device email addresses with friendly names:

```typescript
model KindleDevice {
  id              String   @id @default(uuid())
  user_id         String
  user            User     @relation(fields: [user_id], references: [id], onDelete: Cascade)
  friendly_name   String   // e.g., "My Kindle Paperwhite", "iPad Kindle App"
  kindle_email    String   // e.g., "johndoe_123@kindle.com"
  is_default      Boolean  @default(false)
  created_at      DateTime @default(now())
  last_used_at    DateTime?

  @@index([user_id])
}
```

### Device Management UI

**User Account Settings → Kindle Devices**:
```
┌─────────────────────────────────────────────┐
│ My Kindle Devices                            │
├─────────────────────────────────────────────┤
│ ✓ My Kindle Paperwhite (Default)           │
│   johndoe_123@kindle.com                    │
│   [Edit] [Remove] [Set as Default]         │
│                                             │
│ iPad Kindle App                             │
│   johndoe_456@kindle.com                    │
│   [Edit] [Remove] [Set as Default]         │
│                                             │
│ [+ Add New Kindle Device]                   │
└─────────────────────────────────────────────┘
```

### Add Device Flow

**When user clicks "Add New Kindle Device"**:
```
┌─────────────────────────────────────────────┐
│ Add Kindle Device                            │
├─────────────────────────────────────────────┤
│ Device Name (friendly):                     │
│ [_____________________________]             │
│ (e.g., "My Kindle", "iPad", "Phone")       │
│                                             │
│ Kindle Email Address:                       │
│ [__________________@kindle.com]             │
│                                             │
│ Find your Kindle email:                     │
│ 1. Go to amazon.com/mycd                    │
│ 2. Click "Devices"                          │
│ 3. Find email for your device               │
│                                             │
│ ☐ Set as default device                    │
│                                             │
│ [Cancel]  [Add Device]                      │
└─────────────────────────────────────────────┘
```

## Send to Kindle Feature

### Overview

Enhanced implementation with device management:
1. Customer requests "Send to Kindle"
2. Guide customer through Amazon account setup (first time only)
3. Customer selects from saved devices or adds new device
4. Customer selects format (EPUB or PDF)
5. System sends file to selected Kindle device via email

### Implementation Flow

#### Step 1: Customer Initiates

**UI (on order confirmation page)**:
```
┌────────────────────────────────────────────┐
│ Order #12345 - Completed                   │
├────────────────────────────────────────────┤
│ eBook: "Your Book Title"                   │
│                                            │
│ Available Formats:                         │
│ [Download EPUB] [📧 Send to Kindle]       │
│ [Download PDF]  [📧 Send to Kindle]       │
│                                            │
│ Downloads: 5 remaining per format          │
│ Link expires: Feb 5, 2026                  │
└────────────────────────────────────────────┘
```

**Click "Send to Kindle" triggers modal**:
```
┌────────────────────────────────────────────┐
│ Send to Kindle                             │
├────────────────────────────────────────────┤
│ Step 1: Add our email to your Amazon      │
│ account's approved list                    │
│                                            │
│ 1. Go to amazon.com/mycd                  │
│ 2. Under "Personal Document Settings"     │
│ 3. Add this email to "Approved Personal   │
│    Document E-mail List":                  │
│                                            │
│    kindle@aecms.yourdomain.com            │
│    [Copy Email]                            │
│                                            │
│ [I've Added the Email]                    │
└────────────────────────────────────────────┘
```

#### Step 2: Select Device & Format

**After customer confirms approval (or skips if already approved)**:
```
┌────────────────────────────────────────────┐
│ Send to Kindle                             │
├────────────────────────────────────────────┤
│ Select Format:                             │
│ ◉ EPUB    ○ PDF                           │
│                                            │
│ Select Kindle Device:                      │
│ ◉ My Kindle Paperwhite (Default)          │
│   johndoe_123@kindle.com                   │
│                                            │
│ ○ iPad Kindle App                          │
│   johndoe_456@kindle.com                   │
│                                            │
│ [+ Add New Device]                         │
│                                            │
│ [Cancel]  [Send to Kindle]                │
└────────────────────────────────────────────┘
```

**If user clicks "Add New Device"**:
```
┌────────────────────────────────────────────┐
│ Add Kindle Device                          │
├────────────────────────────────────────────┤
│ Device Name:                               │
│ [_____________________________]            │
│                                            │
│ Kindle Email Address:                      │
│ [__________________@kindle.com]            │
│                                            │
│ Find your Kindle email at:                │
│ amazon.com/mycd → "Devices"               │
│                                            │
│ ☐ Save for future purchases               │
│ ☐ Set as default device                   │
│                                            │
│ [Back]  [Add & Send]                      │
└────────────────────────────────────────────┘
```

#### Step 3: Send Email

**Backend process**:
```typescript
async function sendToKindle(
  orderId: string,
  kindleDeviceId: string,
  format: FileFormat
) {
  // Get Kindle device
  const device = await prisma.kindleDevice.findUnique({
    where: { id: kindleDeviceId },
    include: { user: true }
  })

  if (!device) throw new NotFoundException('Kindle device not found')

  // Validate Kindle email format
  if (!device.kindle_email.endsWith('@kindle.com')) {
    throw new BadRequestException('Invalid Kindle email')
  }

  // Get order and personalized file
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { orderItems: { include: { product: true } } }
  })

  const product = order.orderItems[0].product

  // Get personalized file in requested format
  let fileBuffer: Buffer
  let filename: string
  let contentType: string

  if (format === 'epub') {
    fileBuffer = await getPersonalizedEpub(orderId, product.id)
    filename = `${product.slug}.epub`
    contentType = 'application/epub+zip'
  } else if (format === 'pdf') {
    fileBuffer = await getPersonalizedPdf(orderId, product.id)
    filename = `${product.slug}.pdf`
    contentType = 'application/pdf'
  }

  // Send via SMTP (AWS SES)
  await sendEmail({
    from: 'kindle@aecms.yourdomain.com',
    to: device.kindle_email,
    subject: product.name,
    text: `Your eBook "${product.name}" is attached.`,
    attachments: [
      {
        filename,
        content: fileBuffer,
        contentType
      }
    ]
  })

  // Update device last_used_at
  await prisma.kindleDevice.update({
    where: { id: kindleDeviceId },
    data: { last_used_at: new Date() }
  })

  // Log in audit trail
  await auditLog.create({
    action: 'ebook_sent_to_kindle',
    userId: order.customerId,
    metadata: {
      orderId,
      productId: product.id,
      kindleDeviceId,
      kindleEmail: device.kindle_email,
      format
    }
  })
}
```

### Amazon Kindle Delivery Constraints

**File Size Limits**:
- Amazon accepts personal documents up to **50 MB** via email
- Our 16 MB limit is well within this
- EPUB is converted to AZW3 automatically by Amazon

**Email Setup**:
- Requires dedicated sending email: `kindle@yourdomain.com`
- Must use authenticated SMTP (SPF, DKIM, DMARC)
- Recommendation: Use AWS SES (Simple Email Service) for deliverability

**Delivery Time**:
- Usually within 5-10 minutes
- Customer receives on all registered Kindle devices
- Also available in Kindle library on Amazon

### Save Kindle Email for Future

```typescript
model User {
  // ... existing fields
  kindleEmail  String?  // Customer's Kindle email address
}
```

**Benefit**: On future eBook purchases, pre-fill Kindle email, skip setup steps

## Technical Requirements

### Storage

**Original EPUB Storage**:
- S3-compatible storage (Cloudflare R2, AWS S3)
- Path: `/products/digital/{productId}/original.epub`
- Public: No (private, signed URLs only)

**Personalized EPUB Storage** (temporary):
- Cache layer: Redis or S3 with 24h TTL
- Path: `/products/digital/{productId}/personalized/{orderId}.epub`
- Garbage collection: Auto-delete after 24h

### Email Service (Kindle Delivery)

**Options**:

1. **AWS SES** (Recommended for deliverability):
   - Cost: $0.10 per 1,000 emails
   - For 1,000 ebook sales/month: ~$0.10/month
   - High deliverability, good reputation
   - Easy setup with Kindle

2. **SendGrid**:
   - Free tier: 100 emails/day
   - For low traffic: likely free
   - Good alternative

3. **SMTP via hosting**:
   - May work but lower deliverability
   - Risk of being blocked by Amazon

**Recommendation**: AWS SES (~$1-5/month for low volume)

### File Processing Libraries

**EPUB Processing (Node.js)**:
- `adm-zip`: ZIP manipulation (EPUB is ZIP format)
- `jsdom`: HTML/XML parsing
- `epub-gen`: EPUB creation (if building from scratch)

**PDF Processing (Node.js)**:
- `pdf-lib`: PDF manipulation, text insertion, page creation
- Alternative: `pdfkit` for PDF generation from scratch
- Alternative: `pdftk` via child process (more powerful but requires external binary)

**Alternative Approaches**:
- Python + `ebooklib` (EPUB) + `PyPDF2` (PDF): Robust libraries
- Call from Node via child process or microservice
- Dedicated file processing service if needed

## Security Considerations

### Download Link Security — HISTORICAL for in-app downloads (v2.0 uses authenticated requests, no links); still applies to the short-lived device links

**Secure Token Generation**:
```typescript
import crypto from 'crypto'

function generateSecureDownloadToken(): string {
  return crypto.randomBytes(32).toString('hex')
}
```

**Token Properties**:
- 64-character hex string
- Cryptographically secure random
- One-time use or limited downloads
- Expires after 7 days

### Prevent Unauthorized Access

**Checks**:
1. ✅ Valid token
2. ✅ Token not expired
3. ✅ Download limit not exceeded
4. ✅ Order is paid and completed
5. ✅ Product is digital type
6. ✅ Log all download attempts

### Piracy Mitigation

**Stamping Benefits**:
- Discourages sharing (customer name on file)
- Traceable if found on piracy sites
- Psychological ownership

**Additional Measures** (future):
- DRM (Digital Rights Management) - complex, not MVP
- Watermarking with subtle customer ID
- DMCA takedown process

## User Experience

### Purchase Flow

```
Customer adds eBook to cart
       ↓
Customer completes checkout (Stripe/PayPal/Amazon Pay)
       ↓
Order completed (webhook received)
       ↓
Async job: Personalize EPUB
       ↓
Email: "Your eBook is ready!"
  - Download link (expires in 7 days)
  - "Send to Kindle" button
       ↓
Customer downloads or sends to Kindle
       ↓
Customer can re-download from order history (5x limit)
```

### Order History Integration

**Customer's orders page**:
```
┌────────────────────────────────────────────┐
│ Your Orders                                 │
├────────────────────────────────────────────┤
│ Order #12345 - Jan 28, 2026                │
│                                            │
│ 📚 "Your eBook Title"                     │
│ Status: Completed                          │
│                                            │
│ Available Formats:                         │
│                                            │
│ EPUB                                       │
│ [Download] [📧 Send to Kindle]            │
│ Downloads: 3/5 remaining                   │
│                                            │
│ PDF                                        │
│ [Download] [📧 Send to Kindle]            │
│ Downloads: 5/5 remaining                   │
│                                            │
│ Download links expire: Feb 4, 2026         │
└────────────────────────────────────────────┘
```

## MVP Scope

**Included in MVP**:
- ✅ EPUB product type
- ✅ PDF product type
- ✅ Multiple formats per product (EPUB + PDF)
- ✅ File upload (< 16 MB per file)
- ✅ Personalization/stamping (EPUB and PDF)
- ✅ Personalization testing during product creation
- ✅ Test download generation for creators
- ✅ Permanent member library: entitlements, authenticated unlimited downloads (v2.0)
- ✅ Members-only digital checkout (v2.0)
- ✅ Format selection for downloads
- ✅ Send to Kindle via email (EPUB and PDF), throttled and idempotent (v2.0)
- ✅ Kindle device management (multiple devices with friendly names; emails encrypted at rest)
- ✅ Device selection on Send to Kindle
- ✅ Safety net: download log, daily rate limit (10/title/day), optional cap, anomaly report (v2.0)
- ✅ "Send to my e-reader" picker with one-time device links / QR (v2.0)
- ✅ Account library access (replaces order-history token links)
- ✅ Audit trail logging
- ~~Download limits (5x per format) and 7-day link expiry~~ — retired in v2.0

**Explicitly NOT in MVP**:
- ❌ MOBI format (Amazon converts EPUB automatically)
- ❌ Audio book support
- ❌ DRM encryption
- ❌ Subscription-based access to library
- ❌ Bulk purchases (eBook bundles)
- ❌ Gift purchases with recipient email
- ❌ eBook lending to other users

## Cost Estimates

**For Low Traffic** (< 1,000 eBook sales/month):

| Service | Usage | Cost |
|---------|-------|------|
| Storage (R2) | 10 GB ebooks | $0 (under 10 GB free) |
| Email (AWS SES) | 1,000 Kindle deliveries | $0.10 |
| Processing (CPU) | Personalization jobs | Included in hosting |
| **Total** | | **~$0.10-1/month** |

Essentially free for MVP scale.

## Open Questions

1. ~~Should we support MOBI format (Kindle native) in addition to EPUB?~~ → **NO - MOBI not needed (Amazon auto-converts EPUB). Instead, support PDF as well as EPUB. Each product can have master files in multiple formats. Customers select format to download/send. Each format has download + Send to Kindle buttons.**

2. ~~Should customers be able to update their Kindle email for past purchases?~~ → **YES, implement full Kindle device management. Users store multiple Kindle device addresses with friendly names. On Send to Kindle, users select from saved devices or add new.**

3. ~~Should we offer bundle pricing (buy multiple ebooks at discount)?~~ → **NO - Not in MVP**

4. ~~Should we support gift purchases (send eBook to friend's Kindle)?~~ → **NO - Not in MVP**

5. ~~What happens if personalization fails? Deliver un-personalized with notification?~~ → **Implement comprehensive product creation testing workflow. Master file uploaded → Test personalization → Generate test download for creator review → Validate before product can be published. Cannot publish untested files.**

6. ~~Should we support "lending" eBooks to other users temporarily?~~ → **NO - Not in MVP**

## Success Metrics

- ✅ eBook purchase flow completes in < 2 minutes
- ✅ Personalization completes in < 30 seconds
- ✅ Download links work 99.9% of the time
- ✅ Kindle delivery success rate > 95%
- ✅ Zero security incidents (unauthorized downloads)
- ✅ Customer satisfaction with Kindle delivery > 4.5/5

---

**Last Updated**: 2026-01-29
**Status**: Draft - MVP Feature Specification

**Version History:**
- v2.0 (2026-12-23): Permanent member library (FR-021) — members-only digital checkout, entitlements, unlimited authenticated downloads, safety net, Kindle housekeeping (throttle, idempotency, encrypted device emails, 16 MB), device links. Download-token/expiry/limit/renewal sections marked historical; `kindle_delivery_enabled`, `download_limit`, `access_duration_days` removed from the spec (never implemented as written).
- v1.1 (2026-01-29): Added PDF support, multiple format handling, Kindle device management, product creation testing workflow
- v1.0 (2026-01-28): Initial EPUB-only specification
