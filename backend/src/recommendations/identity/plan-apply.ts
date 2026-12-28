import * as crypto from 'crypto';
import { Dataset, DatasetEdge, DatasetNode } from '../dataset.schema';
import { normalizeUrlForCompare } from '../url-hygiene';
import { EDITABLE_NODE_FIELDS, EditableNodeField, StoredImportPlan, emptyImportPlan } from './import-plan';
import { planAdminFieldMerge } from './merge-fields';
import { NormalizedIdentifier, STRONG_IDENTIFIER_KINDS, matchKey, normAuthor, normTitle, normalizeIdentifier } from './normalize';
import { canonicalJson, sha256Hex } from './public-payload';
import { AliasRow, EdgeRow, FieldProvenance, GraphState, GroupRow, ItemRow, NodeRow } from './types';

/**
 * The pure, read-only wave planner (PRD 17, 8.5). planApply(dataset, import_plan, tables) -> an ApplyPlan.
 * It never touches a database: the executor (apply-dataset.ts) performs the plan, createDraft and
 * GET .../plan return it as `apply_plan`, and verify uses it as the read-only "second apply" check.
 */

export type ApplyMode = 'shadow' | 'strict';

export interface BlockingItem {
  code: string;
  slug?: string;
  readers?: number;
  options?: string[];
  [k: string]: unknown;
}
export interface PlanWarning {
  code: string;
  slug?: string;
  message: string;
}
export interface DefaultedDecision {
  code: string;
  slug: string;
  applied: string;
  generated_slug?: string;
  count?: number;
}
export interface PlanSummary {
  created: number;
  updated: number;
  renamed: number;
  reactivated: number;
  archived: number;
  merged: number;
  edges_added: number;
  edges_updated: number;
  edges_retired: number;
  identifiers_added: number;
  shortlist_changed: number;
}
export const emptySummary = (): PlanSummary => ({
  created: 0, updated: 0, renamed: 0, reactivated: 0, archived: 0, merged: 0,
  edges_added: 0, edges_updated: 0, edges_retired: 0, identifiers_added: 0, shortlist_changed: 0,
});
/** Total number of changes; renamed and reactivated are subsets of `updated` and are not added again. */
export const changeCount = (s: PlanSummary) =>
  s.created + s.updated + s.archived + s.merged + s.edges_added + s.edges_updated + s.edges_retired + s.identifiers_added + s.shortlist_changed;

export interface EdgePlan {
  creates: EdgeRow[];
  updates: { id: string; patch: Partial<EdgeRow> }[];
  retires: string[];
  reactivated: number;
  deduped: { id: string; reason: string; duplicate_of?: string }[];
}
export interface ShortlistPlan {
  changed: boolean;
  groups: { id: string; reader_type: string; blurb: string | null; sort_order: number }[];
  items: { id: string; group_id: string; node_id: string; why: string; quote: string | null; source_url: string | null; sort_order: number }[];
}
export interface MergePair {
  survivor_id: string;
  loser_id: string;
  key: string;
}
export interface IdentAdd {
  node_id: string;
  kind: string;
  value_norm: string;
  value_raw: string | null;
}
export interface ApplyPlan {
  mode: ApplyMode;
  wave: number;
  blocking: boolean;
  blocking_items: BlockingItem[];
  warnings: PlanWarning[];
  defaulted: DefaultedDecision[];
  error: string | null;
  summary: PlanSummary;
  creates: NodeRow[];
  updates: { id: string; patch: Partial<NodeRow> }[];
  slugRewrites: { id: string; slug: string }[];
  aliasAdds: AliasRow[];
  aliasDeletes: string[];
  identAdds: IdentAdd[];
  merges: MergePair[];
  archives: string[];
  /** incoming slug -> node uid */
  bindings: Map<string, string>;
  edges: EdgePlan;
  shortlist: ShortlistPlan;
  /** Every admin-edited field the dataset would change, open or already decided, with both values (review UI). */
  field_conflicts: FieldConflictView[];
  /** Read-only description of what this plan does to archived / merged / retired rows (review UI). */
  tombstones: TombstoneDiff;
  /** The mass-archive guard that applies to this plan (the threshold depends on the draft's base status). */
  archive_guard: ArchiveGuard;
}

export interface FieldConflictView {
  slug: string;
  uid: string;
  name: string;
  field: EditableNodeField;
  admin_value: unknown;
  incoming_value: unknown;
  /** hashes the operator's decision must echo (binds the decision to these exact values) */
  admin_hash: string;
  incoming_hash: string;
  /** the decision in force for these exact values; null = open */
  choice: 'keep_admin' | 'accept_incoming' | null;
  /** a saved decision exists but was made for different values, so it was ignored */
  decision_stale: boolean;
  edited_at: string | null;
  edited_by: string | null;
  revision: number | null;
}
/** The hash a field-conflict decision is bound to. */
export const fieldValueHash = (v: unknown) => sha256Hex(canonicalJson(v ?? null));

export type BaseStatusLike = 'current' | 'stale_soft' | 'stale_hard' | 'unknown';

/** The mass-archive threshold. Never weaker for a stale or unknown base. Any archive at all still needs acknowledgement. */
export const STANDARD_ARCHIVE_FLOOR = 20;
export const STANDARD_ARCHIVE_SHARE = 0.1;
export const STALE_ARCHIVE_FLOOR = 5;
export const STALE_ARCHIVE_SHARE = 0.05;
export function archiveThreshold(activeCount: number, base?: BaseStatusLike | null): { threshold: number; applied: 'standard' | 'stale'; standard: number; stale: number } {
  const standard = Math.max(STANDARD_ARCHIVE_FLOOR, Math.floor(activeCount * STANDARD_ARCHIVE_SHARE));
  const stale = Math.max(STALE_ARCHIVE_FLOOR, Math.floor(activeCount * STALE_ARCHIVE_SHARE));
  const isStale = !!base && base !== 'current';
  return { threshold: isStale ? Math.min(stale, standard) : standard, applied: isStale ? 'stale' : 'standard', standard, stale };
}

export interface ArchiveGuard {
  threshold: number;
  applied: 'standard' | 'stale';
  standard_threshold: number;
  stale_threshold: number;
  base_status: BaseStatusLike | null;
  active_nodes: number;
  would_archive: number;
  large: boolean;
}

