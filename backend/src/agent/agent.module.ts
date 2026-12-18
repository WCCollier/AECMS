import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AgentAuthGuard } from './agent-auth.guard';
import { AgentTokensService } from './agent-tokens.service';

@Module({
  imports: [AuditModule],
  providers: [AgentTokensService, AgentAuthGuard],
  exports: [AgentTokensService, AgentAuthGuard],
})
export class AgentModule {}
