/**
 * A small in-memory stand-in for PrismaService, used by the graph specs. It implements only what the
 * recommendations code calls, but it DOES enforce the constraints that matter for ordering bugs: unique keys,
 * the merged/merged_into CHECK, and transaction rollback (snapshot + restore).
 */
import { randomUUID } from 'crypto';

type Row = Record<string, any>;

class UniqueError extends Error {
  code = 'P2002';
  constructor(msg: string) {
    super(msg);
  }
}

const isPlainObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v);

export interface ModelSpec {
  pk: string;
  uniques?: string[][];
  defaults?: () => Row;
  check?: (row: Row) => string | null;
}

export function createFakePrisma() {
  const tables: Record<string, Row[]> = {};
  const specs: Record<string, ModelSpec> = {};
  const hooks: { beforeTx?: () => void } = {};

  const relationFilters: Record<string, (row: Row, field: string, cond: any) => boolean> = {
    recommendationIdentifier: (row, field, cond) =>
      field === 'node' ? tables.recommendationNode.some((n) => n.id === row.node_id && match(n, cond)) : true,
  };

  function match(row: Row, where?: Row, model?: string): boolean {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR') {
        if (!(v as Row[]).some((w) => match(row, w, model))) return false;
        continue;
      }
      if (k === 'AND') {
        if (!(Array.isArray(v) ? v : [v]).every((w: Row) => match(row, w, model))) return false;
        continue;
      }
      if (model && relationFilters[model] && k === 'node') {
        if (!relationFilters[model](row, k, v)) return false;
        continue;
      }
      const val = row[k];
      if (isPlainObj(v)) {
        if ('in' in v && !(v.in as unknown[]).includes(val)) return false;
        if ('not' in v && (v.not === null ? val === null || val === undefined : val === v.not)) return false;
        if ('contains' in v && !String(val ?? '').toLowerCase().includes(String(v.contains).toLowerCase())) return false;
        if ('equals' in v && val !== v.equals) return false;
        if ('gte' in v && !(val >= v.gte)) return false;
      } else if ((val ?? null) !== (v ?? null)) return false;
    }
    return true;
  }

  function checkUnique(model: string, rows: Row[], row: Row, except?: Row) {
    const spec = specs[model];
    for (const cols of [[spec.pk], ...(spec.uniques ?? [])]) {
      if (cols.some((c) => row[c] === null || row[c] === undefined)) continue;
      const clash = rows.find((r) => r !== except && cols.every((c) => r[c] === row[c]));
      if (clash) throw new UniqueError(`Unique constraint failed on ${model}(${cols.join(',')}) = ${cols.map((c) => row[c]).join(',')}`);
    }
    const bad = spec.check?.(row);
    if (bad) throw new Error(`Check constraint failed on ${model}: ${bad}`);
  }

  function define(model: string, spec: ModelSpec) {
    specs[model] = spec;
    tables[model] = [];
    const rows = () => tables[model];
    const fill = (data: Row): Row => ({ ...(spec.defaults?.() ?? {}), ...data });
    const sort = (list: Row[], orderBy: any) => {
      const specs2: Record<string, 'asc' | 'desc'>[] = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
      if (!specs2.length) return list;
      return [...list].sort((a, b) => {
        for (const o of specs2) {
          const [f, dir] = Object.entries(o)[0];
          const x = a[f];
          const y = b[f];
          if (x === y) continue;
          const c = x > y ? 1 : -1;
          return dir === 'desc' ? -c : c;
        }
        return 0;
      });
    };
    const clone = (r: Row) => structuredClone(r);
    /** Applies Prisma's `{ increment: n }` update operator. */
    const resolveData = (r: Row, data: Row): Row =>
      Object.fromEntries(Object.entries(data).map(([k, v]) => [k, isPlainObj(v) && 'increment' in v ? (r[k] ?? 0) + (v.increment as number) : v]));
    const pick = (r: Row, select?: Record<string, boolean>) => {
      const c = clone(r);
      return select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, c[k]])) : c;
    };
    const api = {
      findMany: async (args: Row = {}) => {
        let list = sort(rows().filter((r) => match(r, args.where, model)), args.orderBy);
        if (args.skip) list = list.slice(args.skip);
        if (args.take !== undefined) list = list.slice(0, args.take);
        return list.map((r) => pick(r, args.select));
      },
      findFirst: async (args: Row = {}) => {
        const list = sort(rows().filter((r) => match(r, args.where, model)), args.orderBy);
        return list[0] ? pick(list[0], args.select) : null;
      },
      findUnique: async (args: Row) => {
        const r = rows().find((x) => match(x, args.where, model));
        if (!r) return null;
        const out = pick(r, args.select);
        if (model === 'recommendationNode' && args.include) {
          if (args.include.identifiers) out.identifiers = tables.recommendationIdentifier.filter((i) => i.node_id === r.id).map(clone);
          if (args.include.slug_aliases) out.slug_aliases = tables.recommendationNodeSlugAlias.filter((i) => i.node_id === r.id).map(clone);
          if (args.include.merged_from) out.merged_from = tables.recommendationNode.filter((i) => i.merged_into_id === r.id).map(clone);
        }
        return out;
      },
      count: async (args: Row = {}) => rows().filter((r) => match(r, args.where, model)).length,
      create: async ({ data }: Row) => {
        const row = fill(data);
        if (spec.pk === 'id' && !row.id) row.id = randomUUID();
        checkUnique(model, rows(), row);
        rows().push(row);
        return clone(row);
      },
      createMany: async ({ data, skipDuplicates }: Row) => {
        let n = 0;
        for (const d of data as Row[]) {
          const row = fill(d);
          if (spec.pk === 'id' && !row.id) row.id = randomUUID();
          try {
            checkUnique(model, rows(), row);
          } catch (e) {
            if (skipDuplicates && e instanceof UniqueError) continue;
            throw e;
          }
          rows().push(row);
          n++;
        }
        return { count: n };
      },
      update: async ({ where, data, select }: Row) => {
        const r = rows().find((x) => match(x, where, model));
        if (!r) throw Object.assign(new Error(`${model} not found`), { code: 'P2025' });
        const d = resolveData(r, data);
        const next = { ...r, ...d };
        checkUnique(model, rows(), next, r);
        Object.assign(r, d);
        return pick(r, select);
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = rows().filter((x) => match(x, where, model));
        for (const r of hit) {
          const d = resolveData(r, data);
          const next = { ...r, ...d };
          checkUnique(model, rows(), next, r);
          Object.assign(r, d);
        }
        return { count: hit.length };
      },
      upsert: async ({ where, create, update }: Row) => {
        const r = rows().find((x) => match(x, where, model));
        if (r) return api.update({ where, data: update });
        return api.create({ data: create });
      },
      delete: async ({ where }: Row) => {
        const i = rows().findIndex((x) => match(x, where, model));
        if (i < 0) throw Object.assign(new Error(`${model} not found`), { code: 'P2025' });
        const [r] = rows().splice(i, 1);
        return clone(r);
      },
      deleteMany: async ({ where }: Row = {}) => {
        const keep = rows().filter((x) => !match(x, where, model));
        const count = rows().length - keep.length;
        tables[model] = keep;
        return { count };
      },
    };
    return api;
  }

  const nodeCheck = (r: Row) => ((r.status === 'merged') !== (r.merged_into_id !== null && r.merged_into_id !== undefined) ? 'merged/merged_into_id mismatch' : null);
  const prisma: Row = {
    recommendationNode: define('recommendationNode', {
      pk: 'id', uniques: [['slug']], check: nodeCheck,
      defaults: () => ({ status: 'active', metadata: {}, merged_into_id: null, archived_in_wave: null, archived_at: null, merged_at: null, is_seed: false, sort_order: 0, hop: 0, indie_status: 'unknown', field_provenance: {}, edit_version: 0 }),
    }),
    recommendationNodeSlugAlias: define('recommendationNodeSlugAlias', { pk: 'slug', defaults: () => ({ retired_in_wave: null }) }),
    recommendationIdentifier: define('recommendationIdentifier', { pk: 'id', uniques: [['node_id', 'kind', 'value_norm']], defaults: () => ({ source: 'dataset', value_raw: null, created_by: null }) }),
    recommendationEdge: define('recommendationEdge', { pk: 'id', uniques: [['evidence_key']], defaults: () => ({ status: 'active', metadata: {}, retired_in_wave: null }) }),
    recommendationShortlistGroup: define('recommendationShortlistGroup', { pk: 'id' }),
    recommendationShortlistItem: define('recommendationShortlistItem', { pk: 'id' }),
    recommendationPublishedGraph: define('recommendationPublishedGraph', { pk: 'key' }),
    recommendationDataset: define('recommendationDataset', {
      pk: 'id', defaults: () => ({ status: 'draft', applied_at: null, import_plan: null, import_report: null, published_at: null, published_by: null, created_at: new Date() }),
    }),
    recommendationGraphState: define('recommendationGraphState', { pk: 'key' }),
    recommendationSuggestion: define('recommendationSuggestion', { pk: 'id', defaults: () => ({ status: 'pending', matched_anchor_ref: null, matched_anchor_node_id: null, created_at: new Date() }) }),
    auditLog: define('auditLog', { pk: 'id' }),
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    __hooks: hooks,
    __tables: tables,
  };

  const snapshot = () => structuredClone(tables);
  prisma.$transaction = async (arg: any, _opts?: unknown) => {
    if (Array.isArray(arg)) return Promise.all(arg);
    hooks.beforeTx?.();
    const snap = snapshot();
    try {
      return await arg(prisma);
    } catch (err) {
      for (const k of Object.keys(tables)) tables[k] = snap[k];
      throw err;
    }
  };
  prisma.__snapshot = snapshot;
  return prisma as any;
}

export type FakePrisma = ReturnType<typeof createFakePrisma>;