export interface TombstoneNodeRef { uid: string; slug: string; name: string }
export interface TombstoneEdgeRef { id: string; public_id: string; from: string; to: string; relation: string }
export interface MergedResolution {
  /** the incoming dataset slug */
  slug: string;
  via: 'alias' | 'uid' | 'decision';
  /** the merged tombstone (when known) */
  loser?: TombstoneNodeRef;
  survivor: TombstoneNodeRef;
}
/** Each list is capped (see TOMBSTONE_LIST_CAP); `*_total` are the real counts. */
export interface TombstoneDiff {
  nodes_reactivated: TombstoneNodeRef[];
  nodes_archived: TombstoneNodeRef[];
  merged_resolved: MergedResolution[];
  edges_reactivated: TombstoneEdgeRef[];
  edges_retired: TombstoneEdgeRef[];
  totals: { nodes_reactivated: number; nodes_archived: number; merged_resolved: number; edges_reactivated: number; edges_retired: number };
}
export const TOMBSTONE_LIST_CAP = 100;

export interface PlanInput {
  dataset: Dataset;
  importPlan?: StoredImportPlan | null;
  state: GraphState;
  mode: ApplyMode;
  /** distinct reader counts per node id (PR 1 hook); empty in PR 0 */
  readers?: Map<string, number>;
  newId?: () => string;
  /** Where the draft's base stands against the live graph; a stale or unknown base lowers the mass-archive threshold. */
  baseStatus?: BaseStatusLike | null;
  /**
   * Re-running an already published dataset (reapply / backfill): an admin-edited field the dataset would change is KEPT
   * (recorded as a default) instead of blocking or being overwritten, whatever decisions were saved at publish time.
   */
  keepAdminFields?: boolean;
}

export const MAX_SLUG = 120;
const GENERATED_SLUG_TRIES = 20;
const META_OWNED = ['tone', 'cautions', 'first_seen', 'seed_rank'] as const;

export const sourceUrlKey = (url: string) => normalizeUrlForCompare(url) ?? url;
export const evidenceKey = (src: string, tgt: string, relation: string, urlKey: string) =>
  sha256Hex(`${src}|${tgt}|${relation}|${urlKey}`);

/** Slug with a suffix appended, the base truncated so the whole stays within 120 characters. */
export const withSuffix = (slug: string, suffix: string) => slug.slice(0, MAX_SLUG - suffix.length) + suffix;

interface Binding {
  slug: string;
  idx: number;
  node: NodeRow | null;
  newId: string | null;
  how: string;
  reactivate: boolean;
  secondary: boolean;
  blocked: boolean;
  forcedNew: boolean;
  slugOverride?: string;
}

type SlugHolder = { type: 'node'; node: NodeRow } | { type: 'alias'; node: NodeRow; alias: AliasRow };

