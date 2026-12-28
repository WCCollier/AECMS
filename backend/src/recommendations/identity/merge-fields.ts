import { EDITABLE_NODE_FIELDS, EditableNodeField } from './import-plan';
import { canonicalJson } from './public-payload';
import { FieldProvenance } from './types';

/** The parts of a node row the field merge reads. */
export type FieldMergeNode = object;

export const editableValue = (node: FieldMergeNode, f: EditableNodeField): unknown =>
  f === 'tone' || f === 'cautions' ? (((node as any).metadata as Record<string, unknown> | null | undefined)?.[f] ?? null) : ((node as Record<string, unknown>)[f] ?? null);

export interface AdminFieldMergePlan {
  /** the loser's admin-edited values that move onto the survivor (the survivor's field was not admin-edited) */
  transfer: { field: EditableNodeField; value: unknown; provenance: FieldProvenance }[];
  /** the loser's admin-edited values that are LOST because the survivor has its own, different, admin edit */
  dropped: { field: EditableNodeField; loser_value: unknown; survivor_value: unknown }[];
}

/**
 * What a merge does with the loser's admin-edited fields. An admin edit is deliberate content, so it is never lost
 * silently: it moves onto the survivor unless the survivor has its own admin edit of that field with a different value
 * (then the survivor keeps its own and the loser's value is reported as `dropped`, for the operator to acknowledge).
 * A missing survivor row (a node the same plan creates) accepts every transfer.
 */
export function planAdminFieldMerge(survivor: FieldMergeNode | null | undefined, loser: FieldMergeNode): AdminFieldMergePlan {
  const out: AdminFieldMergePlan = { transfer: [], dropped: [] };
  const lprov = ((loser as any).field_provenance ?? {}) as Record<string, FieldProvenance>;
  const sprov = ((survivor as any)?.field_provenance ?? {}) as Record<string, FieldProvenance>;
  for (const f of EDITABLE_NODE_FIELDS) {
    const lp = lprov[f];
    if (lp?.source !== 'admin') continue;
    const lv = editableValue(loser, f);
    const sv = survivor ? editableValue(survivor, f) : null;
    if (survivor && canonicalJson(lv) === canonicalJson(sv)) continue;
    if (sprov[f]?.source === 'admin') out.dropped.push({ field: f, loser_value: lv, survivor_value: sv });
    else out.transfer.push({ field: f, value: lv, provenance: lp });
  }
  return out;
}
