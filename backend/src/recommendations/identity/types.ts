/** Plain row shapes of the relational graph tables (PRD 17, 8.2). Dates stay Date; JSON stays unknown. */

export type NodeKind = 'reviewer' | 'author' | 'book';
export type NodeStatus = 'active' | 'archived' | 'merged';

export interface NodeRow {
  id: string;
  slug: string;
  kind: string;
  name: string;
  author_name: string | null;
  publisher: string | null;
  genre: string | null;
  indie_status: string;
  hop: number;
  url: string | null;
  public_note: string | null;
  metadata: Record<string, unknown>;
  match_key: string;
  is_seed: boolean;
  sort_order: number;
  status: string;
  merged_into_id: string | null;
  first_wave: number;
  last_wave: number;
  archived_in_wave: number | null;
  archived_at: Date | null;
  merged_at: Date | null;
  /** Who last wrote each editable field. Absent or empty = every field is dataset-owned. */
  field_provenance?: Record<string, FieldProvenance>;
  /** Bumped by every field write (admin edit or dataset apply); the node editor's concurrency token. */
  edit_version?: number;
}

/** `admin` entries are protected from silent overwrite by a later dataset (see plan-apply.ts). */
export interface FieldProvenance {
  source: 'admin' | 'dataset';
  /** admin: the user id */
  by?: string | null;
  /** ISO time of the write */
  at?: string | null;
  /** admin: the graph revision the edit produced */
  revision?: number | null;
  /** dataset: the wave that wrote it */
  wave?: number | null;
}

export interface AliasRow {
  slug: string;
  node_id: string;
  retired_in_wave: number | null;
}

export interface IdentRow {
  id: string;
  node_id: string;
  kind: string;
  value_norm: string;
  value_raw: string | null;
  source: string;
}

export interface EdgeRow {
  id: string;
  evidence_key: string;
  public_id: string;
  source_node_id: string;
  target_node_id: string;
  relation: string;
  edge_type: string;
  platform: string | null;
  source_url: string;
  source_url_key: string;
  archive_url: string | null;
  source_status: string | null;
  date_found: string;
  public_note: string | null;
  metadata: Record<string, unknown>;
  sort_order: number;
  status: string;
  first_wave: number;
  last_wave: number;
  retired_in_wave: number | null;
}

export interface GroupRow {
  id: string;
  reader_type: string;
  blurb: string | null;
  sort_order: number;
}

export interface ItemRow {
  id: string;
  group_id: string;
  node_id: string;
  why: string;
  quote: string | null;
  source_url: string | null;
  sort_order: number;
}

export interface GraphState {
  nodes: NodeRow[];
  aliases: AliasRow[];
  identifiers: IdentRow[];
  edges: EdgeRow[];
  groups: GroupRow[];
  items: ItemRow[];
}

export const emptyState = (): GraphState => ({ nodes: [], aliases: [], identifiers: [], edges: [], groups: [], items: [] });

/** Hooks that later features (PR 1 reading list) register to take part in merges and plans. */
export const RECOMMENDATION_NODE_HOOKS = 'RECOMMENDATION_NODE_HOOKS';

export interface RecommendationNodeHook {
  /** Distinct users with a matched item, per node id. */
  countReaders(nodeIds: string[]): Promise<Map<string, number>>;
  repointOnMerge(tx: unknown, loserId: string, survivorId: string): Promise<void>;
  /** Best-effort housekeeping after a successful publish (PR 1: rematch retained unmatched rows, sweep expired ones). Never throws into the publish. */
  afterPublish?(): Promise<void>;
}