export function planApply(input: PlanInput): ApplyPlan {
  const { dataset, state, mode } = input;
  const importPlan = input.importPlan ?? emptyImportPlan();
  const decisions = importPlan.nodes ?? {};
  const ack = importPlan.ack ?? { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false };
  const readers = input.readers ?? new Map<string, number>();
  const newId = input.newId ?? crypto.randomUUID;
  const wave = dataset.wave;
  const shadow = mode === 'shadow';

  const blocking: BlockingItem[] = [];
  const warnings: PlanWarning[] = [];
  const defaulted: DefaultedDecision[] = [];
  let error: string | null = null;
  const warn = (code: string, slug: string | undefined, message: string) => warnings.push({ code, slug, message });
  const readersOf = (id: string) => readers.get(id) ?? 0;

  // ── indexes over current tables ────────────────────────────────────────
  const nodeById = new Map(state.nodes.map((n) => [n.id, n]));
  const nodeBySlug = new Map(state.nodes.map((n) => [n.slug, n]));
  const aliasBySlug = new Map(state.aliases.map((a) => [a.slug, a]));
  const mergedOrigin = new Set<string>();
  const mergedKeys = new Map<string, string>(); // a merged loser's original slug -> its match key
  for (const n of state.nodes) {
    if (n.status !== 'merged') continue;
    const orig = n.slug.replace(/~merged-[0-9a-f]{8}$/, '');
    mergedOrigin.add(orig);
    mergedKeys.set(orig, n.match_key);
  }
  const survivorOf = (n: NodeRow): NodeRow => {
    let cur = n;
    for (let i = 0; i < 5 && cur.status === 'merged' && cur.merged_into_id; i++) cur = nodeById.get(cur.merged_into_id) ?? cur;
    return cur;
  };
  const identsOf = new Map<string, Set<string>>();
  const strongOwners = new Map<string, Set<string>>();
  for (const i of state.identifiers) {
    const k = `${i.kind}|${i.value_norm}`;
    (identsOf.get(i.node_id) ?? identsOf.set(i.node_id, new Set()).get(i.node_id)!).add(k);
    if (STRONG_IDENTIFIER_KINDS.includes(i.kind)) (strongOwners.get(k) ?? strongOwners.set(k, new Set()).get(k)!).add(i.node_id);
  }
  const byMatchKey = new Map<string, NodeRow[]>();
  for (const n of state.nodes) if (n.status !== 'merged') (byMatchKey.get(n.match_key) ?? byMatchKey.set(n.match_key, []).get(n.match_key)!).push(n);
  const holderOf = (slug: string, exceptNodeId?: string): SlugHolder | null => {
    const n = nodeBySlug.get(slug);
    if (n && n.id !== exceptNodeId) return { type: 'node', node: n };
    const a = aliasBySlug.get(slug);
    if (a) {
      const owner = nodeById.get(a.node_id);
      if (owner && owner.id !== exceptNodeId) return { type: 'alias', node: owner, alias: a };
    }
    return null;
  };

  // ── incoming description ───────────────────────────────────────────────
  const incoming = dataset.nodes;
  const incomingSlugs = new Set(incoming.map((n) => n.id));
  const wantKey = (n: DatasetNode) => matchKey(n.type, n.name, n.author);
  const incIdents = new Map<string, NormalizedIdentifier[]>();
  for (const n of incoming) {
    const list: NormalizedIdentifier[] = [];
    const seen = new Set<string>();
    const push = (x: NormalizedIdentifier | null, label: string) => {
      if (!x) return warn('identifier_invalid', n.id, `Ignored invalid identifier ${label}`);
      const k = `${x.kind}|${x.value_norm}`;
      if (!seen.has(k)) {
        seen.add(k);
        list.push(x);
      }
    };
    for (const i of n.identifiers ?? []) push(normalizeIdentifier(i.kind, i.value), `${i.kind}:${i.value}`);
    for (const a of n.aliases ?? []) {
      const kind = n.type === 'book' ? 'title_alias' : 'name_alias';
      const norm = kind === 'title_alias' ? normTitle(a) : normAuthor(a);
      if (norm) push({ kind, value_norm: norm, value_raw: a.slice(0, 200) }, `alias ${a}`);
    }
    incIdents.set(n.id, list);
  }
  const corroborates = (holder: NodeRow, n: DatasetNode) =>
    holder.match_key === wantKey(n) || (incIdents.get(n.id) ?? []).some((i) => identsOf.get(holder.id)?.has(`${i.kind}|${i.value_norm}`));

  // ── binding ────────────────────────────────────────────────────────────
  const bindings = new Map<string, Binding>();
  const claimed = new Map<string, string>(); // node id -> incoming slug (primary claimant)
  const assignedSlugs = new Set<string>(); // slugs given to new/renamed nodes in this plan
  const slugRewrites: ApplyPlan['slugRewrites'] = [];
  const aliasDeletes: string[] = [];
  const merges: MergePair[] = [];
  const skipIdents = new Map<string, Set<string>>(); // incoming slug -> "kind|norm" implicitly or explicitly skipped
  const skipFor = (slug: string) => skipIdents.get(slug) ?? skipIdents.set(slug, new Set()).get(slug)!;

  const mk = (n: DatasetNode, idx: number, b: Partial<Binding>): Binding => ({
    slug: n.id, idx, node: null, newId: null, how: 'new', reactivate: false, secondary: false, blocked: false, forcedNew: false, ...b,
  });
  const mergedResolved = new Map<string, MergedResolution>();
  const ref = (x: NodeRow): TombstoneNodeRef => ({ uid: x.id, slug: x.slug, name: x.name });
  const bindExisting = (n: DatasetNode, idx: number, node: NodeRow, how: string): Binding => {
    const target = survivorOf(node);
    if (node.status === 'merged' && target.id !== node.id) {
      mergedResolved.set(n.id, { slug: n.id, via: how === 'uid' ? 'uid' : how === 'decision_bind' || how === 'decision_merge' ? 'decision' : 'alias', loser: ref(node), survivor: ref(target) });
    }
    const secondary = claimed.has(target.id) && claimed.get(target.id) !== n.id;
    if (!secondary) claimed.set(target.id, n.id);
    return mk(n, idx, { node: target, how, reactivate: target.status === 'archived', secondary });
  };
  const bindNew = (n: DatasetNode, idx: number, how: string, extra: Partial<Binding> = {}): Binding => {
    const slug = extra.slugOverride ?? n.id;
    assignedSlugs.add(slug);
    return mk(n, idx, { newId: newId(), how, ...extra });
  };
  const blockedBinding = (n: DatasetNode, idx: number): Binding => mk(n, idx, { newId: `blocked:${n.id}`, how: 'blocked', blocked: true });

  const holderInfo = (h: SlugHolder) => ({ uid: h.node.id, status: h.node.status, name: h.node.name });

  /** The slug is taken by something other than `self` (tables, or another new/renamed node of this plan). */
  const slugTaken = (slug: string, selfId?: string, avoidIncoming = false) =>
    !!holderOf(slug, selfId) || assignedSlugs.has(slug) || (avoidIncoming && incomingSlugs.has(slug));

  /** Candidates `<slug>-w<wave>`, `-2` ... `-20`; binds to an existing node with the same match key (reapply idempotency). */
  const generateSlug = (n: DatasetNode): { slug: string; bindTo: NodeRow | null } | null => {
    const mkey = wantKey(n);
    for (let i = 1; i <= GENERATED_SLUG_TRIES; i++) {
      const cand = withSuffix(n.id, i === 1 ? `-w${wave}` : `-w${wave}-${i}`);
      const existing = nodeBySlug.get(cand);
      if (existing && existing.status !== 'merged' && existing.match_key === mkey) return { slug: cand, bindTo: existing };
      if (!slugTaken(cand, undefined, true)) return { slug: cand, bindTo: null };
    }
    return null;
  };

  const resolveSlugCollision = (n: DatasetNode, idx: number, holder: SlugHolder, forRename: boolean): Binding => {
    const dec = decisions[n.id];
    const choice = dec?.action === 'reclaim' ? 'new_work_reclaim_slug' : dec?.slug_collision;
    const reclaimable =
      (holder.type === 'node' && holder.node.status === 'archived') || (holder.type === 'alias');
    const options = ['reactivate', ...(reclaimable ? ['new_work_reclaim_slug'] : []), 'new_work_rename'];
    const blockItem = (extra: Record<string, unknown> = {}): Binding => {
      blocking.push({
        code: 'slug_collision', slug: n.id, holder: holderInfo(holder), incoming: { name: n.name }, options,
        readers: readersOf(holder.node.id), ...extra,
      });
      return blockedBinding(n, idx);
    };
    if (choice === 'reactivate') return bindExisting(n, idx, holder.node, forRename ? 'collision_reactivate' : 'slug');
    if (choice === 'new_work_reclaim_slug') {
      if (!reclaimable) return blockItem({ reason: 'holder_is_active' });
      if (holder.type === 'alias' && mergedOrigin.has(n.id) && !ack.reclaim_merged_alias.includes(n.id)) {
        return blockItem({ reason: 'needs_ack_reclaim_merged_alias' });
      }
      if (holder.type === 'node') slugRewrites.push({ id: holder.node.id, slug: withSuffix(n.id, `~a${wave}`) });
      else aliasDeletes.push(holder.alias.slug);
      return forRename ? mk(n, idx, { how: 'reclaim' }) : bindNew(n, idx, 'reclaim', { forcedNew: true });
    }
    if (choice === 'new_work_rename') {
      const to = dec?.rename_to;
      if (!to || slugTaken(to, undefined, true)) return blockItem({ reason: 'rename_to_unavailable' });
      return bindNew(n, idx, 'rename_new', { slugOverride: to, forcedNew: true });
    }
    if (shadow) {
      const gen = generateSlug(n);
      if (!gen) {
        error = 'slug_default_exhausted';
        return blockedBinding(n, idx);
      }
      defaulted.push({ code: 'slug_collision', slug: n.id, applied: 'new_work_rename', generated_slug: gen.slug });
      if (gen.bindTo) {
        const b = bindExisting(n, idx, gen.bindTo, 'generated_slug');
        b.slugOverride = gen.slug;
        return b;
      }
      return bindNew(n, idx, 'generated_slug', { slugOverride: gen.slug, forcedNew: true });
    }
    return blockItem();
  };

  const checkKindChange = (n: DatasetNode, idx: number, b: Binding): Binding => {
    const node = b.node;
    if (!node || node.kind === n.type) return b;
    const personChange = node.kind !== 'book' && n.type !== 'book';
    if (personChange) {
      warn('kind_change', n.id, `${node.kind} -> ${n.type} (changed in place)`);
      return b;
    }
    const r = readersOf(node.id);
    if (r > 0) {
      if (shadow) {
        defaulted.push({ code: 'kind_change_with_readers', slug: n.id, applied: 'in_place' });
        warn('kind_change', n.id, `${node.kind} -> ${n.type} (changed in place)`);
        return b;
      }
      blocking.push({ code: 'kind_change_with_readers', slug: n.id, uid: node.id, from: node.kind, to: n.type, readers: r, options: ['new'] });
      return { ...b, blocked: true };
    }
    warn('kind_change', n.id, `${node.kind} -> ${n.type} (changed in place; no readers)`);
    return b;
  };

  const pass1 = (n: DatasetNode, idx: number): Binding | null => {
    const dec = decisions[n.id];
    // 1. explicit operator decision
    if (dec?.action) {
      if (dec.action === 'bind') {
        const target = dec.uid ? nodeById.get(dec.uid) : undefined;
        if (target) return checkKindChange(n, idx, bindExisting(n, idx, target, 'decision_bind'));
        warn('decision_stale', n.id, 'The saved "bind" decision points at a node that no longer exists; ignored');
      } else if (dec.action === 'new' || dec.action === 'reclaim') {
        const h = holderOf(n.id);
        if (h) return resolveSlugCollision(n, idx, h, false);
        return bindNew(n, idx, 'decision_new', { forcedNew: true });
      } else if (dec.action === 'merge') {
        const survivor = dec.merge_into ? nodeById.get(dec.merge_into) : undefined;
        if (survivor) {
          const sv = survivorOf(survivor);
          const h = holderOf(n.id);
          const loser = h ? survivorOf(h.node) : undefined;
          if (loser && loser.id !== sv.id && loser.status !== 'merged') {
            if (sv.status !== 'active') warn('merge_survivor_inactive', n.id, 'The merge survivor is not active');
            else merges.push({ survivor_id: sv.id, loser_id: loser.id, key: n.id });
          }
          return bindExisting(n, idx, sv, 'decision_merge');
        }
        warn('decision_stale', n.id, 'The saved "merge" decision points at a node that no longer exists; ignored');
      }
    }
    // 2. incoming uid
    if (n.uid) {
      const target = nodeById.get(n.uid);
      if (!target) warn('unknown_uid', n.id, 'The uid is not in this database; ignored');
      else {
        const sv = survivorOf(target);
        if (sv.match_key !== wantKey(n)) {
          if (shadow) {
            defaulted.push({ code: 'uid_mismatch', slug: n.id, applied: 'ignored_uid' });
          } else {
            blocking.push({
              code: 'uid_mismatch', slug: n.id, uid: sv.id, existing: { name: sv.name, slug: sv.slug }, incoming: { name: n.name },
              options: ['bind', 'new'], readers: readersOf(sv.id),
            });
            return blockedBinding(n, idx);
          }
        } else {
          if (target.status === 'merged' && sv.id !== target.id) mergedResolved.set(n.id, { slug: n.id, via: 'uid', loser: ref(target), survivor: ref(sv) });
          return checkKindChange(n, idx, bindExisting(n, idx, sv, 'uid'));
        }
      }
    }
    // 3. slug equals a node's current slug or an alias
    const h = holderOf(n.id);
    if (h) {
      if (h.type === 'node') {
        if (h.node.status === 'active') return checkKindChange(n, idx, bindExisting(n, idx, h.node, 'slug'));
        if (h.node.status === 'archived' && corroborates(h.node, n)) return checkKindChange(n, idx, bindExisting(n, idx, h.node, 'reactivate'));
        return resolveSlugCollision(n, idx, h, false);
      }
      if (corroborates(h.node, n) || mergedKeys.get(n.id) === wantKey(n) || h.node.status === 'merged') {
        const b = bindExisting(n, idx, h.node, 'alias');
        if (mergedOrigin.has(n.id) && b.node && !mergedResolved.has(n.id)) {
          mergedResolved.set(n.id, { slug: n.id, via: 'alias', survivor: ref(b.node) });
        }
        // An alias made by a merge resolves to the survivor and must not rename it back to the loser's slug.
        if (mergedOrigin.has(n.id) && b.node) b.slugOverride = b.node.slug;
        return checkKindChange(n, idx, b);
      }
      return resolveSlugCollision(n, idx, h, false);
    }
    // 4. declared previous_ids
    for (const prev of n.previous_ids ?? []) {
      if (incomingSlugs.has(prev)) continue;
      const ph = holderOf(prev);
      if (ph && !claimed.has(survivorOf(ph.node).id)) return checkKindChange(n, idx, bindExisting(n, idx, ph.node, 'previous_id'));
    }
    return null;
  };

  const pass2 = (n: DatasetNode, idx: number): Binding => {
    // 5 / 6. strong identifier
    const strong = (incIdents.get(n.id) ?? []).filter((i) => STRONG_IDENTIFIER_KINDS.includes(i.kind));
    const cand = new Map<string, NodeRow>();
    for (const i of strong) {
      for (const id of strongOwners.get(`${i.kind}|${i.value_norm}`) ?? []) {
        const node = nodeById.get(id);
        if (node && node.status !== 'merged') cand.set(id, node);
      }
    }
    if (cand.size === 1) {
      const only = [...cand.values()][0];
      if (!incomingSlugs.has(only.slug) && !claimed.has(only.id)) return checkKindChange(n, idx, bindExisting(n, idx, only, 'identifier'));
    }
    if (cand.size > 0) {
      if (shadow) {
        defaulted.push({ code: 'duplicate_work', slug: n.id, applied: 'new' });
        strong.forEach((i) => skipFor(n.id).add(`${i.kind}|${i.value_norm}`));
        const holder = holderOf(n.id);
        if (holder) return resolveSlugCollision(n, idx, holder, false);
        return bindNew(n, idx, 'default_new', { forcedNew: true });
      }
      blocking.push({
        code: 'duplicate_work', slug: n.id, matches: [...cand.values()].map((c) => ({ uid: c.id, slug: c.slug, name: c.name, status: c.status })),
        options: ['bind', 'new', 'merge'], readers: Math.max(0, ...[...cand.keys()].map(readersOf)),
      });
      return blockedBinding(n, idx);
    }
    // 7. normalized match key equals exactly one unclaimed node
    const mkNodes = (byMatchKey.get(wantKey(n)) ?? []).filter((c) => !claimed.has(c.id) && !incomingSlugs.has(c.slug));
    if (mkNodes.length === 1) {
      if (shadow) {
        defaulted.push({ code: 'probable_rename', slug: n.id, applied: 'new' });
      } else {
        blocking.push({
          code: 'probable_rename', slug: n.id, candidate: { uid: mkNodes[0].id, slug: mkNodes[0].slug, name: mkNodes[0].name, status: mkNodes[0].status },
          incoming: { name: n.name }, options: ['bind', 'new'], readers: readersOf(mkNodes[0].id),
        });
        return blockedBinding(n, idx);
      }
    }
    // 8. new node, subject to the slug namespace rule
    const h = holderOf(n.id);
    if (h) return resolveSlugCollision(n, idx, h, false);
    return bindNew(n, idx, 'new');
  };

  const deferred: number[] = [];
  incoming.forEach((n, idx) => {
    const b = pass1(n, idx);
    if (b) bindings.set(n.id, b);
    else deferred.push(idx);
  });
  for (const idx of deferred) bindings.set(incoming[idx].id, pass2(incoming[idx], idx));

  // Two incoming slugs can resolve to one node (a survivor and the loser it absorbed, listed in either order). The
  // node's CURRENT content must come from the entry that uses the node's own slug, never from an alias of a merged
  // loser, so a restored or re-uploaded older dataset cannot write the loser's content onto the survivor.
  {
    const byNode = new Map<string, Binding[]>();
    for (const b of bindings.values()) if (b.node && !b.blocked) (byNode.get(b.node.id) ?? byNode.set(b.node.id, []).get(b.node.id)!).push(b);
    for (const [nodeId, group] of byNode) {
      if (group.length < 2) continue;
      const own = group.find((b) => b.slug === b.node!.slug);
      const primary = group.find((b) => !b.secondary);
      if (!own || !primary || own === primary) continue;
      primary.secondary = true;
      own.secondary = false;
      own.reactivate = primary.reactivate;
      claimed.set(nodeId, own.slug);
    }
  }

  // A bound existing node that must change slug may land on a slug held by an archived node or an alias
  // (the rename follows the same namespace rule as a new node).
  for (const [slug, b] of [...bindings]) {
    if (!b.node || b.secondary || b.blocked) continue;
    const want = b.slugOverride ?? slug;
    if (b.node.slug === want) continue;
    const h = holderOf(want, b.node.id);
    if (!h && !assignedSlugs.has(want)) {
      assignedSlugs.add(want);
      continue;
    }
    if (!h || (h.type === 'alias' && h.node.id === b.node.id)) continue;
    const nb = resolveSlugCollision(incoming[b.idx], b.idx, h, true);
    if (nb.blocked) b.blocked = true;
    else if (nb.how === 'reclaim') assignedSlugs.add(want); // the holder's slug was freed; this node keeps its rename
    else {
      if (claimed.get(b.node.id) === slug) claimed.delete(b.node.id);
      bindings.set(slug, nb);
    }
  }

  // ── merges declared in the dataset (survivor lists the loser slugs) ─────
  incoming.forEach((n) => {
    const sb = bindings.get(n.id);
    if (!sb || sb.blocked) return;
    for (const loserSlug of n.merges ?? []) {
      const h = holderOf(loserSlug);
      if (!h) {
        warn('merge_target_missing', loserSlug, `merges: "${loserSlug}" does not match any node; ignored`);
        continue;
      }
      const loser = h.node;
      const survivorId = sb.node?.id ?? sb.newId!;
      if (loser.status === 'merged' || loser.id === survivorId || (sb.node && survivorOf(loser).id === sb.node.id)) continue; // already merged or self
      if (merges.some((m) => m.loser_id === loser.id)) continue;
      merges.push({ survivor_id: survivorId, loser_id: loser.id, key: loserSlug });
    }
  });
  const performed: MergePair[] = [];
  for (const m of merges) {
    // The loser's admin-edited fields move to the survivor unless the survivor has its own different admin edit; show it.
    const loserRow = nodeById.get(m.loser_id);
    const fm = loserRow ? planAdminFieldMerge(nodeById.get(m.survivor_id), loserRow) : { transfer: [], dropped: [] };
    const adminFields = [
      ...fm.transfer.map((t) => ({ field: t.field, loser_value: t.value, outcome: 'transferred' as const })),
      ...fm.dropped.map((d) => ({ field: d.field, loser_value: d.loser_value, survivor_value: d.survivor_value, outcome: 'dropped' as const })),
    ];
    if (ack.merges.includes(m.key)) {
      performed.push(m);
      if (adminFields.length) warn('merge_admin_fields', m.key, `Merging "${loserRow?.name}" moves ${fm.transfer.length} admin-edited field(s) to the survivor${fm.dropped.length ? ` and drops ${fm.dropped.length} that conflict with the survivor's own admin edits` : ''}`);
    } else if (shadow) defaulted.push({ code: 'merge_requires_ack', slug: m.key, applied: 'not_performed' });
    else {
      blocking.push({
        code: 'merge_requires_ack', slug: m.key, survivor_uid: m.survivor_id, loser_uid: m.loser_id, loser_name: loserRow?.name, readers: readersOf(m.loser_id),
        ...(adminFields.length ? { loser_admin_fields: adminFields } : {}),
      });
    }
  }
  const loserIds = new Set(performed.map((m) => m.loser_id));
  const mergeMap = new Map(performed.map((m) => [m.loser_id, m.survivor_id]));
  // An incoming node still bound to a loser follows the survivor.
  for (const b of bindings.values()) {
    if (b.node && loserIds.has(b.node.id)) {
      const sv = nodeById.get(mergeMap.get(b.node.id)!);
      if (sv) {
        b.node = sv;
        b.secondary = true;
        b.reactivate = false;
      }
    }
  }

  // ── node writes ───────────────────────────────────────────────────────
  const creates: NodeRow[] = [];
  const updates: ApplyPlan['updates'] = [];
  const aliasAdds: AliasRow[] = [];
  const identAdds: IdentAdd[] = [];
  const summary = emptySummary();
  const seedRank = new Map(dataset.seeds.map((s, i) => [s, i]));
  const seedSet = new Set(dataset.seeds);

  const desiredFields = (n: DatasetNode, idx: number, slug: string, existingMeta: Record<string, unknown>, rank: number | undefined) => {
    const metadata: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(existingMeta ?? {})) if (!(META_OWNED as readonly string[]).includes(k)) metadata[k] = v;
    if (n.tone !== undefined) metadata.tone = n.tone;
    if (n.cautions !== undefined) metadata.cautions = n.cautions;
    if (n.first_seen !== undefined) metadata.first_seen = n.first_seen;
    if (rank !== undefined) metadata.seed_rank = rank;
    return {
      slug, kind: n.type, name: n.name, author_name: n.author ?? null, publisher: n.publisher ?? null, genre: n.genre ?? null,
      indie_status: n.indie_status, hop: n.hop, url: n.url ?? null, public_note: n.public_note ?? null, metadata,
      match_key: wantKey(n), is_seed: seedSet.has(n.id), sort_order: idx,
    };
  };

  // ── admin-edited fields are never silently overwritten ──────────────────
  const fieldCur = (node: NodeRow, f: EditableNodeField): unknown =>
    f === 'tone' || f === 'cautions' ? node.metadata?.[f] ?? null : (node as any)[f] ?? null;
  const fieldInc = (d: Record<string, any>, f: EditableNodeField): unknown =>
    f === 'tone' || f === 'cautions' ? d.metadata?.[f] ?? null : d[f] ?? null;
  const restoreField = (d: Record<string, any>, node: NodeRow, f: EditableNodeField) => {
    if (f === 'tone' || f === 'cautions') {
      if (node.metadata?.[f] === undefined) delete d.metadata[f];
      else d.metadata[f] = node.metadata[f];
    } else d[f] = (node as any)[f];
  };
  /**
   * For a bound node: a field whose last writer was an admin and which the dataset would change is a CONFLICT. The
   * operator's per-field decision (`field_conflicts`) is honoured; without one, strict mode blocks (and keeps the admin
   * value), shadow mode keeps the admin value and records the default. Mutates `d` (the desired fields) so a kept
   * admin value is not patched; returns the provenance entries for fields the dataset DID write.
   */
  const fieldConflicts: FieldConflictView[] = [];
  const resolveAdminFields = (slug: string, node: NodeRow, d: Record<string, any>): Record<string, FieldProvenance> => {
    const written: Record<string, FieldProvenance> = {};
    const prov = node.field_provenance ?? {};
    let open = 0;
    for (const f of EDITABLE_NODE_FIELDS) {
      const cur = fieldCur(node, f);
      const inc = fieldInc(d, f);
      if (canonicalJson(cur) === canonicalJson(inc)) continue;
      const p = prov[f];
      if (p?.source !== 'admin') {
        written[f] = { source: 'dataset', wave };
        continue;
      }
      const adminHash = fieldValueHash(cur);
      const incomingHash = fieldValueHash(inc);
      const saved = decisions[slug]?.field_conflicts?.[f];
      // A decision applies only to the exact values the operator reviewed; a later admin edit or a different incoming
      // value reopens the conflict. A re-run of a published dataset never trusts old decisions: it keeps the admin value.
      const bound = !input.keepAdminFields && saved && saved.admin_hash === adminHash && saved.incoming_hash === incomingHash ? saved.choice : null;
      const view: FieldConflictView = {
        slug, uid: node.id, name: node.name, field: f, admin_value: cur, incoming_value: inc, admin_hash: adminHash, incoming_hash: incomingHash,
        choice: bound, decision_stale: !!saved && !bound && !input.keepAdminFields, edited_at: p.at ?? null, edited_by: p.by ?? null, revision: p.revision ?? null,
      };
      fieldConflicts.push(view);
      if (bound === 'accept_incoming') {
        written[f] = { source: 'dataset', wave };
      } else {
        restoreField(d, node, f);
        if (!bound) open++;
      }
    }
    if (open) {
      // A re-run keeps later admin edits as a matter of course: that is a warning, not an unresolved default (verify stays ok).
      if (input.keepAdminFields) warn('admin_field_kept', slug, `${open} admin-edited field(s) kept: the dataset's different values were not applied`);
      else if (shadow) defaulted.push({ code: 'field_conflict', slug, applied: 'keep_admin', count: open });
      else {
        blocking.push({
          code: 'field_conflict', slug, uid: node.id, name: node.name, options: ['keep_admin', 'accept_incoming'],
          fields: fieldConflicts.filter((c) => c.slug === slug && c.uid === node.id && !c.choice).map((c) => ({
            field: c.field, admin_value: c.admin_value, incoming_value: c.incoming_value, admin_hash: c.admin_hash, incoming_hash: c.incoming_hash,
            edited_at: c.edited_at, edited_by: c.edited_by, revision: c.revision, decision_stale: c.decision_stale,
          })),
        });
      }
    }
    return written;
  };

  // strong-identifier ownership while adding: key -> owning node id (active nodes only)
  const owner = new Map<string, string>();
  for (const [k, ids] of strongOwners) for (const id of ids) if (nodeById.get(id)?.status === 'active') owner.set(k, id);

  for (const [slug, b] of bindings) {
    if (b.blocked) continue;
    const n = incoming[b.idx];
    if (b.secondary) {
      // Another incoming slug for a node already bound: its slug becomes an alias, no field writes.
      const target = b.node;
      if (target && !nodeBySlug.get(slug) && !aliasBySlug.has(slug) && !aliasAdds.some((a) => a.slug === slug)) {
        aliasAdds.push({ slug, node_id: target.id, retired_in_wave: wave });
      }
      continue;
    }
    const want = b.slugOverride ?? slug;
    const rank = seedRank.get(slug);
    let nodeId: string;
    if (b.node) {
      const node = b.node;
      nodeId = node.id;
      const d: Record<string, any> = desiredFields(n, b.idx, want, node.metadata ?? {}, rank);
      const provPatch = resolveAdminFields(slug, node, d);
      const patch: Partial<NodeRow> = {};
      for (const [k, v] of Object.entries(d)) {
        const cur = (node as any)[k];
        if (k === 'metadata' ? canonicalJson(cur ?? {}) !== canonicalJson(v) : cur !== v) (patch as any)[k] = v;
      }
      if (Object.keys(provPatch).length && Object.keys(patch).length) patch.field_provenance = { ...(node.field_provenance ?? {}), ...provPatch };
      if (node.status !== 'active') {
        Object.assign(patch, { status: 'active', archived_in_wave: null, archived_at: null });
        summary.reactivated++;
      }
      if (patch.slug !== undefined) {
        summary.renamed++;
        if (!aliasBySlug.has(node.slug) || aliasBySlug.get(node.slug)!.node_id !== node.id) {
          aliasAdds.push({ slug: node.slug, node_id: node.id, retired_in_wave: wave });
        }
        const own = aliasBySlug.get(want);
        if (own && own.node_id === node.id) aliasDeletes.push(want);
      }
      if (Object.keys(patch).length) {
        patch.last_wave = wave;
        updates.push({ id: node.id, patch });
        summary.updated++;
      }
    } else {
      nodeId = b.newId!;
      const d = desiredFields(n, b.idx, want, {}, rank);
      creates.push({
        id: nodeId, ...d, status: 'active', merged_into_id: null, first_wave: wave, last_wave: wave,
        archived_in_wave: null, archived_at: null, merged_at: null,
      } as NodeRow);
      summary.created++;
    }
    // identifiers (add-only), with the strong-identifier collision check
    const have = identsOf.get(nodeId) ?? new Set<string>();
    const skipped = new Set<string>(skipFor(slug));
    for (const s of decisions[slug]?.skip_identifiers ?? []) {
      const i = s.indexOf(':');
      if (i > 0) skipped.add(`${s.slice(0, i)}|${s.slice(i + 1)}`);
    }
    for (const id of incIdents.get(slug) ?? []) {
      const key = `${id.kind}|${id.value_norm}`;
      if (have.has(key)) continue;
      if (STRONG_IDENTIFIER_KINDS.includes(id.kind)) {
        const o = owner.get(key);
        if (o && o !== nodeId && !loserIds.has(o)) {
          if (skipped.has(key) || b.forcedNew) continue;
          if (shadow) {
            defaulted.push({ code: 'identifier_conflict', slug, applied: 'identifier_skipped' });
            continue;
          }
          blocking.push({
            code: 'identifier_conflict', slug, identifier: { kind: id.kind, value: id.value_norm }, owner_uid: o,
            options: ['skip_identifier', 'merge'], readers: readersOf(o),
          });
          continue;
        }
        owner.set(key, nodeId);
      }
      if (identAdds.some((a) => a.node_id === nodeId && a.kind === id.kind && a.value_norm === id.value_norm)) continue;
      identAdds.push({ node_id: nodeId, kind: id.kind, value_norm: id.value_norm, value_raw: id.value_raw });
      summary.identifiers_added++;
    }
  }

  // ── archive nodes absent from the dataset ───────────────────────────────
  const boundIds = new Set<string>();
  for (const b of bindings.values()) if (b.node) boundIds.add(b.node.id);
  const archives = state.nodes.filter((n) => n.status === 'active' && !boundIds.has(n.id) && !loserIds.has(n.id)).map((n) => n.id);
  const activeCount = state.nodes.filter((n) => n.status === 'active').length;
  const th = archiveThreshold(activeCount, input.baseStatus);
  const threshold = th.threshold;
  const wouldArchive = archives.length;
  // Archiving is never silent: ANY archived node needs the operator's explicit acknowledgement.
  // `large` marks more than the applicable threshold (max(20, 10%) normally; max(5, 5%) when the draft's base is stale
  // or unknown) of the active graph: the UI warns harder AND the acknowledgement must carry the exact count, so a
  // confirmation cannot be reused for a bigger archive. This can only make the guard stricter than a plain boolean ack.
  // Strict mode blocks until acknowledged. Shadow mode (the automatic apply after a dataset-mode publish) must not
  // fail the publish, so without the acknowledgement it leaves those nodes active and records the skip.
  let archiveSkipped = false;
  const large = wouldArchive > threshold;
  if (wouldArchive > 0) {
    const acknowledged = ack.mass_archive && (!large || ack.archive_count === wouldArchive);
    if (!acknowledged) {
      if (shadow) {
        archiveSkipped = true;
        defaulted.push({ code: 'archive_not_acknowledged', slug: '*', applied: 'not_performed', count: wouldArchive });
      } else {
        const sample = archives.slice(0, 20).map((id) => nodeById.get(id)?.slug ?? id);
        blocking.push({
          code: 'mass_archive', archive_count: wouldArchive, threshold, threshold_applied: th.applied, standard_threshold: th.standard, stale_threshold: th.stale,
          base_status: input.baseStatus ?? null, large, sample, options: ['ack.mass_archive'],
          ...(ack.mass_archive && large ? { reason: 'count_mismatch' } : {}),
        });
      }
    } else if (shadow && large) {
      defaulted.push({ code: 'mass_archive', slug: '*', applied: 'applied' });
    }
  }
  const unarchived = archiveSkipped ? new Set(archives) : new Set<string>();
  if (archiveSkipped) archives.length = 0;
  summary.archived = archives.length;
  // seeds are reset on every node that is not incoming (archived or not)
  for (const n of state.nodes) {
    if (n.is_seed && !boundIds.has(n.id) && n.status !== 'merged' && !archives.includes(n.id) && !unarchived.has(n.id)) updates.push({ id: n.id, patch: { is_seed: false } });
  }
  summary.merged = performed.length;

  // ── edges and shortlist ────────────────────────────────────────────────
  const bound = new Map<string, string>();
  for (const [slug, b] of bindings) bound.set(slug, b.node?.id ?? b.newId!);
  const edges = planEdges(dataset.edges, bound, state.edges, mergeMap, wave);
  summary.edges_added = edges.creates.length;
  summary.edges_updated = edges.updates.length;
  summary.edges_retired = edges.retires.length;
  const shortlist = planShortlist(dataset.shortlist, bound, state.groups, state.items);
  summary.shortlist_changed = shortlist.changed ? 1 : 0;

  // ── read-only tombstone diff for the review UI ────────────────────────
  const cap = <T>(l: T[]) => l.slice(0, TOMBSTONE_LIST_CAP);
  const reactivatedNodes: TombstoneNodeRef[] = [];
  for (const b of bindings.values()) if (b.node && !b.blocked && !b.secondary && b.node.status !== 'active') reactivatedNodes.push(ref(b.node));
  const archivedNodes = archives.map((id) => nodeById.get(id)).filter((x): x is NodeRow => !!x).map(ref);
  const edgeById = new Map(state.edges.map((e) => [e.id, e]));
  const edgeRef = (e: EdgeRow): TombstoneEdgeRef => ({
    id: e.id, public_id: e.public_id, from: nodeById.get(e.source_node_id)?.slug ?? e.source_node_id, to: nodeById.get(e.target_node_id)?.slug ?? e.target_node_id, relation: e.relation,
  });
  const edgesReactivated = edges.updates.filter((u) => u.patch.status === 'active').map((u) => edgeById.get(u.id)).filter((x): x is EdgeRow => !!x).map(edgeRef);
  const edgesRetired = edges.retires.map((id) => edgeById.get(id)).filter((x): x is EdgeRow => !!x).map(edgeRef);
  const resolved = [...mergedResolved.values()];
  const tombstones: TombstoneDiff = {
    nodes_reactivated: cap(reactivatedNodes), nodes_archived: cap(archivedNodes), merged_resolved: cap(resolved),
    edges_reactivated: cap(edgesReactivated), edges_retired: cap(edgesRetired),
    totals: { nodes_reactivated: reactivatedNodes.length, nodes_archived: archivedNodes.length, merged_resolved: resolved.length, edges_reactivated: edgesReactivated.length, edges_retired: edgesRetired.length },
  };
  const archive_guard: ArchiveGuard = {
    threshold, applied: th.applied, standard_threshold: th.standard, stale_threshold: th.stale, base_status: input.baseStatus ?? null,
    active_nodes: activeCount, would_archive: wouldArchive, large,
  };

  return {
    mode, wave, blocking: blocking.length > 0, blocking_items: blocking, warnings, defaulted, error, summary,
    creates: creates.filter((c) => !c.id.startsWith('blocked:')), updates, slugRewrites, aliasAdds, aliasDeletes, identAdds,
    merges: performed, archives, bindings: bound, edges, shortlist, tombstones, archive_guard, field_conflicts: fieldConflicts,
  };
}

