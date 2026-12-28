import { z } from 'zod';

/** Operator decisions stored on the dataset row (PRD 17, 8.5). Strict: unknown keys are rejected. */
const slugKey = z.string().min(1).max(120);

/** Node fields an admin may edit (and a dataset must not silently overwrite). Never identity, slug, status or merge state. */
export const EDITABLE_NODE_FIELDS = ['url', 'public_note', 'tone', 'cautions', 'hop', 'publisher', 'genre', 'indie_status'] as const;
export type EditableNodeField = (typeof EDITABLE_NODE_FIELDS)[number];
const editableField = z.enum(EDITABLE_NODE_FIELDS);

export const FieldConflictDecisionSchema = z
  .object({
    choice: z.enum(['keep_admin', 'accept_incoming']),
    admin_hash: z.string().regex(/^[0-9a-f]{64}$/),
    incoming_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type FieldConflictDecision = z.infer<typeof FieldConflictDecisionSchema>;

export const ImportPlanNodeSchema = z
  .object({
    action: z.enum(['bind', 'new', 'merge', 'reclaim']).optional(),
    uid: z.string().uuid().optional(),
    merge_into: z.string().uuid().optional(),
    slug_collision: z.enum(['reactivate', 'new_work_reclaim_slug', 'new_work_rename']).optional(),
    rename_to: z.string().max(120).regex(/^[a-z0-9-]+$/).optional(),
    /** Strong identifiers (`kind:value`) the operator chose to drop instead of resolving an identifier_conflict. */
    skip_identifiers: z.array(z.string().max(260)).max(20).optional(),
    /**
     * Per admin-edited field: keep the admin's value, or take the dataset's. Unanswered = a blocking `field_conflict`.
     * A decision is bound to the exact values the operator reviewed (`admin_hash` / `incoming_hash` echo the hashes the
     * conflict item showed): if the admin value or the incoming value differs when the plan is built or applied, the
     * decision no longer applies and the conflict reopens.
     */
    field_conflicts: z.partialRecord(editableField, FieldConflictDecisionSchema).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.action === 'bind' && !d.uid) ctx.addIssue({ code: 'custom', path: ['uid'], message: 'action "bind" needs a uid' });
    if (d.action === 'merge' && !d.merge_into) ctx.addIssue({ code: 'custom', path: ['merge_into'], message: 'action "merge" needs merge_into' });
    if (d.slug_collision === 'new_work_rename' && !d.rename_to) ctx.addIssue({ code: 'custom', path: ['rename_to'], message: 'new_work_rename needs rename_to' });
  });

export const ImportPlanSchema = z
  .object({
    version: z.literal(1).default(1),
    nodes: z.record(slugKey, ImportPlanNodeSchema).default({}),
    ack: z
      .object({
        merges: z.array(slugKey).max(500).default([]),
        /** Explicit confirmation that the nodes absent from the snapshot are archived (required whenever any would be). */
        mass_archive: z.boolean().default(false),
        /**
         * The number of archived nodes the operator confirmed. Required to match when the archive is "large" (above the
         * applicable threshold, which is lower for a stale or unknown base), so a confirmation cannot be reused for a bigger archive.
         */
        archive_count: z.number().int().min(0).max(100000).optional(),
        reclaim_merged_alias: z.array(slugKey).max(500).default([]),
        /** Acknowledges that admin merges / identifier edits happened since the snapshot's base revision. */
        stale_base: z.boolean().default(false),
      })
      .strict()
      .default({ merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false }),
  })
  .strict();

export type ImportPlanInput = z.infer<typeof ImportPlanSchema>;
export type ImportPlanNode = z.infer<typeof ImportPlanNodeSchema>;

/** The stored shape: the validated body plus the server-set audit fields. */
export interface StoredImportPlan extends ImportPlanInput {
  saved_at: string | null;
  saved_by: string | null;
}

export const emptyImportPlan = (): StoredImportPlan => ({
  version: 1,
  nodes: {},
  ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false },
  saved_at: null,
  saved_by: null,
});

/** Reads a stored (possibly null or older) plan defensively. */
export function readStoredPlan(raw: unknown): StoredImportPlan {
  const base = emptyImportPlan();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as any;
  const parsed = ImportPlanSchema.safeParse({ version: 1, nodes: r.nodes ?? {}, ack: r.ack ?? {} });
  return {
    ...(parsed.success ? parsed.data : base),
    saved_at: typeof r.saved_at === 'string' ? r.saved_at : null,
    saved_by: typeof r.saved_by === 'string' ? r.saved_by : null,
  };
}
