#!/usr/bin/env node
/**
 * Out-of-band 2FA recovery for a locked-out account (typically the Owner).
 * Usage: node scripts/reset-owner-2fa.js --email owner@example.com --confirm
 *
 * Clears the TOTP enrollment and revokes backstage refresh tokens. The user
 * will be asked to enroll a new authenticator at their next backstage login.
 * Requires DATABASE_URL (run it from a trusted shell on the server).
 */
const { PrismaClient } = require('@prisma/client');

function parseArgs(argv) {
  const args = { email: null, confirm: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--email') args.email = argv[++i];
    else if (argv[i] === '--confirm') args.confirm = true;
  }
  return args;
}

async function main() {
  const { email, confirm } = parseArgs(process.argv.slice(2));
  if (!email || !confirm) {
    console.error('Usage: node scripts/reset-owner-2fa.js --email <email> --confirm');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) {
      console.error(`No user found with email ${email}`);
      process.exit(1);
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { totp_enabled: false, totp_secret_enc: null, totp_backup_codes: [] },
    });
    const revoked = await prisma.refreshToken.updateMany({
      where: { user_id: user.id, session_type: 'backstage', revoked_at: null },
      data: { revoked_at: new Date() },
    });
    console.log(`[reset-owner-2fa] ✓ 2FA cleared for ${user.email}; ${revoked.count} backstage session(s) revoked.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error('[reset-owner-2fa] ERROR:', e); process.exit(1); });
