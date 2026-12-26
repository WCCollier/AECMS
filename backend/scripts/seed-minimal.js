'use strict';
/**
 * Minimal capability + role + settings seed for production containers.
 * Plain CommonJS — no ts-node, no TypeScript. Safe to run with bare `node`.
 * All operations are idempotent (upsert / findFirst-then-create).
 *
 * Called by docker-start.sh when the capabilities table is empty (fresh DB).
 */
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const path = require('path');
const { seedSingAlong } = require(path.join(__dirname, '..', 'prisma', 'seeds', 'sing-along'));

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const capabilities = [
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
  { name: 'user.assign_capability', category: 'users',  scope: 'backstage', description: 'Assign capabilities' },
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
  // Shop Configuration (Owner-only)
  { name: 'shop.configure',   category: 'system',        scope: 'backstage', description: 'Configure shop identity, tax, and shipping settings' },
  // Subscriptions & Broadcasts
  { name: 'broadcast.send',   category: 'communication', scope: 'backstage', description: 'Send a news/alert broadcast email to all subscribed members' },
  { name: 'broadcast.config', category: 'communication', scope: 'backstage', description: 'Configure default subscription preferences for new sign-ups' },
  { name: 'recommendations.submit',  category: 'content', scope: 'backstage', description: 'Submit recommendation graph dataset drafts and read visitor suggestions' },
  { name: 'recommendations.publish', category: 'content', scope: 'backstage', description: 'Publish recommendation graph datasets, manage callout settings, and moderate suggestions' },
  { name: 'sing_along.submit',  category: 'content', scope: 'backstage', description: 'Submit and manage sing-along song drafts via Backstage MCP' },
  { name: 'sing_along.publish', category: 'content', scope: 'backstage', description: 'Publish, unpublish, and manage sing-along songs in admin' },
  // Customer-facing capabilities
  { name: 'comment.article',     category: 'content',   scope: 'customer',  description: 'Post a comment on an article' },
  { name: 'review.article',      category: 'content',   scope: 'customer',  description: 'Post a rated review on an article' },
  { name: 'comment.product',     category: 'ecommerce', scope: 'customer',  description: 'Post a comment on a product' },
  { name: 'review.product',      category: 'ecommerce', scope: 'customer',  description: 'Post a rated review on a product' },
  { name: 'comment.edit.own',    category: 'content',   scope: 'customer',  description: 'Edit own comments and reviews' },
  { name: 'comment.delete.own',  category: 'content',   scope: 'customer',  description: 'Delete own comments and reviews' },
  { name: 'comment.edit.any',    category: 'content',   scope: 'customer',  description: 'Edit other users\' comments and reviews' },
  { name: 'checkout.guest',      category: 'ecommerce', scope: 'customer',  description: 'Complete a purchase without creating an account' },
  { name: 'purchase.physical',   category: 'ecommerce', scope: 'customer',  description: 'Purchase physical products' },
  { name: 'purchase.digital',    category: 'ecommerce', scope: 'customer',  description: 'Purchase digital products' },
  { name: 'purchase.service',    category: 'ecommerce', scope: 'customer',  description: 'Purchase service products' },
];

const memberCustomerCaps = [
  'comment.article', 'review.article', 'comment.product', 'review.product',
  'comment.edit.own', 'comment.delete.own',
  'purchase.physical', 'purchase.digital', 'purchase.service',
];

const guestCaps = [
  'checkout.guest', 'purchase.physical', 'purchase.digital', 'purchase.service',
];

const adminBackstageCaps = [
  'article.create', 'article.edit.own', 'article.edit.any', 'article.delete.own',
  'article.delete.any', 'article.publish', 'page.create', 'page.edit', 'page.delete', 'page.publish', 'product.publish',
  'media.upload', 'media.delete', 'product.create', 'product.edit.own', 'product.edit',
  'product.delete.own', 'product.delete', 'order.view.all', 'order.edit',
  'comment.view.all', 'comment.moderate', 'comment.delete', 'comment.edit.any',
  'digital.deliver', 'registration.approve', 'account.delete.limited',
  'tag.edit',
];

