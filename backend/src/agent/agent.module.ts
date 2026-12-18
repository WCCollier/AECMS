import { Module } from '@nestjs/common';
import { ArticlesModule } from '../articles/articles.module';
import { AuditModule } from '../audit/audit.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { CommentsModule } from '../comments/comments.module';
import { MediaModule } from '../media/media.module';
import { PagesModule } from '../pages/pages.module';
import { ProductsModule } from '../products/products.module';
import { AgentAuthGuard } from './agent-auth.guard';
import { AgentTokensService } from './agent-tokens.service';
import { McpController } from './mcp.controller';

@Module({
  imports: [AuditModule, CapabilitiesModule, ArticlesModule, ProductsModule, PagesModule, CommentsModule, MediaModule],
  controllers: [McpController],
  providers: [AgentTokensService, AgentAuthGuard],
  exports: [AgentTokensService, AgentAuthGuard],
})
export class AgentModule {}
