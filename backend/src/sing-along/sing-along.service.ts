import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ZodType } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import {
  LyricsTracks,
  TimingData,
  createSongSchema,
  crossCheck,
  formatIssues,
  slugifyTag,
  statusSchema,
  updateSongSchema,
  upsertDraftSchema,
} from './song.schema';

export const MODULE_KEY = 'sing-along';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const META_SELECT = {
  id: true,
  slug: true,
  title: true,
  subtitle: true,
  attribution: true,
  key_signature: true,
  time_signature: true,
  default_bpm: true,
  status: true,
  display_order: true,
  schema_version: true,
  created_at: true,
  updated_at: true,
  tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
} as const;

const FULL_SELECT = { ...META_SELECT, timing_data: true, lyrics_tracks: true } as const;

const flatten = (row: any) => {
  const { tags, ...rest } = row;
  return { ...rest, tags: (tags ?? []).map((t: any) => t.tag).sort((a: any, b: any) => a.name.localeCompare(b.name)) };
};

function parse<T>(schema: ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) throw new BadRequestException({ message: 'Invalid sing-along payload', errors: formatIssues(res.error) });
  return res.data;
}

function validateBlobs(timing: TimingData, lyrics: LyricsTracks) {
  const errors = crossCheck(timing, lyrics);
  if (errors.length) throw new BadRequestException({ message: 'Invalid sing-along payload', errors: errors.slice(0, 20) });
}

