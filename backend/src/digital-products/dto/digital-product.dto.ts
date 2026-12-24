import {
  IsString,
  IsUUID,
  IsBoolean,
  IsOptional,
  IsEnum,
} from 'class-validator';
import { Transform } from 'class-transformer';

export enum FileFormat {
  EPUB = 'epub',
  PDF = 'pdf',
}

export class CreateDigitalFileDto {
  @IsUUID()
  productId: string;

  @IsEnum(FileFormat)
  format: FileFormat;

  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  @IsOptional()
  personalizationEnabled?: boolean;
  // `maxDownloads` was retired (FR-021: the member library has unlimited downloads). A client
  // that still sends it has the field stripped by the global ValidationPipe (whitelist: true).
}

export class UpdateDigitalFileDto {
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  @IsOptional()
  personalizationEnabled?: boolean;
}

export class DigitalFileResponseDto {
  id: string;
  productId: string;
  format: string;
  fileId: string;
  personalizationEnabled: boolean;
  personalizationTested: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export class TestPersonalizationDto {
  @IsUUID()
  @IsOptional()
  fileId?: string;

  @IsUUID()
  @IsOptional()
  productId?: string;

  @IsEnum(FileFormat)
  @IsOptional()
  format?: FileFormat;
}

export class PersonalizationOptionsDto {
  @IsString()
  @IsOptional()
  customerName?: string;

  @IsString()
  @IsOptional()
  orderNumber?: string;

  @IsString()
  @IsOptional()
  purchaseDate?: string;
}
