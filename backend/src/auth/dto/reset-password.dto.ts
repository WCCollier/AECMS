import { IsString } from 'class-validator';
import { IsValidPassword } from './password-rules';

export class ResetPasswordDto {
  @IsString()
  token: string;

  @IsValidPassword()
  newPassword: string;
}
