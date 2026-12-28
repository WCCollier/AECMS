import { spawn } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

/**
 * Regression guard: the compiled production entry point (dist/src/main) must boot and listen.
 *
 * A provider cycle that passes through a factory provider (GraphEngine -> RECOMMENDATION_NODE_HOOKS ->
 * ReadingListNodeHook -> ReadingListService -> RecommendationsService -> GraphEngine) does not throw in Nest 11:
 * module init never completes, the process stays alive and never listens, and Cloud Run's startup probe times
 * out. Hand-built unit-test providers cannot see this, so run the real compiled `main` in a child process.
 *
 * Startup is database-free by design (PrismaService connects lazily), and every connection string below points
 * at a closed local port, so nothing here reaches a real service. The child runs in an empty temp directory so a
 * developer's backend/.env (loaded by main.ts with override) cannot replace these values.
 *
 * Requires `npm run build` first (CI does this before `npm test`).
 */
const MAIN = resolve(__dirname, '../../dist/src/main.js');
const LISTEN_TIMEOUT_MS = 40_000;

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => res(port));
    });
  });
}

describe('compiled backend boot (dist/src/main)', () => {
  it(
    'initializes the full AppModule and starts listening',
    async () => {
      if (!existsSync(MAIN)) {
        throw new Error(
          `${MAIN} not found: run "npm run build" in backend/ before the unit tests`,
        );
      }
      const port = await freePort();
      const cwd = mkdtempSync(join(tmpdir(), 'aecms-boot-'));
      const child = spawn(process.execPath, [MAIN], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '',
          NODE_ENV: 'test',
          PORT: String(port),
          DATABASE_URL: 'postgresql://boot:boot@127.0.0.1:1/boot',
          REDIS_URL: 'redis://127.0.0.1:1',
          JWT_SECRET: 'boot-spec-jwt-secret-boot-spec-jwt-secret',
          JWT_EXPIRATION: '15m',
          REFRESH_TOKEN_EXPIRATION: '7d',
          APP_URL: 'http://localhost:3000',
          API_URL: 'http://localhost:4000',
          FRONTEND_URL: 'http://localhost:3000',
          FRONTEND_ADMIN_URL: 'http://localhost:3000/admin',
          SETTINGS_ENCRYPTION_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
      });

      let output = '';
      let exited: string | undefined;
      const exitPromise = new Promise<void>((res) => {
        child.once('exit', (code, signal) => {
          exited = `code=${code} signal=${signal}`;
          res();
        });
      });

      try {
        const listening = new Promise<void>((res, rej) => {
          const onData = (chunk: Buffer) => {
            output += chunk.toString();
            if (output.includes(`Backend running on port ${port}`)) res();
          };
          child.stdout.on('data', onData);
          child.stderr.on('data', onData);
          child.once('error', rej);
          child.once('exit', () =>
            rej(new Error(`backend exited before listening (${exited})`)),
          );
        });
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, rej) => {
          timer = setTimeout(
            () =>
              rej(
                new Error(
                  `backend did not listen within ${LISTEN_TIMEOUT_MS / 1000}s: probable circular provider dependency`,
                ),
              ),
            LISTEN_TIMEOUT_MS,
          );
        });
        try {
          await Promise.race([listening, timeout]);
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        throw new Error(
          `${(err as Error).message}\n--- child output ---\n${output}`,
        );
      } finally {
        if (exited === undefined) child.kill('SIGKILL');
        await exitPromise;
        child.stdout.destroy();
        child.stderr.destroy();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    LISTEN_TIMEOUT_MS + 15_000,
  );
});
