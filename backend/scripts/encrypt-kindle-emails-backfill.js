'use strict';
/**
 * FR-021 backfill — encrypt existing kindle_devices.kindle_email values into kindle_email_enc.
 * Run AFTER the migration 20261223130000_kindle_send_attempts_and_email_enc is applied and the
 * dual-write code is deployed (Deploy 1). A later deploy stops writing the plaintext column.
 * Requires: DATABASE_URL and SETTINGS_ENCRYPTION_KEY in env (same key the app uses).
 * Idempotent: only touches rows where kindle_email_enc IS NULL and kindle_email IS NOT NULL.
 * HUMAN-RUN ONLY — never executed by automated tooling.
 */
const { Pool } = require('pg');
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getKey() {
  const hex = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) throw new Error('SETTINGS_ENCRYPTION_KEY must be a 64-char hex string');
  return Buffer.from(hex, 'hex');
}

// Same wire format as EncryptionService / the other backfills: base64(iv | tag | ciphertext)
function encrypt(plaintext, key) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

async function main() {
  const key = getKey();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const BATCH = 500;
  let cursor = '';
  let processed = 0;

  console.log('Starting Kindle email backfill...');
  try {
    for (;;) {
      const { rows } = await pool.query(
        `SELECT id, kindle_email FROM kindle_devices
          WHERE kindle_email_enc IS NULL AND kindle_email IS NOT NULL AND id > $1
          ORDER BY id ASC LIMIT $2`,
        [cursor, BATCH],
      );
      if (rows.length === 0) break;

      for (const row of rows) {
        await pool.query(
          'UPDATE kindle_devices SET kindle_email_enc = $1 WHERE id = $2 AND kindle_email_enc IS NULL',
          [encrypt(row.kindle_email, key), row.id],
        );
        processed++;
      }
      cursor = rows[rows.length - 1].id;
      console.log(`  Processed ${processed} rows...`);
    }
    console.log(`Done. Encrypted: ${processed} Kindle email addresses.`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
