import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { Dataset } from './dataset.schema';
import { ApplyFailedError, ApplyResult, PlanBlockedError, applyDataset } from './identity/apply-dataset';
import { StoredImportPlan, readStoredPlan } from './identity/import-plan';
import { Tx, buildReadModels, bumpRevision, loadState, nextPublishWave, writeReadModels } from './identity/db-state';
import { ApplyMode, ApplyPlan, BaseStatusLike, DefaultedDecision, PlanSummary, changeCount, planApply } from './identity/plan-apply';
import { toPublicPayload } from './identity/public-payload';
import { RECOMMENDATION_NODE_HOOKS, RecommendationNodeHook } from './identity/types';
import { buildMatchIndex } from './identity/assemble';
import { READING_LIST_KEY, ReadingListMode, normalizeReadingListMode } from './reading-list/reading-list.constants';

export const GRAPH_SOURCE_KEY = 'recommendations.graph_source';
export type GraphSource = 'dataset' | 'tables';
export type ReportKind = 'publish' | 'backfill' | 'reapply' | 'rehearsal';
export type ReportMode = 'shadow' | 'strict' | 'dry_run';

export interface ImportReport {
  kind: ReportKind;
  mode: ReportMode;
  counts: {
    created: number; updated: number; archived: number; merged: number; edges_added: number; edges_retired: number;
    edges_updated: number; identifiers_added: number; shortlist_changed: number;
  };
  details: { renamed: number; reactivated: number };
  deduped_edges: { id: string; reason: string; duplicate_of?: string }[];
  blocking_suppressed: boolean;
  defaulted_decisions: DefaultedDecision[];
  roundtrip_equal: boolean | null;
  rehearsed_at: string | null;
  last_backfill_at: string | null;
  error: string | null;
  duration_ms: number;
}

/** Admin-facing error: `{ statusCode, code, message, ...extra }` (PRD 17, 8.9.1). */
export const apiError = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  new HttpException({ statusCode: status, code, message, ...extra }, status);

/** The plan without its execution internals: what the API returns as `apply_plan`. */
export function publicPlan(plan: ApplyPlan) {
  return { blocking: plan.blocking, blocking_items: plan.blocking_items, warnings: plan.warnings, summary: plan.summary, tombstones: plan.tombstones, archive_guard: plan.archive_guard, field_conflicts: plan.field_conflicts };
}

export const planBlockedError = (plan: ApplyPlan) =>
  apiError(409, 'plan_blocked', `${plan.blocking_items.length} blocking items need a decision`, { plan: publicPlan(plan) });

export function toCounts(s: PlanSummary): ImportReport['counts'] {
  return {
    created: s.created, updated: s.updated, archived: s.archived, merged: s.merged, edges_added: s.edges_added, edges_retired: s.edges_retired,
    edges_updated: s.edges_updated, identifiers_added: s.identifiers_added, shortlist_changed: s.shortlist_changed,
  };
}

