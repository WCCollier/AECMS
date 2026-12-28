import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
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
import { ReadingListController } from './reading-list/reading-list.controller';
import { ReadingListGateGuard } from './reading-list/reading-list.gate.guard';
import { ReadingListNodeHook } from './reading-list/reading-list.hooks';
import { ReadingListService } from './reading-list/reading-list.service';

@Module({
  imports: [
    PrismaModule, AuditModule, AuthModule, CapabilitiesModule, SettingsModule,
    // Module-local throttling for the reading list (UserThrottlerGuard); there is no global throttler (PRD 17, D13).
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
  ],
  controllers: [RecommendationsController, ReadingListController],
  providers: [
    RecommendationsService,
    GraphEngine,
    GraphAdminService,
    ReadingListService,
    ReadingListGateGuard,
    ReadingListNodeHook,
    // The reading list takes part in merges (repoint), reader counts and publish housekeeping.
    { provide: RECOMMENDATION_NODE_HOOKS, useFactory: (h: ReadingListNodeHook) => [h], inject: [ReadingListNodeHook] },
  ],
  exports: [RecommendationsService, GraphAdminService, ReadingListService],
})
export class RecommendationsModule {}
