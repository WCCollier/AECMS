#!/usr/bin/env node
/**
 * FR-021 — READ-ONLY report of paid orders that contain a digital product but have no user
 * account (guest orders). These cannot be turned into library entitlements automatically
 * (we never guess an owner); staff can match them to accounts by email by hand.
 *
 * Usage:  DATABASE_URL=... node scripts/report-guest-digital-orders.js
 * Runs SELECT statements only. Writes nothing.
 *
 * Note: `orders.email` is a plaintext column (schema.prisma `Order.email String`; the app reads
 * it directly, e.g. the orders CSV export). Only the customer/shipping names are `_enc`.
 */
const { Pool } = require('pg');

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(`
      SELECT o.order_number, o.created_at, o.status::text AS status,
             o.email AS order_email, p.title AS product
        FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        JOIN products p ON p.id = oi.product_id
       WHERE o.user_id IS NULL
         AND o.paid_at IS NOT NULL
         AND o.status::text NOT IN ('pending', 'cancelled', 'refunded')
         AND p.product_type::text = 'digital'
       ORDER BY o.created_at
    `);
    if (rows.length === 0) {
      console.log('No guest digital orders found.');
      return;
    }
    console.log(`${rows.length} guest digital order line(s) with no account:\n`);
    for (const r of rows) {
      console.log(`${r.order_number}\t${r.created_at.toISOString().slice(0, 10)}\t${r.status}\t${r.order_email || '(no email)'}\t${r.product}`);
    }
    console.log('\nMatch these to accounts by email and grant access manually if appropriate.');
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
