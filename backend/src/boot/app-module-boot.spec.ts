import { Test } from '@nestjs/testing';

/**
 * Regression guard: the real production dependency graph must resolve.
 *
 * A provider cycle that passes through a factory provider (e.g. GraphEngine -> RECOMMENDATION_NODE_HOOKS ->
 * ReadingListNodeHook -> ReadingListService -> RecommendationsService -> GraphEngine) does not throw in Nest 11:
 * module init simply never completes, the process stays alive and never listens, and Cloud Run's startup probe
 * times out. Unit tests that build providers by hand cannot see this, so compile the whole AppModule.
 *
 * compile() instantiates every provider but does not run lifecycle hooks, so no database or Redis is needed.
 */
describe('AppModule dependency graph', () => {
  it('compiles within 30s (a hang means a circular provider dependency)', async () => {
    // Dummy, never-connected values: they only satisfy env validation. Nothing here reaches a real service.
    const env: Record<string, string> = {
      DATABASE_URL: 'postgresql://boot:boot@127.0.0.1:1/boot',
      REDIS_URL: 'redis://127.0.0.1:1',
      JWT_SECRET: 'boot-spec-jwt-secret-boot-spec-jwt-secret',
      JWT_EXPIRATION: '15m',
      REFRESH_TOKEN_EXPIRATION: '7d',
      APP_URL: 'http://localhost:3000',
      API_URL: 'http://localhost:4000',
      FRONTEND_URL: 'http://localhost:3000',
      FRONTEND_ADMIN_URL: 'http://localhost:3000/admin',
      SETTINGS_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    };
    for (const [k, v] of Object.entries(env)) process.env[k] ??= v;
    // Imported late so AppModule's ConfigModule.forRoot() sees the variables above.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../app.module') as typeof import('../app.module');
    let timer: NodeJS.Timeout | undefined;
    const hang = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('AppModule did not compile within 25s: probable circular dependency')), 25_000);
    });
    try {
      const mod = await Promise.race([Test.createTestingModule({ imports: [AppModule] }).compile(), hang]);
      // Behaviour preserved: the engine still carries the reading-list hook, and it reaches the real service.
      const { GraphEngine } = require('../recommendations/graph-engine.service') as typeof import('../recommendations/graph-engine.service');
      const { ReadingListService } = require('../recommendations/reading-list/reading-list.service') as typeof import('../recommendations/reading-list/reading-list.service');
      const hooks = mod.get(GraphEngine, { strict: false }).nodeHooks;
      expect(hooks).toHaveLength(1);
      expect((hooks[0] as any).list).toBe(mod.get(ReadingListService, { strict: false }));
      await mod.close().catch(() => undefined);
    } finally {
      clearTimeout(timer);
    }
  }, 30_000);
});
