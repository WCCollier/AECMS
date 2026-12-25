import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PublicCacheInterceptor } from './common/public-cache.interceptor';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import * as path from 'path';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import configuration from './config/configuration';
import { validate } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { CapabilitiesModule } from './capabilities/capabilities.module';
import { MediaModule } from './media/media.module';
import { TagsModule } from './tags/tags.module';
import { ArticlesModule } from './articles/articles.module';
import { PagesModule } from './pages/pages.module';
import { ProductsModule } from './products/products.module';
import { CartModule } from './cart/cart.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { CommentsModule } from './comments/comments.module';
import { StorageModule } from './storage/storage.module';
import { EmailModule } from './email/email.module';
import { DigitalProductsModule } from './digital-products/digital-products.module';
import { DomainAliasesModule } from './domain-aliases/domain-aliases.module';
import { AuditModule } from './audit/audit.module';
import { SettingsModule } from './settings/settings.module';
import { ExternalFeedsModule } from './external-feeds/external-feeds.module';
import { SetupModule } from './setup/setup.module';
import { UsersModule } from './users/users.module';
import { MulConverterModule } from './mul-converter/mul-converter.module';
import { RolesModule } from './roles/roles.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { EncryptionModule } from './encryption/encryption.module';
import { AddressesModule } from './addresses/addresses.module';
import { AgentModule } from './agent/agent.module';
import { RecommendationsModule } from './recommendations/recommendations.module';
import { SingAlongModule } from './sing-along/sing-along.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate,
      envFilePath: '.env',
    }),
    // Serve WordPress uploads directory for migrated content
    ServeStaticModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => [
        {
          // Serve files from the uploads directory
          // In Docker: /app/uploads, in local dev: ../uploads relative to backend
          rootPath: configService.get<string>(
            'UPLOADS_PATH',
            path.join(process.cwd(), 'uploads'),
          ),
          // Files will be accessible at /uploads/...
          serveRoot: '/uploads',
          // Don't serve index.html for directories
          serveStaticOptions: {
            index: false,
          },
        },
      ],
      inject: [ConfigService],
    }),
    PrismaModule,
    AuthModule,
    CapabilitiesModule,
    MediaModule,
    TagsModule,
    ArticlesModule,
    PagesModule,
    ProductsModule,
    CartModule,
    OrdersModule,
    PaymentsModule,
    CommentsModule,
    StorageModule,
    EmailModule,
    DigitalProductsModule,
    DomainAliasesModule,
    AuditModule,
    SettingsModule,
    ExternalFeedsModule,
    SetupModule,
    UsersModule,
    MulConverterModule,
    RolesModule,
    SubscriptionsModule,
    EncryptionModule,
    AddressesModule,
    AgentModule,
    RecommendationsModule,
    SingAlongModule,
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor }],
})
export class AppModule {}
