import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateSuggestionDto {
  @IsString()
  @MaxLength(100)
  node_id: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  suggested_url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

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

export const SUGGESTION_STATUSES = ['new', 'reviewed', 'applied', 'dismissed'] as const;

export class UpdateSuggestionDto {
  @IsIn(SUGGESTION_STATUSES as unknown as string[])
  status: (typeof SUGGESTION_STATUSES)[number];
}
