import { IsString } from 'class-validator';
import { IsValidPassword } from './password-rules';

export class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  @IsValidPassword()
  newPassword: string;
}
