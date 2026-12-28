import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { IMPORT_MAX_ITEMS } from './reading-list.constants';

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const SOURCES = ['manual', 'goodreads', 'storygraph'] as const;
export const MATCH_METHODS = ['identifier', 'title_author', 'fuzzy_confirmed', 'manual'] as const;
export const MATCH_STATES = ['matched', 'unmatched', 'dismissed'] as const;

export class ImportItemDto {
  @IsOptional() @IsString() @MaxLength(80) source_key?: string;
  @IsOptional() @IsUUID() node_id?: string;
  @IsIn(MATCH_STATES as unknown as string[]) match_state: (typeof MATCH_STATES)[number];
  @IsOptional() @IsIn(MATCH_METHODS as unknown as string[]) match_method?: (typeof MATCH_METHODS)[number] | null;
  @IsOptional() @IsString() @MaxLength(80) replaces_source_key?: string;
  @IsOptional() @IsInt() @Min(0) @Max(5) rating?: number | null;
  @IsOptional() @Matches(ISO_DATE) read_at?: string | null;
  @IsIn(SOURCES as unknown as string[]) source: (typeof SOURCES)[number];
  @IsOptional() @IsString() @MaxLength(300) title?: string;
  @IsOptional() @IsString() @MaxLength(200) author?: string;
  @IsOptional() @IsObject() identifiers?: Record<string, unknown>;
}

export class ImportDto {
  @IsOptional() @IsBoolean() replace_edited_ratings?: boolean;
  @IsArray() @ArrayMaxSize(IMPORT_MAX_ITEMS) @ValidateNested({ each: true }) @Type(() => ImportItemDto) items: ImportItemDto[];
}

export class UpdateItemDto {
  @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number | null;
  @IsOptional() @Matches(ISO_DATE) read_at?: string | null;
}

export class ProfileDto {
  @IsBoolean() keep_unmatched: boolean;
}

/** `node_id: null` unlinks; anything else must be a node id (a missing field is a 400). */
export class SelfNodeDto {
  @ValidateIf((o: SelfNodeDto) => o.node_id !== null) @IsString() @IsUUID() node_id: string | null;
}

/** Optional explicit list of self-node book ids; without it the action covers every book currently offered. */
export class SelfBooksDto {
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) node_ids?: string[];
}