/** Edges keyed by evidence_key. `mergeMap` (loser -> survivor) virtually repoints existing edges (planning a merge). */
export function planEdges(
  incoming: DatasetEdge[],
  bound: Map<string, string>,
  existing: EdgeRow[],
  mergeMap: Map<string, string>,
  wave: number,
): EdgePlan {
  type Eff = { row: EdgeRow; key: string; self: boolean };
  const eff: Eff[] = existing.map((row) => {
    const s = mergeMap.get(row.source_node_id) ?? row.source_node_id;
    const t = mergeMap.get(row.target_node_id) ?? row.target_node_id;
    const remapped = s !== row.source_node_id || t !== row.target_node_id;
    return { row, key: remapped ? evidenceKey(s, t, row.relation, row.source_url_key) : row.evidence_key, self: s === t };
  });
  const byKey = new Map<string, Eff>();
  const retires: string[] = [];
  // collapse duplicates created by a virtual merge: prefer an active row
  for (const e of eff) {
    if (e.self) {
      if (e.row.status === 'active') retires.push(e.row.id);
      continue;
    }
    const cur = byKey.get(e.key);
    if (!cur) byKey.set(e.key, e);
    else if (cur.row.status !== 'active' && e.row.status === 'active') {
      byKey.set(e.key, e);
    } else if (e.row.status === 'active') retires.push(e.row.id);
  }

  const creates: EdgeRow[] = [];
  const updates: EdgePlan['updates'] = [];
  const deduped: EdgePlan['deduped'] = [];
  const seen = new Map<string, string>();
  let reactivated = 0;
  const keep = new Set<string>();

  incoming.forEach((e, idx) => {
    const src = bound.get(e.from);
    const tgt = bound.get(e.to);
    if (!src || !tgt) return;
    if (src === tgt) {
      deduped.push({ id: e.id, reason: 'self_loop' });
      return;
    }
    const urlKey = sourceUrlKey(e.source_url);
    const key = evidenceKey(src, tgt, e.relation, urlKey);
    const dup = seen.get(key);
    if (dup) {
      deduped.push({ id: e.id, reason: 'duplicate_evidence', duplicate_of: dup });
      return;
    }
    seen.set(key, e.id);
    const want = {
      public_id: e.id, relation: e.relation, edge_type: e.edge_type, platform: e.platform ?? null, source_url: e.source_url,
      source_url_key: urlKey, archive_url: e.archive_url ?? null, source_status: e.source_status ?? null, date_found: e.date_found,
      public_note: e.public_note ?? null, sort_order: idx,
    };
    const cur = byKey.get(key);
    if (!cur) {
      creates.push({
        id: crypto.randomUUID(), evidence_key: key, source_node_id: src, target_node_id: tgt, ...want, metadata: {}, status: 'active',
        first_wave: wave, last_wave: wave, retired_in_wave: null,
      });
      return;
    }
    keep.add(cur.row.id);
    const patch: Partial<EdgeRow> = {};
    for (const [k, v] of Object.entries(want)) if ((cur.row as any)[k] !== v) (patch as any)[k] = v;
    if (cur.row.status !== 'active') {
      Object.assign(patch, { status: 'active', retired_in_wave: null });
      reactivated++;
    }
    if (Object.keys(patch).length) {
      patch.last_wave = wave;
      updates.push({ id: cur.row.id, patch });
    }
  });

  for (const e of byKey.values()) if (e.row.status === 'active' && !keep.has(e.row.id)) retires.push(e.row.id);
  return { creates, updates, retires: [...new Set(retires)], reactivated, deduped };
}

