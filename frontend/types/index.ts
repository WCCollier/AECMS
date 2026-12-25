// User types
export interface User {
  id: string;
  email: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  role: 'owner' | 'admin' | 'member' | 'guest';
  emailVerified: boolean;
  totpEnabled?: boolean;
  hasBackstageAccess?: boolean;
  createdAt?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthUser {
  id: string;
  email: string;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role: 'owner' | 'admin' | 'member' | 'guest';
  emailVerified: boolean;
  hasBackstageAccess?: boolean;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterData {
  email: string;
  username: string;
  password: string;
  firstName?: string;
  lastName?: string;
  captchaToken?: string;
}

// Media widget type — shared across Articles, Products (and future Pages)
export interface MediaItem {
  id: string;
  url: string;
  order: number;
  is_primary: boolean;
  alt_text?: string | null;
}

// Content types
export interface Article {
  id: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string | null;
  featured_image_url: string | null;
  media: MediaItem[];
  visibility: 'public' | 'logged_in_only' | 'admin_only';
  status: 'draft' | 'published' | 'archived';
  published_at: string | null;
  /** Public payloads carry only id and username: no email, no real name. */
  author: { id: string; username?: string | null } | null;
  tags: Tag[];
  created_at: string;
  updated_at: string;
}

export type PageLayout = 'no_sidebar' | 'sidebar_left' | 'sidebar_right' | 'split_comparison';

export interface PageContent {
  layout: PageLayout;
  zones: {
    main?: object;
    sidebar?: object;
    left?: object;
    right?: object;
  };
}

// Section-based page content (Phase 23)
export type BgMode     = 'traditional' | 'animated';
export type BgMovement = 'fixed' | 'parallax' | 'zoom';
export type BgExit     = 'none' | 'fade' | 'wipe-v' | 'wipe-left' | 'wipe-right' | 'slide-up';

export interface SectionBackground {
  type: 'none' | 'color' | 'gradient' | 'image';

  // Per-type value fields
  colorValue?: string;    // hex e.g. "#1a2b3c"
  gradientValue?: string; // CSS gradient string
  imageValue?: string;    // /uploads/… or https://… URL

  // ── Rendering mode ────────────────────────────────────────────────────────
  // 'traditional' (default) — inline on section div, scrolls with content.
  // 'animated'              — position:fixed slide stack, movement+exit apply.
  mode?: BgMode;

  // imageSize: only when mode==='traditional' and type==='image'
  // 'cover' (default) — fills section, crops if needed.
  // 'fit-width'       — 100% width at natural height, no cropping.
  imageSize?: 'cover' | 'fit-width';

  // movement: only when mode==='animated'
  // 'fixed' (default) — background stays planted; content flows over it.
  // 'parallax'        — image drifts upward at ~50% scroll speed; overlay planted.
  movement?: BgMovement;

  // exit: only when mode==='animated'
  // 'none' (default) — snap cut when section exits viewport.
  // others           — animated transition at the section boundary.
  exit?: BgExit;

  // ── Deprecated fields (backward-compat read only) ─────────────────────────
  /** @deprecated Use colorValue/gradientValue/imageValue */
  value?: string;
  /** @deprecated Use mode/movement/exit */
  transition?: 'none' | 'fixed' | 'fade' | 'wipe-v' | 'wipe-left' | 'wipe-right' | 'slide-up' | 'parallax';
  /** @deprecated Use mode */
  attachment?: 'scroll' | 'fixed' | 'parallax';

  overlay?: {
    color: string;
    opacity: number;
    gradient?: string;
  };
}

export type ZoneScheme = 'inherit' | 'light' | 'dark';
// inherit (default) — uses page foreground CSS variable
// light — white foreground (for zones on dark backgrounds)
// dark  — near-black foreground (for zones on light backgrounds)

export type ZoneAlign = 'start' | 'center' | 'end';
// start (default) — aligns zone content to the top of the grid row
// center          — vertically centers zone content in the row
// end             — aligns zone content to the bottom of the row

export type ZoneWidth = 'full' | 'reading' | 'narrow';
// full    (default) — fills the zone column
// reading           — max-w-2xl (~672px) centered, for body text
// narrow            — max-w-lg  (~512px) centered, for captions/CTAs

export interface PageZone {
  id: string;
  span: number;
  scheme?: ZoneScheme;
  align?: ZoneAlign;
  contentWidth?: ZoneWidth;
  fullBleed?: boolean;
  content: object;
}

export type SectionPadding = 'none' | 'compact' | 'normal' | 'spacious';
// none      → py-0  (flush / full-bleed)
// compact   → py-8  (tight feature rows)
// normal    → py-16 (default body sections)
// spacious  → py-24 (hero / major transitions)

export type SectionBorder = 'none' | 'top' | 'bottom' | 'both';

export type SectionVisibility = 'public' | 'logged_in' | 'draft';
// public    (default) — visible to everyone
// logged_in           — visible only to authenticated users
// draft               — never rendered in customer-facing view; visible in editor only

export interface PageSection {
  id: string;
  /** Always equals sum(zone.span). Stored for schema consistency; never exposed as a raw input to editors. */
  columns: number;
  minHeight?: string;
  padding?: SectionPadding;
  border?: SectionBorder;
  visibility?: SectionVisibility;
  background?: SectionBackground;
  zones: PageZone[];
}

export interface SectionsPageContent {
  type: 'sections';
  fontImport?: string;       // Google Fonts (or other) @import URL — injected in page <head>
  fontVariables?: {
    heading?: string;        // CSS font-family value — overrides --font-heading for this page
    body?: string;           // CSS font-family value — overrides --font-body for this page
  };
  sections: PageSection[];
}

export type AnyPageContent = PageContent | SectionsPageContent;

export interface Page {
  id: string;
  title: string;
  slug: string;
  content: string;
  template: string | null;
  layout?: PageLayout;
  visibility: 'public' | 'logged_in_only' | 'admin_only';
  status: 'draft' | 'published' | 'archived';
  published_at: string | null;
  parent_id: string | null;
  sort_order: number;
  show_in_nav: boolean;
  nav_order: number;
  /** Set when a code module renders the body (e.g. 'recommendations'). */
  module_key?: string | null;
  admin_can_edit: boolean;
  admin_can_delete: boolean;
  meta_title?: string | null;
  meta_description?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  name: string;
  slug: string;
}

// Product types
export interface Product {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  short_description: string | null;
  price: number;
  compare_at_price: number | null;
  sku: string;
  stock_quantity: number | null;
  stock_status: 'in_stock' | 'out_of_stock' | 'back_ordered' | 'backorder' | 'available' | 'unavailable';
  product_type: 'physical' | 'digital' | 'service';
  featured_image_url: string | null;
  media: MediaItem[];
  visibility: 'public' | 'logged_in_only' | 'admin_only';
  status: 'draft' | 'published' | 'archived';
  guest_purchaseable: boolean;
  comment_count: number;
  review_count: number;
  average_rating: number | null;
  tags: Tag[];
  created_at: string;
  updated_at: string;
}

// Cart types

// Minimal product snapshot embedded in each cart item by transformCart().
// Intentionally narrower than Product — the cart UI needs only these fields and
// can render in a single request without fetching full product records.
// Adding fields here requires a matching change in cart.service.ts transformCart().
// See docs/Shape_Audit.md Item 7 for the full rationale.
export interface CartProduct {
  id: string;
  title: string;
  slug: string;
  price: number;
  product_type: 'physical' | 'digital' | 'service';
  stock_status: string;
  stock_quantity: number | null;
  featured_image_url: string | null;
}

export interface CartItem {
  id: string;
  product_id: string;
  product: CartProduct;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface Cart {
  id: string;
  user_id: string | null;
  session_id: string | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  created_at: string;
  updated_at: string;
}

// Order types
export interface OrderItem {
  id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  product?: {
    id: string;
    name: string;
    product_type: 'physical' | 'digital' | 'service';
  };
}

export type OrderStatus = 'pending' | 'processing' | 'scheduled' | 'shipped' | 'completed' | 'cancelled' | 'refunded';

export interface Order {
  id: string;
  order_number: string;
  user_id: string | null;
  email: string | null;
  status: OrderStatus;
  payment_method: 'stripe' | 'paypal' | null;
  payment_intent_id: string | null;
  paid_at: string | null;
  subtotal: number;
  tax: number;
  tax_amount: number | null;  // actual tax collected in cents (from Stripe/PayPal webhook)
  shipping: number;
  total: number;
  shipping_address: ShippingAddress | null;
  // Physical fulfillment
  tracking_number: string | null;
  tracking_carrier: string | null;
  shipped_at: string | null;
  // Service scheduling
  scheduled_at: string | null;
  scheduled_note: string | null;
  items: OrderItem[];
  created_at: string;
  updated_at: string;
}

export interface UserAddress {
  id: string;
  label: string | null;
  full_name: string | null;
  street: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface SavedShippingAddress {
  shipping_street: string | null;
  shipping_city: string | null;
  shipping_state: string | null;
  shipping_postal_code: string | null;
  shipping_country: string | null;
  has_address: boolean;
}

export interface ShippingAddress {
  street: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
}

// Digital products types

/** A title in the member's permanent library (GET /digital-products/library). */
export interface LibraryItem {
  entitlementId: string;
  productId: string;
  productName: string;
  productSlug: string;
  grantedAt: string;
  files: { id: string; format: string }[];
}

/** One library file chosen for delivery (download or Send to Kindle). */
export interface LibraryFileTarget {
  fileId: string;
  format: string;
  productName: string;
}

export interface DigitalProductFile {
  id: string;
  productId: string;
  format: string;
  fileId: string;
  personalizationEnabled: boolean;
  personalizationTested: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KindleDevice {
  id: string;
  userId: string;
  friendlyName: string;
  kindleEmail: string;
  isDefault: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// Comment types

/**
 * A person as the public sees them: id and username only. The email and real
 * name come back only in the moderation views (comment.view.all), and are never
 * rendered on public pages.
 */
export interface CommentAuthor {
  id: string;
  username?: string | null;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}

// A rating dimension within a review-type comment.
// title: "Overall" (always first); future aspect ratings add more rows.
// value: 1–5 integer.
export interface CommentRating {
  id: string;
  title: string;
  value: number;
}

// A Comment becomes a Review when ratings.length > 0.
// The first rating always has title "Overall".
// verified_purchase is system-set; true when the commenter has a
// completed/processing order containing the reviewed product.
export interface Comment {
  id: string;
  content: string;
  title: string | null;          // Review headline
  verified_purchase: boolean;
  status: 'approved' | 'pending' | 'rejected' | 'spam';
  moderation_status: 'pending' | 'flagged' | 'approved' | 'rejected';
  user_id: string;
  article_id: string | null;
  product_id: string | null;
  parent_id: string | null;
  user: CommentAuthor | null;
  // Hydrated by commentInclude — present on all public endpoints
  article: { id: string; title: string; slug: string } | null;
  product: { id: string; title: string; slug: string } | null;
  ratings: CommentRating[];
  replies: Comment[];
  created_at: string;
  updated_at: string;
}

// Pagination types
export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
  // Legacy flat shape (some endpoints)
  total?: number;
  page?: number;
  limit?: number;
  total_pages?: number;
}

// Payment types
export interface PaymentIntent {
  payment_id: string;
  client_secret: string;
  provider: 'stripe' | 'paypal';
  status: string;
  approval_url?: string; // For PayPal
}

// Media types
export interface Media {
  id: string;
  filename: string;
  original_filename: string;
  mime_type: string;
  size: number;
  width?: number | null;
  height?: number | null;
  url: string;
  alt_text: string | null;
  caption: string | null;
  created_at: string;
}

// Domain Alias types
export interface DomainAlias {
  id: string;
  domain: string;
  target_route: string;
  alias_type: string;         // 'redirect' | 'proxy'
  is_active: boolean;
  verification_token: string;
  verified_at: string | null; // non-null = verified; backend has no separate is_verified field
  created_at: string;
  updated_at: string;
}

export interface DomainAliasCreateData {
  domain: string;
  target_route: string;
}

export interface DomainVerificationInstructions {
  domain: string;
  record_type: string;
  record_name: string;
  record_value: string;
  instructions: string;
}
