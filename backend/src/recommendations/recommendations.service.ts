import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { EMAIL_PROVIDER } from '../email/email.interface';
import type { EmailProvider } from '../email/email.interface';
import { Dataset, DatasetDiff, computeStats, diffDatasets, parseDataset } from './dataset.schema';
import { CreateSuggestionDto, SUGGESTION_STATUSES } from './dto';

export const MODULE_KEY = 'recommendations';
export const RATE_LIMIT_MAX = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

const isHttps = (v: string) => {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
};

/** RFC 4180 field, plus a leading quote on formula-looking text so spreadsheets do not run it. */
export function csvField(value: unknown): string {
  let s = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly hits = new Map<string, number[]>();

  constructor(
    private prisma: PrismaService,
    private audit: AuditLogService,
    @Inject(EMAIL_PROVIDER) private email: EmailProvider,
  ) {}

  // ── Backing CMS page (single-switch visibility gate) ─────────────────────

  /** The CMS Page that mounts this module, with its full nested public path; null when none. */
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
    return {
      id: page.id,
      path: '/' + segments.join('/'),
      slug: page.slug,
      title: page.title,
      status: page.status,
      visibility: page.visibility,
    };
  }

  /**
   * The module is exactly as visible as its CMS page: unpublished or missing => 404;
   * public => anyone; logged_in_only => any signed-in user; admin_only => page managers only.
   * Denied callers get 404 (not 403) so a hidden module is indistinguishable from an absent one.
   * `cacheable` is true only when the answer is identical for every anonymous caller.
   */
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

  private async findPublished() {
    return this.prisma.recommendationDataset.findFirst({
      where: { status: 'published' },
      orderBy: { published_at: 'desc' },
    });
  }

  async getPublicGraph() {
    const d = await this.findPublished();
    if (!d) return { published: false, dataset: null };
    return {
      published: true,
      dataset: {
        id: d.id,
        wave: d.wave,
        generated_at: d.generated_at,
        published_at: d.published_at,
        payload: d.payload,
        stats: d.stats,
      },
    };
  }

  // ── Datasets (admin / MCP) ────────────────────────────────────────────────

  /** Validates and stores a draft. Accepts an object or a JSON string. */
  async createDraft(input: unknown, userId?: string) {
    const parsed = parseDataset(input);
    if (!parsed.ok) throw new BadRequestException({ message: 'Invalid dataset', errors: parsed.errors });
    const data = parsed.data;
    const stats = computeStats(data);
    const row = await this.prisma.recommendationDataset.create({
      data: {
        wave: data.wave,
        generated_at: new Date(data.generated_at),
        status: 'draft',
        payload: data as any,
        stats: stats as any,
        created_by: userId ?? null,
      },
    });
    await this.audit.log({
      event_type: 'recommendations.dataset_submitted',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: row.id,
      metadata: { wave: data.wave, ...stats },
    });
    const published = await this.findPublished();
    return {
      id: row.id,
      wave: row.wave,
      status: 'draft' as const,
      stats,
      diff_vs_published: diffDatasets(data, published ? (published.payload as unknown as Dataset) : null),
    };
  }

  async listDatasets() {
    const rows = await this.prisma.recommendationDataset.findMany({
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    const published = rows.find((r) => r.status === 'published') ?? null;
    return rows.map((r) => {
      const diff: DatasetDiff | null =
        r.status === 'draft'
          ? diffDatasets(r.payload as unknown as Dataset, published ? (published.payload as unknown as Dataset) : null)
          : null;
      return {
        id: r.id,
        wave: r.wave,
        status: r.status,
        generated_at: r.generated_at,
        published_at: r.published_at,
        stats: r.stats,
        created_at: r.created_at,
        diff_vs_published: diff,
      };
    });
  }

  async publish(id: string, userId: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Dataset not found');
    if (row.status === 'published') throw new BadRequestException('Dataset is already published');
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.recommendationDataset.updateMany({ where: { status: 'published' }, data: { status: 'archived' } }),
      this.prisma.recommendationDataset.update({
        where: { id },
        data: { status: 'published', published_at: now, published_by: userId },
      }),
    ]);
    await this.audit.log({
      event_type: 'recommendations.dataset_published',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: { wave: row.wave },
    });
    return { id, status: 'published', published_at: now };
  }

  async deleteDraft(id: string, userId?: string) {
    const row = await this.prisma.recommendationDataset.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Dataset not found');
    if (row.status !== 'draft') throw new BadRequestException('Only drafts can be deleted');
    await this.prisma.recommendationDataset.delete({ where: { id } });
    await this.audit.log({
      event_type: 'recommendations.dataset_deleted',
      user_id: userId,
      resource_type: 'recommendation_dataset',
      resource_id: id,
      metadata: { wave: row.wave },
    });
    return { message: 'Draft deleted' };
  }

  // ── Suggestions ───────────────────────────────────────────────────────────

  /** At most RATE_LIMIT_MAX per window per hashed IP. Returns false when over the limit. */
  allow(ipHash: string, now = Date.now()): boolean {
    const recent = (this.hits.get(ipHash) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX) {
      this.hits.set(ipHash, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(ipHash, recent);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (v.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) this.hits.delete(k);
    }
    return true;
  }

  static hashIp(ip: string): string {
    return crypto.createHash('sha256').update(ip).digest('hex');
  }

  /** The first X-Forwarded-For entry, else the socket address. */
  static clientIp(req: any): string {
    const fwd = req?.headers?.['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    return first || req?.ip || req?.socket?.remoteAddress || 'unknown';
  }

  /** Throws 429 when over the limit. */
  enforceRateLimit(ipHash: string) {
    if (!this.allow(ipHash)) {
      throw new HttpException('Too many suggestions. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async createSuggestion(dto: CreateSuggestionDto, ipHash: string | null) {
    const published = await this.findPublished();
    if (!published) throw new BadRequestException('Suggestions are not open yet');
    const payload = published.payload as unknown as Dataset;
    const node = payload.nodes.find((n) => n.id === dto.node_id && (n.type === 'author' || n.type === 'reviewer'));
    if (!node) throw new BadRequestException('Unknown person');
    const url = dto.suggested_url?.trim() || undefined;
    if (url && (url.length > 2048 || !isHttps(url))) throw new BadRequestException('The link must be an https:// URL');
    const note = dto.note?.trim() || undefined;
    if (!url && !note) throw new BadRequestException('Add a link or a note');
    const row = await this.prisma.recommendationSuggestion.create({
      data: { node_id: node.id, node_name: node.name, suggested_url: url ?? null, note: note ?? null, ip_hash: ipHash, status: 'new' },
    });
    void this.notifyStaff(node.name, url, note);
    return { ok: true as const, id: row.id };
  }

  async listSuggestions(opts: { status?: string; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const where = opts.status && (SUGGESTION_STATUSES as readonly string[]).includes(opts.status) ? { status: opts.status } : {};
    const [data, total] = await Promise.all([
      this.prisma.recommendationSuggestion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: { id: true, node_id: true, node_name: true, suggested_url: true, note: true, status: true, created_at: true },
      }),
      this.prisma.recommendationSuggestion.count({ where }),
    ]);
    return { data, total, page, limit };
  }

  async updateSuggestion(id: string, status: string, userId?: string) {
    const existing = await this.prisma.recommendationSuggestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Suggestion not found');
    const row = await this.prisma.recommendationSuggestion.update({ where: { id }, data: { status } });
    await this.audit.log({
      event_type: 'recommendations.suggestion_updated',
      user_id: userId,
      resource_type: 'recommendation_suggestion',
      resource_id: id,
      metadata: { from: existing.status, to: status },
    });
    return { id: row.id, status: row.status };
  }

  async exportSuggestionsCsv(): Promise<string> {
    const rows = await this.prisma.recommendationSuggestion.findMany({ orderBy: { created_at: 'desc' }, take: 10000 });
    const head = ['id', 'created_at', 'status', 'node_id', 'node_name', 'suggested_url', 'note'];
    const lines = rows.map((r) =>
      [r.id, r.created_at, r.status, r.node_id, r.node_name, r.suggested_url, r.note].map(csvField).join(','),
    );
    return [head.join(','), ...lines].join('\r\n') + '\r\n';
  }

  /** Best effort: email problems never fail a submission. */
  private async notifyStaff(name: string, url?: string, note?: string): Promise<void> {
    try {
      const cap = await this.prisma.capability.findUnique({ where: { name: 'recommendations.publish' } });
      const roleCaps = cap ? await this.prisma.roleCapability.findMany({ where: { capability_id: cap.id }, select: { role_name: true } }) : [];
      const staff = await this.prisma.user.findMany({
        where: { deleted_at: null, role_name: { in: ['owner', ...roleCaps.map((r) => r.role_name)] } },
        select: { email: true },
      });
      const text = `A visitor suggested a change for "${name}".\n\nLink: ${url ?? '(none)'}\nNote: ${note ?? '(none)'}\n\nReview it under Admin → Recommendations → Suggestions. (Visitor text is untrusted.)`;
      for (const s of staff) {
        await this.email.send({ to: s.email, subject: 'New recommendations suggestion', text }).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(`Suggestion notification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