/** Shortlist is a per-publish snapshot; it is rewritten only when it actually differs. */
export function planShortlist(
  incoming: Dataset['shortlist'],
  bound: Map<string, string>,
  groups: GroupRow[],
  items: ItemRow[],
): ShortlistPlan {
  const outGroups: ShortlistPlan['groups'] = [];
  const outItems: ShortlistPlan['items'] = [];
  incoming.forEach((g, gi) => {
    const id = crypto.randomUUID();
    outGroups.push({ id, reader_type: g.reader_type, blurb: g.blurb ?? null, sort_order: gi });
    g.items.forEach((it, ii) => {
      const node = bound.get(it.node_id);
      if (!node) return;
      outItems.push({ id: crypto.randomUUID(), group_id: id, node_id: node, why: it.why, quote: it.quote ?? null, source_url: it.source_url ?? null, sort_order: ii });
    });
  });
  const shape = (gs: { id: string; reader_type: string; blurb: string | null; sort_order: number }[], its: { group_id: string; node_id: string; why: string; quote: string | null; source_url: string | null; sort_order: number }[]) =>
    canonicalJson(
      [...gs].sort((a, b) => a.sort_order - b.sort_order).map((g) => ({
        r: g.reader_type, b: g.blurb,
        i: its.filter((i) => i.group_id === g.id).sort((a, b) => a.sort_order - b.sort_order).map((i) => [i.node_id, i.why, i.quote, i.source_url]),
      })),
    );
  return { changed: shape(groups, items) !== shape(outGroups, outItems), groups: outGroups, items: outItems };
}
