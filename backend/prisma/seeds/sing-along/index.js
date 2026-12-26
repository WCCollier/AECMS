'use strict';
/**
 * Shared, idempotent Sing-Along seeding for prisma/seed.ts and scripts/seed-minimal.js.
 * Plain CommonJS so the production container can run it with bare `node`.
 *
 * - Mounts the 'sing-along' module page (never clobbers an owner's page at /sing-along).
 * - Seeds the bundled carols as published songs tagged "Christmas". A song that already
 *   exists by slug (even soft-deleted) is never touched, so the owner's edits and deletions
 *   survive every redeploy.
 */
const fs = require('fs');
const path = require('path');

const DIR = __dirname;

function loadSeedSongs() {
  const order = JSON.parse(fs.readFileSync(path.join(DIR, 'catalog.json'), 'utf8'));
  return order.map((slug, index) => ({
    display_order: index,
    ...JSON.parse(fs.readFileSync(path.join(DIR, `${slug}.json`), 'utf8')),
  }));
}

async function seedSingAlong(prisma, log = console.log, warn = console.warn) {
  if (await prisma.page.findFirst({ where: { module_key: 'sing-along', deleted_at: null } })) {
    log('✓ sing-along module page already present');
  } else if (await prisma.page.findFirst({ where: { parent_id: null, slug: 'sing-along', deleted_at: null } })) {
    warn('A root page with slug "sing-along" already exists; not mounting the sing-along module. Delete or rename it, then redeploy.');
  } else {
    await prisma.page.create({
      data: {
        slug: 'sing-along',
        title: 'Sing-Along',
        content: '{}',
        status: 'published',
        visibility: 'public',
        show_in_nav: false,
        module_key: 'sing-along',
        meta_title: 'Sing-Along',
        meta_description: 'Interactive sing-along player with live synth, sheet music, chords, and synchronized lyrics.',
        published_at: new Date(),
      },
    });
    log('✓ Created sing-along module page');
  }

  const tag = await prisma.tag.upsert({
    where: { slug: 'christmas' },
    create: { name: 'Christmas', slug: 'christmas' },
    update: {},
  });

  let created = 0;
  for (const song of loadSeedSongs()) {
    if (await prisma.singAlongSong.findUnique({ where: { slug: song.slug }, select: { id: true } })) continue;
    await prisma.singAlongSong.create({
      data: {
        slug: song.slug,
        title: song.title,
        subtitle: song.subtitle ?? null,
        attribution: song.attribution ?? null,
        key_signature: song.key_signature ?? null,
        time_signature: song.time_signature ?? null,
        default_bpm: song.default_bpm,
        display_order: song.display_order,
        status: 'published',
        timing_data: song.timing_data,
        lyrics_tracks: song.lyrics_tracks,
        tags: { create: [{ tag_id: tag.id }] },
      },
    });
    created += 1;
  }
  log(`✓ Sing-along songs: ${created} seeded, ${loadSeedSongs().length - created} already present`);
}

module.exports = { seedSingAlong, loadSeedSongs };
