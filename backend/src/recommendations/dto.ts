import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/** Pointer-only: a book, who recommended it, and where to check. No free text. */
export class CreateSuggestionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  book_title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  author_name: string;

  /** An existing reviewer or author in the graph. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  recommended_by: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  reference_url: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  captchaToken?: string;

  // Honeypots: real visitors never see or fill these.
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  company?: string;
}

export const SUGGESTION_STATUSES = ['pending', 'accepted', 'rejected', 'deferred'] as const;
/** Statuses written before the pipeline existed; still listed and editable. */
export const LEGACY_SUGGESTION_STATUSES = ['new', 'reviewed', 'applied', 'dismissed'] as const;
export const ALL_SUGGESTION_STATUSES: readonly string[] = [...SUGGESTION_STATUSES, ...LEGACY_SUGGESTION_STATUSES];

export class UpdateSuggestionDto {
  @IsIn(ALL_SUGGESTION_STATUSES as string[])
  status: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  triage_reason?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  applied_in_wave?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  resulting_edge_id?: string;
}

/** Merge `loser_id` into the node named in the URL (the survivor). Irreversible in v1, hence the acknowledgement. */
export class MergeNodeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  loser_id: string;

  @IsOptional()
  @IsBoolean()
  acknowledge?: boolean;

  /** Required when the loser has admin-edited fields that conflict with the survivor's own admin edits (the survivor's win). */
  @IsOptional()
  @IsBoolean()
  acknowledge_admin_fields?: boolean;
}

export class IdentifierDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(24)
  kind: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  value: string;
}

export class FlagsDto {
  @IsOptional()
  @IsIn(['dataset', 'tables'])
  graph_source?: 'dataset' | 'tables';

  @IsOptional()
  @IsIn(['off', 'owner', 'on'])
  reading_list?: 'off' | 'owner' | 'on';
}
