import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is not set');
    }

    // Create PostgreSQL connection pool
    const pool = new Pool({ connectionString });

    // Create Prisma adapter factory
    const adapterFactory = new PrismaPg(pool);

    // Initialize PrismaClient with adapter
    super({ adapter: adapterFactory });

    this.pool = pool;
  }

  async onModuleInit() {
    // Deliberately no $connect(): the client connects lazily on the first query. An eager
    // connect here made every container cold start open a DB connection, which wakes the
    // scale-to-zero database and makes the instance fail its startup probe while it is
    // suspended. Startup must stay DB-free.
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