const OBSOLETE_CAPABILITIES = ['system.configure', 'user.create', 'user.edit', 'user.delete', 'review.moderate'];

// Existing capabilities that start gating something new. Admin is granted each once, so
// behaviour it already had is kept; a later removal in the Role Manager then sticks.
const ONE_TIME_ADMIN_GRANTS = ['system.export_data'];

const defaultSettings = [
  // Tax defaults (all off — activate via Shop Config when legally ready)
  { key: 'tax.enabled',                  value: 'false' },
  { key: 'tax.flat_rate',                value: '' },
  { key: 'tax.default_stripe_tax_code',  value: '' },
  // Shipping defaults (all off — activate via Shop Config when ready)
  { key: 'shipping.enabled',             value: 'false' },
  { key: 'shipping.tier1_label',         value: '' },
  { key: 'shipping.tier1_rate',          value: '' },
  { key: 'shipping.tier2_label',         value: '' },
  { key: 'shipping.tier2_rate',          value: '' },
  { key: 'shipping.free_threshold',      value: '' },
  { key: 'shipping.international_rate',  value: '' },
  { key: 'general.site_title',    value: 'My Site' },
  { key: 'general.tagline',       value: '' },
  { key: 'general.timezone',      value: 'America/New_York' },
  { key: 'general.date_format',   value: 'MMM D, YYYY' },
  { key: 'general.homepage_mode', value: 'latest_articles' },
  { key: 'general.default_role',                   value: 'member' },
  { key: 'general.require_registration_approval',  value: 'false' },
  { key: 'subscription.default_new_articles',      value: 'false' },
  { key: 'subscription.default_new_products',      value: 'false' },
  { key: 'subscription.default_news_alerts',       value: 'false' },
];

// Defaults are granted only for capabilities that did not exist before this run.
// Granting them on every start would undo removals made in the Role Manager.
async function assignCapsToRole(role, capNames, newCapNames) {
  let count = 0;
  for (const capName of capNames) {
    if (!newCapNames.has(capName)) continue;
    const cap = await prisma.capability.findUnique({ where: { name: capName } });
    if (!cap) continue;
    const existing = await prisma.roleCapability.findFirst({
      where: { role_name: role, capability_id: cap.id },
    });
    if (!existing) {
      await prisma.roleCapability.create({ data: { role_name: role, capability_id: cap.id } });
      count++;
    }
  }
  return count;
}

