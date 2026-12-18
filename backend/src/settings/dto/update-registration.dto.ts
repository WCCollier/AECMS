import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class UpdateRegistrationDto {
  @IsOptional()
  @IsString()
  default_role?: string;

  @IsOptional()
  @IsBoolean()
  require_registration_approval?: boolean;
}
