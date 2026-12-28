import { evidenceKey } from './plan-apply';
import { Tx, lockGraph } from './db-state';
import { planAdminFieldMerge } from './merge-fields';
import { RecommendationNodeHook } from './types';
import { withSuffix } from './plan-apply';

export class MergeInvalidError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** The loser has admin-edited fields that conflict with the survivor's own admin edits; the caller must acknowledge the loss. */
export class MergeAdminFieldsError extends MergeInvalidError {
  constructor(public readonly dropped: { field: string; loser_value: unknown; survivor_value: unknown }[]) {
    super(`The node being merged has admin-edited fields that conflict with the survivor's own edits (${dropped.map((d) => d.field).join(', ')}); the survivor's values win.`);
  }
}

export interface MergeResult {
  survivor_id: string;
  loser_id: string;
  loser_slug: string;
  repointed_edge_ids: string[];
  retired_edge_ids: string[];
  flattened_child_ids: string[];
  /** The loser's admin-edited fields that moved onto the survivor. */
  admin_fields_transferred: string[];
  /** The loser's admin-edited fields lost because the survivor has its own different admin edit (values recorded). */
  admin_fields_dropped: { field: string; loser_value: unknown; survivor_value: unknown }[];
}

/**
 * Merges `loserId` into `survivorId` (PRD 17, 8.5). One transaction that first takes the publish advisory lock,
 * so a merge and a publish can never interleave. Irreversible in v1 (the audit record holds enough for a
 * future unmerge). The loser row keeps its name, author and identifiers' history; its slug is released to
 * the survivor's aliases and the row itself gets a `~merged-<id8>` slug.
 */
