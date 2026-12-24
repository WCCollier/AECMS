import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { DigitalProductsController } from './digital-products.controller';
import { DigitalProductsService } from './digital-products.service';
import { PersonalizationService } from './personalization.service';
import { EntitlementsService } from './entitlements.service';
import { DownloadLogService } from './download-log.service';
import { KindleController } from './kindle.controller';
import { DeviceLinksController } from './device-links.controller';
import { DeviceLinksService } from './device-links.service';
import { DeviceLinkVerificationController } from './device-link-verification.controller';
import { DeviceLinkVerificationService } from './device-link-verification.service';
import { KindleService } from './kindle.service';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import { EmailModule } from '../email/email.module';
import { AuthModule } from '../auth/auth.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [
    // Module-local throttling (used by UserThrottlerGuard on /kindle/send and device-link routes)
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
    PrismaModule,
    StorageModule,
    EmailModule,
    AuthModule,
    CapabilitiesModule,
    SettingsModule,
  ],
  controllers: [
    DigitalProductsController,
    DeviceLinksController,
    DeviceLinkVerificationController,
    KindleController,
  ],
  providers: [
    DigitalProductsService,
    DeviceLinksService,
    DeviceLinkVerificationService,
    EntitlementsService,
    DownloadLogService,
    PersonalizationService,
    KindleService,
  ],
  exports: [
    DigitalProductsService,
    EntitlementsService,
    DownloadLogService,
    PersonalizationService,
    KindleService,
  ],
})
export class DigitalProductsModule {}