@Injectable()
export class SingAlongService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditLogService,
  ) {}

  // ── Backing CMS page (single-switch visibility gate) ─────────────────────

  async getBackingPage() {
    const page = await this.prisma.page.findFirst({
      where: { module_key: MODULE_KEY, deleted_at: null },
      select: { id: true, slug: true, title: true, status: true, visibility: true, parent_id: true },
    });
    if (!page) return null;
    const segments = [page.slug];
    let parentId = page.parent_id;
    for (let depth = 0; parentId && depth < 5; depth++) {
      const parent = await this.prisma.page.findUnique({ where: { id: parentId }, select: { slug: true, parent_id: true } });
      if (!parent) break;
      segments.unshift(parent.slug);
      parentId = parent.parent_id;
    }
    return { id: page.id, path: '/' + segments.join('/'), slug: page.slug, title: page.title, status: page.status, visibility: page.visibility };
  }

  /** The module is exactly as visible as its CMS page; denied callers get 404, never 403. */
  async assertBackingPageAccess(user: { id?: string } | undefined | null, isAdmin: boolean) {
    const page = await this.getBackingPage();
    if (!page || page.status !== 'published') throw new NotFoundException('Not found');
    const allowed =
      page.visibility === 'public' ||
      (page.visibility === 'logged_in_only' && !!user?.id) ||
      (page.visibility === 'admin_only' && isAdmin);
    if (!allowed) throw new NotFoundException('Not found');
    return { page, cacheable: page.visibility === 'public' && !user?.id };
  }

  // ── Public read ───────────────────────────────────────────────────────────

  async listPublic(tag?: string) {
    const base = { status: 'published', deleted_at: null };
    const orderBy = [{ display_order: 'asc' as const }, { title: 'asc' as const }];
    const rows = await this.prisma.singAlongSong.findMany({
      where: base,
      orderBy,
      select: META_SELECT,
    });
    const all = rows.map(flatten);
    const counts = new Map<string, { id: string; name: string; slug: string; count: number }>();
    for (const song of all) {
      for (const t of song.tags) {
        const entry = counts.get(t.id) ?? { ...t, count: 0 };
        entry.count += 1;
        counts.set(t.id, entry);
      }
    }
    const wanted = tag?.trim().toLowerCase();
    const songs = wanted ? all.filter((s) => s.tags.some((t: any) => t.slug === wanted)) : all;
    const tags = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { songs, tags };
  }

  async getPublic(slug: string) {
    const row = await this.prisma.singAlongSong.findFirst({
      where: { slug, status: 'published', deleted_at: null },
      select: FULL_SELECT,
    });
    if (!row) throw new NotFoundException('Song not found');
    return flatten(row);
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  async listAdmin() {
    const rows = await this.prisma.singAlongSong.findMany({
      where: { deleted_at: null },
      orderBy: [{ display_order: 'asc' }, { title: 'asc' }],
      select: META_SELECT,
    });
    return { songs: rows.map(flatten) };
  }

  async getAdmin(idOrSlug: string) {
    const row = await this.prisma.singAlongSong.findFirst({
      where: { deleted_at: null, ...(UUID.test(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug }) },
      select: FULL_SELECT,
    });
    if (!row) throw new NotFoundException('Song not found');
    return flatten(row);
  }

  /** Finds or creates tags from names or slugs; returns their ids. */
  async resolveTagIds(names: string[]): Promise<string[]> {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const raw of names) {
      const slug = slugifyTag(raw);
      if (!slug) throw new BadRequestException(`Invalid tag "${raw}"`);
      if (seen.has(slug)) continue;
      seen.add(slug);
      const existing = await this.prisma.tag.findUnique({ where: { slug }, select: { id: true } });
      if (existing) {
        ids.push(existing.id);
        continue;
      }
      // A name that already looks like a slug becomes a Title Case name.
      const name = raw.trim() === slug ? slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : raw.trim();
      const created = await this.prisma.tag.create({ data: { name, slug }, select: { id: true } });
      ids.push(created.id);
    }
    return ids;
  }

  private async assertSlugFree(slug: string, exceptId?: string) {
    const clash = await this.prisma.singAlongSong.findUnique({ where: { slug }, select: { id: true, deleted_at: true } });
    if (clash && clash.id !== exceptId) {
      throw new ConflictException(clash.deleted_at ? 'A deleted song already uses this slug' : 'A song with this slug already exists');
    }
  }

  async create(body: unknown, userId?: string) {
    const input = parse(createSongSchema, body);
    validateBlobs(input.timing_data, input.lyrics_tracks);
    await this.assertSlugFree(input.slug);
    const tagIds = input.tags ? await this.resolveTagIds(input.tags) : [];
    const row = await this.prisma.singAlongSong.create({
      data: {
        slug: input.slug,
        title: input.title,
        subtitle: input.subtitle ?? null,
        attribution: input.attribution ?? null,
        key_signature: input.key_signature ?? null,
        time_signature: input.time_signature ?? null,
        default_bpm: input.default_bpm ?? Math.round(input.timing_data.bpmNormal),
        display_order: input.display_order ?? 0,
        status: input.status ?? 'draft',
        timing_data: input.timing_data as any,
        lyrics_tracks: input.lyrics_tracks as any,
        tags: { create: tagIds.map((tag_id) => ({ tag_id })) },
      },
      select: META_SELECT,
    });
    await this.audit.log({
      event_type: 'sing_along.song_created',
      user_id: userId,
      resource_type: 'sing_along_song',
      resource_id: row.id,
      metadata: { slug: row.slug, status: row.status },
    });
    return flatten(row);
  }

  async update(id: string, body: unknown, userId?: string) {
    const input = parse(updateSongSchema, body);
    const current = await this.getAdmin(id);
    const timing = (input.timing_data ?? current.timing_data) as TimingData;
    const lyrics = (input.lyrics_tracks ?? current.lyrics_tracks) as LyricsTracks;
    if (input.timing_data || input.lyrics_tracks) validateBlobs(timing, lyrics);
    if (input.slug && input.slug !== current.slug) await this.assertSlugFree(input.slug, current.id);
    const tagIds = input.tags ? await this.resolveTagIds(input.tags) : undefined;

    const data: Record<string, unknown> = {};
    for (const k of ['slug', 'title', 'subtitle', 'attribution', 'key_signature', 'time_signature', 'default_bpm', 'display_order'] as const) {
      if (input[k] !== undefined) data[k] = input[k];
    }
    if (input.timing_data) data.timing_data = input.timing_data;
    if (input.lyrics_tracks) data.lyrics_tracks = input.lyrics_tracks;
    if (tagIds) data.tags = { deleteMany: {}, create: tagIds.map((tag_id) => ({ tag_id })) };

    const row = await this.prisma.singAlongSong.update({ where: { id: current.id }, data, select: META_SELECT });
    await this.audit.log({
      event_type: 'sing_along.song_updated',
      user_id: userId,
      resource_type: 'sing_along_song',
      resource_id: row.id,
      metadata: { slug: row.slug, fields: Object.keys(data) },
    });
    return flatten(row);
  }

  async setStatus(id: string, body: unknown, userId?: string) {
    const { status } = parse(statusSchema, body);
    const current = await this.getAdmin(id);
    const row = await this.prisma.singAlongSong.update({ where: { id: current.id }, data: { status }, select: META_SELECT });
    await this.audit.log({
      event_type: status === 'published' ? 'sing_along.song_published' : 'sing_along.song_unpublished',
      user_id: userId,
      resource_type: 'sing_along_song',
      resource_id: row.id,
      metadata: { slug: row.slug, from: current.status, to: status },
    });
    return flatten(row);
  }

  async remove(id: string, userId?: string) {
    const current = await this.getAdmin(id);
    await this.prisma.singAlongSong.update({ where: { id: current.id }, data: { deleted_at: new Date() } });
    await this.audit.log({
      event_type: 'sing_along.song_deleted',
      user_id: userId,
      resource_type: 'sing_along_song',
      resource_id: current.id,
      metadata: { slug: current.slug },
    });
    return { message: 'Song deleted' };
  }

  // ── MCP (backstage agent): read + draft-only upsert ──────────────────────

  async listForAgent(opts: { status?: 'draft' | 'published' | 'all'; tag?: string; limit?: number; offset?: number }) {
    const limit = opts.limit ?? 50;
    const offset = opts.offset ?? 0;
    const where: Record<string, unknown> = { deleted_at: null };
    if (opts.status && opts.status !== 'all') where.status = opts.status;
    if (opts.tag) where.tags = { some: { tag: { slug: slugifyTag(opts.tag) } } };
    const [total, rows] = await Promise.all([
      this.prisma.singAlongSong.count({ where }),
      this.prisma.singAlongSong.findMany({
        where,
        orderBy: [{ display_order: 'asc' }, { title: 'asc' }],
        skip: offset,
        take: limit,
        select: META_SELECT,
      }),
    ]);
    return { total, offset, limit, songs: rows.map(flatten) };
  }

  async getForAgent(opts: { id?: string; slug?: string }) {
    if (!opts.id && !opts.slug) throw new BadRequestException('Provide id or slug');
    const row = await this.prisma.singAlongSong.findFirst({
      where: { deleted_at: null, ...(opts.id ? { id: opts.id } : { slug: opts.slug }) },
      select: FULL_SELECT,
    });
    if (!row) throw new NotFoundException('Song not found');
    return flatten(row);
  }

  /** Always leaves the song a draft: the owner reviews and publishes it in /admin/sing-along. */
  async upsertDraft(body: unknown, userId?: string) {
    const input = parse(upsertDraftSchema, body);
    validateBlobs(input.timing_data, input.lyrics_tracks);
    const existing = await this.prisma.singAlongSong.findUnique({ where: { slug: input.slug }, select: { id: true, status: true, deleted_at: true } });
    if (existing?.deleted_at) throw new ConflictException('A deleted song already uses this slug');
    const tagIds = input.tags ? await this.resolveTagIds(input.tags) : undefined;

    const fields = {
      title: input.title,
      subtitle: input.subtitle ?? null,
      attribution: input.attribution ?? null,
      key_signature: input.key_signature ?? null,
      time_signature: input.time_signature ?? null,
      timing_data: input.timing_data as any,
      lyrics_tracks: input.lyrics_tracks as any,
      status: 'draft',
    };
    let row;
    if (existing) {
      row = await this.prisma.singAlongSong.update({
        where: { id: existing.id },
        data: {
          ...fields,
          ...(input.default_bpm !== undefined ? { default_bpm: input.default_bpm } : {}),
          ...(input.display_order !== undefined ? { display_order: input.display_order } : {}),
          ...(tagIds ? { tags: { deleteMany: {}, create: tagIds.map((tag_id) => ({ tag_id })) } } : {}),
        },
        select: META_SELECT,
      });
    } else {
      row = await this.prisma.singAlongSong.create({
        data: {
          ...fields,
          slug: input.slug,
          default_bpm: input.default_bpm ?? Math.round(input.timing_data.bpmNormal),
          display_order: input.display_order ?? 0,
          tags: { create: (tagIds ?? []).map((tag_id) => ({ tag_id })) },
        },
        select: META_SELECT,
      });
    }
    await this.audit.log({
      event_type: existing ? 'sing_along.song_updated' : 'sing_along.song_created',
      user_id: userId,
      resource_type: 'sing_along_song',
      resource_id: row.id,
      metadata: { slug: row.slug, via: 'mcp', status: 'draft', previous_status: existing?.status ?? null },
    });
    return { created: !existing, song: flatten(row) };
  }
}