export async function mergeNodes(
  tx: Tx,
  survivorId: string,
  loserId: string,
  hooks: RecommendationNodeHook[],
  wave?: number,
  opts: { acknowledgeDroppedAdminFields?: boolean } = {},
): Promise<MergeResult> {
  await lockGraph(tx);
  if (survivorId === loserId) throw new MergeInvalidError('A node cannot be merged into itself.');
  const survivor = await tx.recommendationNode.findUnique({ where: { id: survivorId } });
  const loser = await tx.recommendationNode.findUnique({ where: { id: loserId } });
  if (!survivor || !loser) throw new MergeInvalidError('Survivor or loser does not exist.');
  if (survivor.status !== 'active') throw new MergeInvalidError('The survivor must be an active node.');
  if (loser.status === 'merged') throw new MergeInvalidError('The loser is already merged.');

  // Admin-edited fields on the loser move to the survivor (never lost silently). A conflicting survivor admin edit wins and
  // the dropped value is reported; a caller that did not acknowledge that is refused before anything is written.
  const fieldMerge = planAdminFieldMerge(survivor as any, loser as any);
  if (fieldMerge.dropped.length && !opts.acknowledgeDroppedAdminFields) {
    throw new MergeAdminFieldsError(fieldMerge.dropped);
  }
  if (fieldMerge.transfer.length) {
    const meta: Record<string, unknown> = { ...((survivor.metadata ?? {}) as Record<string, unknown>) };
    const prov: Record<string, unknown> = { ...((survivor.field_provenance ?? {}) as Record<string, unknown>) };
    const data: Record<string, unknown> = {};
    for (const t of fieldMerge.transfer) {
      if (t.field === 'tone' || t.field === 'cautions') {
        if (t.value === null || t.value === undefined) delete meta[t.field];
        else meta[t.field] = t.value;
      } else data[t.field] = t.value;
      prov[t.field] = t.provenance;
    }
    if (fieldMerge.transfer.some((t) => t.field === 'tone' || t.field === 'cautions')) data.metadata = meta;
    await tx.recommendationNode.update({ where: { id: survivorId }, data: { ...data, field_provenance: prov as any, edit_version: { increment: 1 } } as any });
  }

  const children = await tx.recommendationNode.findMany({ where: { merged_into_id: loserId }, select: { id: true } });
  const childIds = children.map((c) => c.id);

  // Aliases of the loser (and of already-merged children) now belong to the survivor; children are flattened.
  await tx.recommendationNodeSlugAlias.updateMany({ where: { node_id: { in: [loserId, ...childIds] } }, data: { node_id: survivorId } });
  if (childIds.length) await tx.recommendationNode.updateMany({ where: { merged_into_id: loserId }, data: { merged_into_id: survivorId } });

  // Identifiers move, deduped by (kind, value_norm).
  const survivorIdents = await tx.recommendationIdentifier.findMany({ where: { node_id: survivorId }, select: { kind: true, value_norm: true } });
  const have = new Set(survivorIdents.map((i) => `${i.kind}|${i.value_norm}`));
  for (const ident of await tx.recommendationIdentifier.findMany({ where: { node_id: loserId } })) {
    if (have.has(`${ident.kind}|${ident.value_norm}`)) await tx.recommendationIdentifier.delete({ where: { id: ident.id } });
    else {
      await tx.recommendationIdentifier.update({ where: { id: ident.id }, data: { node_id: survivorId } });
      have.add(`${ident.kind}|${ident.value_norm}`);
    }
  }

  // Edges repoint; evidence_key is recomputed. Collisions retire the duplicate; self-loops are retired.
  const repointed: string[] = [];
  const retired: string[] = [];
  const loserEdges = await tx.recommendationEdge.findMany({ where: { OR: [{ source_node_id: loserId }, { target_node_id: loserId }] } });
  const plannedKeys = loserEdges.map((e) =>
    evidenceKey(e.source_node_id === loserId ? survivorId : e.source_node_id, e.target_node_id === loserId ? survivorId : e.target_node_id, e.relation, e.source_url_key),
  );
  const existing = await tx.recommendationEdge.findMany({ where: { evidence_key: { in: plannedKeys } } });
  const byKey = new Map(existing.map((e) => [e.evidence_key, e]));
  for (let i = 0; i < loserEdges.length; i++) {
    const e = loserEdges[i];
    const s = e.source_node_id === loserId ? survivorId : e.source_node_id;
    const t = e.target_node_id === loserId ? survivorId : e.target_node_id;
    const retire = async () => {
      if (e.status === 'active') {
        await tx.recommendationEdge.update({ where: { id: e.id }, data: { status: 'retired', retired_in_wave: wave ?? null } });
        retired.push(e.id);
      }
    };
    if (s === t) {
      await retire();
      continue;
    }
    const key = plannedKeys[i];
    const other = byKey.get(key);
    if (other && other.id !== e.id) {
      if (e.status === 'active' && other.status !== 'active') {
        await tx.recommendationEdge.update({ where: { id: other.id }, data: { status: 'active', retired_in_wave: null, public_id: e.public_id } });
      }
      await retire();
      continue;
    }
    await tx.recommendationEdge.update({ where: { id: e.id }, data: { source_node_id: s, target_node_id: t, evidence_key: key } });
    byKey.set(key, { ...e, evidence_key: key });
    repointed.push(e.id);
  }

  await tx.recommendationShortlistItem.updateMany({ where: { node_id: loserId }, data: { node_id: survivorId } });
  await tx.recommendationSuggestion.updateMany({ where: { matched_anchor_ref: loserId }, data: { matched_anchor_ref: survivorId } });
  for (const h of hooks) {
    await h.repointOnMerge(tx, loserId, survivorId);
    for (const c of childIds) await h.repointOnMerge(tx, c, survivorId);
  }

  const oldSlug = loser.slug;
  await tx.recommendationNode.update({
    where: { id: loserId },
    data: { status: 'merged', merged_into_id: survivorId, merged_at: new Date(), slug: withSuffix(oldSlug, `~merged-${loserId.slice(0, 8)}`), is_seed: false },
  });
  await tx.recommendationNodeSlugAlias.upsert({
    where: { slug: oldSlug },
    create: { slug: oldSlug, node_id: survivorId, retired_in_wave: wave ?? null },
    update: { node_id: survivorId },
  });
  return { survivor_id: survivorId, loser_id: loserId, loser_slug: oldSlug, repointed_edge_ids: repointed, retired_edge_ids: retired, flattened_child_ids: childIds,
    admin_fields_transferred: fieldMerge.transfer.map((t) => t.field),
    admin_fields_dropped: fieldMerge.dropped,
  };
}
