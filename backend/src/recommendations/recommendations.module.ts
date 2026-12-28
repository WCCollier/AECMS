import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { SettingsModule } from '../settings/settings.module';
import { RecommendationsController } from './recommendations.controller';
import { RecommendationsService } from './recommendations.service';
import { GraphEngine } from './graph-engine.service';
import { GraphAdminService } from './graph-admin.service';
import { RECOMMENDATION_NODE_HOOKS } from './identity/types';

@Module({
  imports: [PrismaModule, AuditModule, AuthModule, CapabilitiesModule, SettingsModule],
  controllers: [RecommendationsController],
  providers: [
    RecommendationsService,
    GraphEngine,
    GraphAdminService,
    // Extension point: later features (PR 1 reading list) replace this list with their hook. Empty means zero readers.
    { provide: RECOMMENDATION_NODE_HOOKS, useValue: [] },
  ],
  exports: [RecommendationsService, GraphAdminService],
})
export class RecommendationsModule {}