export function buildReport(kind: ReportKind, mode: ReportMode, result: ApplyResult | null, extra: Partial<ImportReport> = {}): ImportReport {
  const plan = result?.plan;
  return {
    kind,
    mode,
    counts: plan ? toCounts(result!.summary) : toCounts({ created: 0, updated: 0, renamed: 0, reactivated: 0, archived: 0, merged: 0, edges_added: 0, edges_updated: 0, edges_retired: 0, identifiers_added: 0, shortlist_changed: 0 }),
    details: { renamed: plan?.summary.renamed ?? 0, reactivated: plan?.summary.reactivated ?? 0 },
    deduped_edges: plan?.edges.deduped ?? [],
    blocking_suppressed: (plan?.defaulted.length ?? 0) > 0,
    defaulted_decisions: plan?.defaulted ?? [],
    roundtrip_equal: null,
    rehearsed_at: null,
    last_backfill_at: null,
    error: null,
    duration_ms: result?.duration_ms ?? 0,
    ...extra,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Plumbing shared by the publish path and the admin graph tools: the cutover flag, the cold-start warm-up,
 * explicit transaction timeouts (P2028 -> 503 publish_timeout), and applying a dataset to the tables.
 */
@Injectable()
export class GraphEngine {
  private readonly logger = new Logger(GraphEngine.name);
  /** Overridable in tests. */
  txTimeoutMs = 60_000;
  txMaxWaitMs = 10_000;
  warmupTries = 3;
  warmupDelayMs = 2_000;

  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
    @Optional() @Inject(RECOMMENDATION_NODE_HOOKS) private hooks: RecommendationNodeHook[] = [],
  ) {
    this.hooks = hooks ?? [];
  }

  get nodeHooks(): RecommendationNodeHook[] {
    return this.hooks;
  }

  /** `dataset` unless the key is exactly `tables` (unset or unrecognised -> dataset). A read failure also means dataset. */
  async getGraphSource(): Promise<GraphSource> {
    try {
      return (await this.settings.getEffective(GRAPH_SOURCE_KEY)) === 'tables' ? 'tables' : 'dataset';
    } catch (err) {
      this.logger.warn(`Could not read ${GRAPH_SOURCE_KEY}; using dataset: ${err instanceof Error ? err.message : String(err)}`);
      return 'dataset';
    }
  }

  /** `off` unless the key is `owner` or `on`. A read failure also means off (the kill switch fails closed). */
  async getReadingListMode(): Promise<ReadingListMode> {
    try {
      return normalizeReadingListMode(await this.settings.getEffective(READING_LIST_KEY));
    } catch (err) {
      this.logger.warn(`Could not read ${READING_LIST_KEY}; using off: ${err instanceof Error ? err.message : String(err)}`);
      return 'off';
    }
  }

  /** Housekeeping hooks after a successful publish. Best effort: a failure is logged, never raised. */
  async afterPublish(): Promise<void> {
    for (const h of this.hooks) {
      try {
        await h.afterPublish?.();
      } catch (err) {
        this.logger.warn(`afterPublish hook failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * The reading-list match index for the published dataset (PRD 17, 8.8 and 9.4). Served from the read model row;
   * a missing or stale row self-heals (only that row is written). Null while the tables are not populated yet.
   */
  async matchIndexFor(d: { id: string; wave: number; payload: any }): Promise<{ etag: string; body: any } | null> {
    const row = await this.prisma.recommendationPublishedGraph.findUnique({ where: { key: 'match_index' } });
    let etag: string | null = row && row.dataset_id === d.id ? row.etag : null;
    let body: any = row && row.dataset_id === d.id ? row.body : null;
    if (!body) {
      const state = await loadState(this.prisma);
      const built = buildMatchIndex(state, d.wave);
      etag = built.etag;
      body = built;
      const hasBooks = (d.payload?.nodes ?? []).some((n: any) => n.type === 'book');
      if (built.books.length === 0 && hasBooks) return null;
      await this.prisma.recommendationPublishedGraph.upsert({
        where: { key: 'match_index' },
        create: { key: 'match_index', dataset_id: d.id, wave: d.wave, etag, body },
        update: { dataset_id: d.id, wave: d.wave, etag, body, generated_at: new Date() },
      });
    }
    return { etag: etag as string, body };
  }

  /** A trivial query (up to 3 tries) so a cold Neon compute wakes before any timeout clock starts. */
  async warmUp(): Promise<void> {
    for (let i = 0; i < this.warmupTries; i++) {
      try {
        await this.prisma.$queryRaw`SELECT 1`;
        return;
      } catch (err) {
        if (i < this.warmupTries - 1) await sleep(this.warmupDelayMs);
        else this.logger.warn(`Warm-up failed after ${this.warmupTries} tries: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** An interactive transaction with explicit timeouts. A timeout or maxWait overrun becomes 503 publish_timeout. */
  async runInTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn as any, { timeout: this.txTimeoutMs, maxWait: this.txMaxWaitMs });
    } catch (err) {
      if (err instanceof PlanBlockedError) throw planBlockedError(err.plan);
      if ((err as any)?.code === 'P2028') {
        this.logger.warn('Graph transaction timed out (P2028); nothing was changed');
        throw apiError(503, 'publish_timeout', 'The database was busy or waking up. Nothing was changed. Retry.');
      }
      throw err;
    }
  }

  /**
   * Dry-run plan against the current tables (read-only). The wave defaults to the one the next publish would
   * assign (never the client's number), so previews and rehearsals stamp exactly what a real publish stamps.
   */
  async previewPlan(dataset: Dataset, importPlan: unknown, mode: ApplyMode = 'strict', wave?: number, baseStatus?: BaseStatusLike | null): Promise<ApplyPlan> {
    const state = await loadState(this.prisma);
    const stampWave = wave ?? (await nextPublishWave(this.prisma));
    return planApply({ dataset: { ...dataset, wave: stampWave }, importPlan: readStoredPlan(importPlan), state, mode, baseStatus });
  }

  /**
   * Applies a dataset row to the tables inside `tx`, regenerates both read models, and records
   * applied_at + import_report on the row. The caller owns the transaction. Stamps `row.wave` (the server-assigned
   * wave for a published row), bumps the graph revision (a publish also becomes the latest publish) unless
   * `bump: false`, and returns the new revision.
   */
  async applyRow(
    tx: Tx,
    row: { id: string; wave: number; payload: unknown; import_plan: unknown; import_report?: unknown },
    kind: 'publish' | 'backfill' | 'reapply',
    mode: ApplyMode,
    opts: { bump?: boolean; baseStatus?: BaseStatusLike | null } = {},
    keepAdminFields = kind !== 'publish',
  ): Promise<{ report: ImportReport; result: ApplyResult; revision: number | null }> {
    const dataset = row.payload as Dataset;
    const importPlan: StoredImportPlan = readStoredPlan(row.import_plan);
    const result = await applyDataset(tx, dataset, { mode, importPlan, hooks: this.hooks, wave: row.wave, baseStatus: opts.baseStatus, keepAdminFields });
    // A publish always bumps (and becomes the latest publish). A backfill / reapply only bumps when it actually changed
    // the graph: a no-op re-apply is not a mutation and must not make every open draft look stale.
    const mutated = kind === 'publish' || changeCount(result.summary) > 0;
    const revision = opts.bump === false || !mutated ? null : await bumpRevision(tx, kind === 'publish' ? { publishedDatasetId: row.id } : {});
    const state = await loadState(tx);
    const built = buildReadModels(state, { schema_version: 1, generated_at: dataset.generated_at, wave: row.wave });
    await writeReadModels(tx, row.id, row.wave, built);
    const now = new Date();
    const prev = (row.import_report ?? null) as Partial<ImportReport> | null;
    const report = buildReport(kind, mode, result, {
      last_backfill_at: kind === 'backfill' ? now.toISOString() : kind === 'reapply' ? prev?.last_backfill_at ?? null : null,
    });
    await tx.recommendationDataset.update({ where: { id: row.id }, data: { applied_at: now, import_report: report as any } });
    return { report, result, revision };
  }

  /** Persists a failed apply outside the (rolled back) transaction. Never throws. */
  async recordFailure(datasetId: string, kind: ReportKind, mode: ReportMode, error: string, prev?: unknown): Promise<ImportReport> {
    const report = buildReport(kind, mode, null, {
      error,
      last_backfill_at: kind === 'reapply' ? ((prev as Partial<ImportReport> | null)?.last_backfill_at ?? null) : null,
    });
    try {
      await this.prisma.recommendationDataset.update({ where: { id: datasetId }, data: { import_report: report as any } });
    } catch (err) {
      this.logger.warn(`Could not store the apply failure: ${err instanceof Error ? err.message : String(err)}`);
    }
    return report;
  }

  /** Best-effort assembly of the live read model rows, for self-healing and match-index refreshes. */
  async rebuildReadModels(datasetId: string, wave: number, generatedAt: string, tx?: Tx): Promise<ReturnType<typeof buildReadModels>> {
    const client: any = tx ?? this.prisma;
    const state = await loadState(client);
    const built = buildReadModels(state, { schema_version: 1, generated_at: generatedAt, wave });
    await writeReadModels(client, datasetId, wave, built);
    return built;
  }

  /** Public-safe tables-mode payload for a published dataset; self-heals a missing or stale read model row. */
  async publicPayloadFromTables(d: { id: string; wave: number; payload: any }): Promise<unknown | null> {
    const row = await this.prisma.recommendationPublishedGraph.findUnique({ where: { key: 'graph' } });
    let body: unknown = row && row.dataset_id === d.id ? row.body : null;
    if (!body) {
      const built = await this.rebuildReadModels(d.id, d.wave, d.payload.generated_at);
      body = built.graph.payload;
    }
    const nodes = (body as any)?.nodes;
    // An unpopulated table set must never replace a live graph.
    if (!Array.isArray(nodes) || (nodes.length === 0 && (d.payload?.nodes?.length ?? 0) > 0)) return null;
    return toPublicPayload(body, 'tables');
  }
}
