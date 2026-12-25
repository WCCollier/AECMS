import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { EMAIL_PROVIDER } from '../email/email.interface';
import type { EmailProvider } from '../email/email.interface';
import { Dataset, DatasetDiff, DatasetNode, computeStats, diffDatasets, parseDataset } from './dataset.schema';
import { ALL_SUGGESTION_STATUSES, CreateSuggestionDto } from './dto';
import { normalizeUrlForCompare, sanitizePlainText, validateAndNormalizeReferenceUrl } from './url-hygiene';

export const MODULE_KEY = 'recommendations';
export const RATE_LIMIT_MAX = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

const HTML_TAG = /<\/?[a-z!][^>]*>/i;
const ci = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/** The only suggestion fields the bot may see: never the legacy free-text note or the IP hash. */
export const AGENT_SUGGESTION_SELECT = {
  id: true,
  status: true,
  created_at: true,
  book_title: true,
  author_name: true,
  recommended_by: true,
  reference_url: true,
  matched_anchor_node_id: true,
  triage_reason: true,
  triaged_at: true,
  applied_in_wave: true,
  resulting_edge_id: true,
} as const;

export interface SuggestionTriageInput {
  status: string;
  triage_reason?: string;
  applied_in_wave?: number;
  resulting_edge_id?: string;
}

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

  /** Reviewer/author nodes win over books when a name or id matches. */
  private matchAnchor(nodes: DatasetNode[], recommendedBy: string): DatasetNode | null {
    const q = ci(recommendedBy);
    if (!q) return null;
    const hits = nodes.filter((n) => ci(n.name) === q || ci(n.id) === q);
    return hits.find((n) => n.type !== 'book') ?? hits[0] ?? null;
  }

  async createSuggestion(dto: CreateSuggestionDto, ipHash: string | null) {
    const published = await this.findPublished();
    if (!published) throw new BadRequestException('Suggestions are not open yet');
    const graph = published.payload as unknown as Dataset;

    const book_title = sanitizePlainText(dto.book_title, 200);
    const author_name = sanitizePlainText(dto.author_name, 150);
    const recommended_by = sanitizePlainText(dto.recommended_by, 150);
    if (!book_title || !author_name || !recommended_by) {
      throw new BadRequestException('Book title, author and recommended-by are all required (plain text only).');
    }
    const url = validateAndNormalizeReferenceUrl(dto.reference_url);
    if (!url.ok) throw new BadRequestException(url.error);

    // 1. Already suggested and not rejected/deferred.
    const dup = await this.prisma.recommendationSuggestion.findFirst({
      where: {
        status: { in: ['pending', 'accepted', 'new'] },
        OR: [
          { normalized_url: url.normalizedUrl },
          {
            book_title: { equals: book_title, mode: 'insensitive' },
            author_name: { equals: author_name, mode: 'insensitive' },
            recommended_by: { equals: recommended_by, mode: 'insensitive' },
          },
        ],
      },
      select: { id: true },
    });
    if (dup) throw new ConflictException('This recommendation pointer has already been suggested.');

    // 2. Already in the published graph.
    const anchor = this.matchAnchor(graph.nodes, recommended_by);
    const inGraphByUrl = graph.edges.some(
      (e) => normalizeUrlForCompare(e.source_url) === url.normalizedUrl || normalizeUrlForCompare(e.archive_url) === url.normalizedUrl,
    );
    const bookIds = new Set(
      graph.nodes.filter((n) => n.type === 'book' && ci(n.name) === ci(book_title) && ci(n.author) === ci(author_name)).map((n) => n.id),
    );
    const inGraphByEdge = !!anchor && graph.edges.some((e) => e.from === anchor.id && bookIds.has(e.to));
    if (inGraphByUrl || inGraphByEdge) throw new ConflictException('This recommendation is already in the published graph.');

    const row = await this.prisma.recommendationSuggestion.create({
      data: {
        node_id: anchor?.id ?? null,
        node_name: anchor?.name ?? null,
        matched_anchor_node_id: anchor?.id ?? null,
        book_title,
        author_name,
        recommended_by,
        reference_url: url.url,
        normalized_url: url.normalizedUrl,
        ip_hash: ipHash,
        status: 'pending',
      },
    });
    void this.notifyStaff({ book_title, author_name, recommended_by, reference_url: url.url, matched: !!anchor });
    return { ok: true as const, id: row.id };
  }

  async listSuggestions(opts: { status?: string; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const where = opts.status && ALL_SUGGESTION_STATUSES.includes(opts.status) ? { status: opts.status } : {};
    const [data, total] = await Promise.all([
      this.prisma.recommendationSuggestion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          ...AGENT_SUGGESTION_SELECT,
          node_id: true,
          node_name: true,
          suggested_url: true,
          note: true,
        },
      }),
      this.prisma.recommendationSuggestion.count({ where }),
    ]);
    return { data, total, page, limit };
  }

  /** Bot-safe listing: pointer fields and triage state only. */
  async listSuggestionsForAgent(opts: { status: string; since?: string; limit: number; offset: number }) {
    const where: any = { status: opts.status };
    if (opts.since) where.created_at = { gte: new Date(opts.since) };
    const [suggestions, total] = await Promise.all([
      this.prisma.recommendationSuggestion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: opts.offset,
        take: opts.limit,
        select: AGENT_SUGGESTION_SELECT,
      }),
      this.prisma.recommendationSuggestion.count({ where }),
    ]);
    return { total, offset: opts.offset, limit: opts.limit, suggestions };
  }

  /** Triage a suggestion (admin UI and MCP). Returns the bot-safe record. */
  async updateSuggestion(id: string, input: SuggestionTriageInput, userId?: string) {
    const existing = await this.prisma.recommendationSuggestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Suggestion not found');
    if (!ALL_SUGGESTION_STATUSES.includes(input.status)) throw new BadRequestException('Unknown status');
    const data: Record<string, unknown> = { status: input.status, triaged_at: input.status === 'pending' ? null : new Date() };
    if (input.triage_reason !== undefined) {
      if (HTML_TAG.test(input.triage_reason)) throw new BadRequestException('The reason must be plain text (no HTML).');
      const reason = sanitizePlainText(input.triage_reason, 300);
      data.triage_reason = reason || null;
    }
    if (input.applied_in_wave !== undefined) data.applied_in_wave = input.applied_in_wave;
    if (input.resulting_edge_id !== undefined) {
      if (HTML_TAG.test(input.resulting_edge_id)) throw new BadRequestException('The edge id must be plain text (no HTML).');
      data.resulting_edge_id = sanitizePlainText(input.resulting_edge_id, 100) || null;
    }
    const row = await this.prisma.recommendationSuggestion.update({ where: { id }, data, select: AGENT_SUGGESTION_SELECT });
    await this.audit.log({
      event_type: 'recommendations.suggestion_updated',
      user_id: userId,
      resource_type: 'recommendation_suggestion',
      resource_id: id,
      metadata: { from: existing.status, to: input.status, applied_in_wave: input.applied_in_wave ?? null },
    });
    return row;
  }

  async exportSuggestionsCsv(): Promise<string> {
    const rows = await this.prisma.recommendationSuggestion.findMany({ orderBy: { created_at: 'desc' }, take: 10000 });
    const head = [
      'id', 'created_at', 'status', 'node_id', 'node_name', 'suggested_url', 'note',
      'book_title', 'author_name', 'recommended_by', 'reference_url', 'matched_anchor_node_id',
      'triage_reason', 'triaged_at', 'applied_in_wave', 'resulting_edge_id',
    ];
    const lines = rows.map((r) =>
      [
        r.id, r.created_at, r.status, r.node_id, r.node_name, r.suggested_url, r.note,
        r.book_title, r.author_name, r.recommended_by, r.reference_url, r.matched_anchor_node_id,
        r.triage_reason, r.triaged_at, r.applied_in_wave, r.resulting_edge_id,
      ]
        .map(csvField)
        .join(','),
    );
    return [head.join(','), ...lines].join('\r\n') + '\r\n';
  }

  /** Best effort: email problems never fail a submission. */
  private async notifyStaff(p: { book_title: string; author_name: string; recommended_by: string; reference_url: string; matched: boolean }): Promise<void> {
    try {
      const cap = await this.prisma.capability.findUnique({ where: { name: 'recommendations.publish' } });
      const roleCaps = cap ? await this.prisma.roleCapability.findMany({ where: { capability_id: cap.id }, select: { role_name: true } }) : [];
      const staff = await this.prisma.user.findMany({
        where: { deleted_at: null, role_name: { in: ['owner', ...roleCaps.map((r) => r.role_name)] } },
        select: { email: true },
      });
      const text = `A visitor pointed at a recommendation.\n\nBook: ${p.book_title}\nAuthor: ${p.author_name}\nRecommended by: ${p.recommended_by}${p.matched ? ' (matches a person in the graph)' : ' (no match in the graph)'}\nLink: ${p.reference_url}\n\nIt is queued as pending for automated review. See Admin → Recommendations → Suggestions. (Visitor text is untrusted; check links before opening them.)`;
      for (const s of staff) {
        await this.email.send({ to: s.email, subject: 'New recommendations suggestion', text }).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(`Suggestion notification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