async function main() {
  console.log('[seed-minimal] Seeding capabilities...');
  const known = new Set((await prisma.capability.findMany({ select: { name: true } })).map((c) => c.name));
  const newCapNames = new Set(capabilities.map((c) => c.name).filter((n) => !known.has(n)));
  for (const cap of capabilities) {
    await prisma.capability.upsert({
      where: { name: cap.name },
      update: { scope: cap.scope, description: cap.description },
      create: cap,
    });
  }
  console.log(`[seed-minimal] ✓ ${capabilities.length} capabilities upserted`);

  // Remove capabilities that no longer exist (nothing enforced them)
  for (const name of OBSOLETE_CAPABILITIES) {
    const old = await prisma.capability.findUnique({ where: { name } });
    if (!old) continue;
    await prisma.userCapability.deleteMany({ where: { capability_id: old.id } });
    await prisma.roleCapability.deleteMany({ where: { capability_id: old.id } });
    await prisma.capability.delete({ where: { id: old.id } });
    console.log(`[seed-minimal] ✓ Removed obsolete capability ${name}`);
  }

  console.log('[seed-minimal] Seeding roles...');
  const roleDefs = [
    { name: 'owner',  label: 'Owner',  protection: 'full' },
    { name: 'admin',  label: 'Admin',  protection: 'none' },
    { name: 'member', label: 'Member', protection: 'none' },
    { name: 'guest',  label: 'Guest',  protection: 'constrained' },
  ];
  for (const r of roleDefs) {
    await prisma.role.upsert({
      where: { name: r.name },
      update: { label: r.label, protection: r.protection },
      create: r,
    });
  }
  console.log('[seed-minimal] ✓ roles upserted');

  console.log('[seed-minimal] Seeding role capabilities...');
  const adminCount  = await assignCapsToRole('admin',  [...adminBackstageCaps, ...memberCustomerCaps], newCapNames);
  const memberCount = await assignCapsToRole('member', memberCustomerCaps, newCapNames);
  const guestCount  = await assignCapsToRole('guest',  guestCaps, newCapNames);
  console.log(`[seed-minimal] ✓ admin:${adminCount} member:${memberCount} guest:${guestCount} caps assigned`);

  for (const capName of ONE_TIME_ADMIN_GRANTS) {
    const flag = `seed.admin_grant.${capName}`;
    if (await prisma.siteSettings.findUnique({ where: { key: flag } })) continue;
    await assignCapsToRole('admin', [capName], new Set([capName]));
    await prisma.siteSettings.create({ data: { key: flag, value: 'done' } });
    console.log(`[seed-minimal] ✓ Granted ${capName} to admin (one time)`);
  }

  // One time: backstage sessions issued before MFA enforcement may belong to users
  // who never enrolled. Revoke them so those users re-authenticate and hit the
  // new enrollment gate (exempt users keep their sessions).
  const MFA_REVOKE_FLAG = 'seed.mfa_revoke_unenrolled_backstage_v1';
  if (!(await prisma.siteSettings.findUnique({ where: { key: MFA_REVOKE_FLAG } }))) {
    const revoked = await prisma.refreshToken.updateMany({
      where: {
        session_type: 'backstage',
        revoked_at: null,
        user: { totp_enabled: false, mfa_exempt: false },
      },
      data: { revoked_at: new Date() },
    });
    await prisma.siteSettings.create({ data: { key: MFA_REVOKE_FLAG, value: 'done' } });
    console.log(`[seed-minimal] ✓ Revoked ${revoked.count} MFA-less backstage session(s) (one time)`);
  }

  console.log('[seed-minimal] Seeding default site settings...');
  for (const s of defaultSettings) {
    await prisma.siteSettings.upsert({
      where: { key: s.key },
      create: s,
      update: {},
    });
  }
  console.log(`[seed-minimal] ✓ ${defaultSettings.length} default settings upserted`);

  // Module-backed page (FR-022): the recommendations module mounts through a normal CMS Page.
  // Idempotent; never clobbers a page an owner already made at /recommendations.
  if (await prisma.page.findFirst({ where: { module_key: 'recommendations', deleted_at: null } })) {
    console.log('[seed-minimal] ✓ recommendations module page already present');
  } else if (await prisma.page.findFirst({ where: { parent_id: null, slug: 'recommendations', deleted_at: null } })) {
    console.warn('[seed-minimal] ! A root page with slug "recommendations" already exists; not mounting the recommendations module. Delete or rename it, then redeploy.');
  } else {
    await prisma.page.create({
      data: {
        slug: 'recommendations',
        title: 'Indie SF/F Recommendations',
        content: '{}',
        status: 'published',
        visibility: 'public',
        show_in_nav: false,
        module_key: 'recommendations',
        meta_title: 'Indie SF/F Recommendations',
        meta_description: 'Interactive 3D web of independent science fiction and fantasy book recommendations.',
        published_at: new Date(),
      },
    });
    console.log('[seed-minimal] ✓ Created recommendations module page');
  }

  await seedSingAlong(prisma, (m) => console.log('[seed-minimal] ' + m), (m) => console.warn('[seed-minimal] ! ' + m));

  console.log('[seed-minimal] Done.');
}

main()
  .catch((e) => { console.error('[seed-minimal] ERROR:', e); process.exit(1); })
  .finally(() => prisma.$disconnect());
