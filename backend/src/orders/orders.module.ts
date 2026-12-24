import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { CartModule } from '../cart/cart.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { SettingsModule } from '../settings/settings.module';
import { EntitlementsService } from '../digital-products/entitlements.service';

@Module({
  imports: [PrismaModule, CartModule, CapabilitiesModule, SettingsModule],
  controllers: [OrdersController],
  // EntitlementsService is stateless (Prisma + global AuditLog); provided here directly to avoid
  // importing DigitalProductsModule (and its Auth/Storage/Email graph) into Orders.
  providers: [OrdersService, EntitlementsService],
  exports: [OrdersService],
})
export class OrdersModule {}
