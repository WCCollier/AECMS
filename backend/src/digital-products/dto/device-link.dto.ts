import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** Body of POST library/files/:fileId/device-link. Optional, so older clients (no body) still work. */
export class MintDeviceLinkDto {
  /** Which reader/method the link is for; must be one of DEVICE_LINK_METHOD_IDS (checked in the service). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  readerId?: string;
}

export class ConfirmationAnswerDto {
  @IsIn(['yes', 'no'])
  answer!: 'yes' | 'no';
}
