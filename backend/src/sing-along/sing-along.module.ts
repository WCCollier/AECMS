import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { SingAlongAdminController, SingAlongController } from './sing-along.controller';
import { SingAlongService } from './sing-along.service';

@Module({
  imports: [PrismaModule, AuditModule, AuthModule, CapabilitiesModule],
  controllers: [SingAlongController, SingAlongAdminController],
  providers: [SingAlongService],
  exports: [SingAlongService],
})
export class SingAlongModule {}
