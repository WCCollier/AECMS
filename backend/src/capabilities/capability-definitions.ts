/**
 * Canonical capability definitions — single source of truth for the runtime.
 * AuthService reads this on every Owner login to upsert any missing capabilities
 * and guarantee the owner always holds the full set, regardless of seed state.
 *
 * Keep in sync with backend/scripts/seed-minimal.js (CJS bootstrap script).
 */
export interface CapabilityDefinition {
  name: string;
  category: string;
  scope: 'backstage' | 'customer';
  description: string;
}

export const CAPABILITY_DEFINITIONS: CapabilityDefinition[] = [
  // Content Management
  { name: 'article.create',      category: 'content',   scope: 'backstage', description: 'Create articles' },
  { name: 'article.edit.own',    category: 'content',   scope: 'backstage', description: 'Edit own articles' },
  { name: 'article.edit.any',    category: 'content',   scope: 'backstage', description: 'Edit any article' },
  { name: 'article.delete.own',  category: 'content',   scope: 'backstage', description: 'Delete own articles' },
  { name: 'article.delete.any',  category: 'content',   scope: 'backstage', description: 'Delete any article' },
  { name: 'article.publish',     category: 'content',   scope: 'backstage', description: 'Publish articles' },
  { name: 'page.create',         category: 'content',   scope: 'backstage', description: 'Create pages' },
  { name: 'page.edit',           category: 'content',   scope: 'backstage', description: 'Edit pages' },
  { name: 'page.delete',         category: 'content',   scope: 'backstage', description: 'Delete pages' },
  { name: 'page.publish',        category: 'content',   scope: 'backstage', description: 'Publish pages' },
  { name: 'media.upload',        category: 'content',   scope: 'backstage', description: 'Upload media files' },
  { name: 'media.delete',        category: 'content',   scope: 'backstage', description: 'Delete media files' },
  { name: 'media.manage',        category: 'content',   scope: 'backstage', description: 'Bulk-delete media files and replace file content' },
  // Ecommerce
  { name: 'product.create',      category: 'ecommerce', scope: 'backstage', description: 'Create products' },
  { name: 'product.edit.own',    category: 'ecommerce', scope: 'backstage', description: 'Edit own products' },
  { name: 'product.edit',        category: 'ecommerce', scope: 'backstage', description: 'Edit any product' },
  { name: 'product.delete.own',  category: 'ecommerce', scope: 'backstage', description: 'Delete own products' },
  { name: 'product.delete',      category: 'ecommerce', scope: 'backstage', description: 'Delete any product' },
  { name: 'product.publish',     category: 'ecommerce', scope: 'backstage', description: 'Publish products' },
  { name: 'order.view.all',      category: 'ecommerce', scope: 'backstage', description: 'View all orders' },
  { name: 'order.edit',          category: 'ecommerce', scope: 'backstage', description: 'Edit orders' },
  { name: 'order.refund',        category: 'ecommerce', scope: 'backstage', description: 'Process refunds' },
  // Users
  { name: 'user.assign_role',    category: 'users',     scope: 'backstage', description: 'Assign user roles' },
  { name: 'user.assign_capability', category: 'users',  scope: 'backstage', description: 'Assign capabilities to users' },
  { name: 'user.manage_mfa', category: 'users', scope: 'backstage', description: 'Manage two-factor authentication exemptions and resets for backstage users' },
  // Comments & Reviews
  { name: 'comment.view.all',    category: 'content',   scope: 'customer', description: 'View all comments' },
  { name: 'comment.moderate',    category: 'content',   scope: 'customer', description: 'Moderate comments' },
  { name: 'comment.delete',      category: 'content',   scope: 'customer', description: 'Delete any comment' },
  // System — granular configure atoms
  { name: 'system.configure.general',  category: 'system', scope: 'backstage', description: 'Edit General and Site Identity settings' },
  { name: 'system.configure.email',    category: 'system', scope: 'backstage', description: 'Edit SMTP / email settings and send test emails' },
  { name: 'system.configure.payments', category: 'system', scope: 'backstage', description: 'Edit payment provider credentials and verify connections' },
  { name: 'system.configure.storage',  category: 'system', scope: 'backstage', description: 'Edit file storage provider settings and run storage tests' },
  { name: 'system.view_audit',   category: 'system',    scope: 'backstage', description: 'View audit logs' },
  { name: 'system.export_data',  category: 'system',    scope: 'backstage', description: 'Export data (CSV)' },
  // Domain Management
  { name: 'domain.manage',       category: 'system',    scope: 'backstage', description: 'Manage domain aliases' },
  // Appearance
  { name: 'system.appearance',   category: 'system',    scope: 'backstage', description: 'Change site visual theme' },
  { name: 'agent.token.manage',  category: 'system',    scope: 'backstage', description: 'Create and revoke bot (MCP) access tokens for the backstage' },
  // Digital Delivery
  { name: 'digital.deliver',     category: 'ecommerce', scope: 'backstage', description: 'Manage digital delivery — extend/regenerate download tokens' },
  // Mul Converter
  { name: 'mul.convert',         category: 'system',    scope: 'backstage', description: 'Run the Mul Converter AI tool to extract palettes and page layouts from external URLs' },
  // Role Management
  { name: 'role.manage',         category: 'system',    scope: 'backstage', description: 'Create, edit, and delete roles and their capability assignments' },
  // Registration Controls
  { name: 'registration.configure', category: 'system', scope: 'backstage', description: 'Configure registration policy: default role and approval requirement' },
  { name: 'registration.approve',   category: 'users',  scope: 'backstage', description: 'Review and approve or reject pending user registrations' },
  // Account Deletion
  { name: 'account.delete.limited', category: 'users',  scope: 'backstage', description: 'Delete accounts that do not themselves hold any account.delete capability' },
  { name: 'account.delete.any',     category: 'users',  scope: 'backstage', description: 'Delete any account except your own (including other owners)' },
  // Tag Management
  { name: 'tag.edit',         category: 'content',       scope: 'backstage', description: 'Create, rename, delete, and bulk-assign tags' },
  // Shop Configuration (Owner-only — business identity, tax, shipping)
  { name: 'shop.configure',   category: 'system',        scope: 'backstage', description: 'Configure shop identity, tax, and shipping settings' },
  // Subscriptions & Broadcasts
  { name: 'broadcast.send',   category: 'communication', scope: 'backstage', description: 'Send a news/alert broadcast email to all subscribed members' },
  { name: 'broadcast.config', category: 'communication', scope: 'backstage', description: 'Configure default subscription preferences for new sign-ups' },
  // Indie recommendations graph (FR-022)
  { name: 'recommendations.submit',  category: 'content', scope: 'backstage', description: 'Submit recommendation graph dataset drafts and read visitor suggestions' },
  { name: 'recommendations.publish', category: 'content', scope: 'backstage', description: 'Publish recommendation graph datasets, manage callout settings, and moderate suggestions' },
  // Sing-Along module page
  { name: 'sing_along.submit',  category: 'content', scope: 'backstage', description: 'Submit and manage sing-along song drafts via Backstage MCP' },
  { name: 'sing_along.publish', category: 'content', scope: 'backstage', description: 'Publish, unpublish, and manage sing-along songs in admin' },
  // Customer-facing capabilities
  { name: 'comment.article',     category: 'content',   scope: 'customer',  description: 'Post a comment on an article' },
  { name: 'review.article',      category: 'content',   scope: 'customer',  description: 'Post a review on an article' },
  { name: 'comment.product',     category: 'ecommerce', scope: 'customer',  description: 'Post a comment on a product' },
  { name: 'review.product',      category: 'ecommerce', scope: 'customer',  description: 'Post a review on a product' },
  { name: 'comment.edit.own',    category: 'content',   scope: 'customer',  description: 'Edit own comments' },
  { name: 'comment.delete.own',  category: 'content',   scope: 'customer',  description: 'Delete own comments' },
  { name: 'comment.edit.any',    category: 'content',   scope: 'customer',  description: 'Edit other users\' comments and reviews' },
  { name: 'checkout.guest',      category: 'ecommerce', scope: 'customer',  description: 'Checkout without an account' },
  { name: 'purchase.physical',   category: 'ecommerce', scope: 'customer',  description: 'Purchase physical products' },
  { name: 'purchase.digital',    category: 'ecommerce', scope: 'customer',  description: 'Purchase digital products' },
  { name: 'purchase.service',    category: 'ecommerce', scope: 'customer',  description: 'Purchase service products' },
];

const CUSTOMER_CAPABILITIES = new Set(
  CAPABILITY_DEFINITIONS.filter((c) => c.scope === 'customer').map((c) => c.name),
);

/** Does exercising this capability require a backstage session? Unknown names do. */
export function requiresBackstage(capabilityName: string): boolean {
  return !CUSTOMER_CAPABILITIES.has(capabilityName);
}
