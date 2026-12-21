import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('DB-free container startup (Neon scale-to-zero)', () => {
  const start = read('backend/scripts/docker-start.sh');

  it('only touches the database at start when SKIP_STARTUP_DB_PREPARE is not "true"', () => {
    expect(start).toContain('SKIP_STARTUP_DB_PREPARE');
    expect(start).toMatch(/"\$SKIP_STARTUP_DB_PREPARE" = "true"/);
    expect(start).not.toMatch(/prisma migrate/);
    expect(start).not.toMatch(/seed-minimal/);
  });

  it('keeps migrations and seeds in db-prepare.sh', () => {
    const prep = read('backend/scripts/db-prepare.sh');
    expect(prep).toContain('prisma migrate deploy');
    expect(prep).toContain('seed-minimal.js');
  });

  it('Prisma does not connect eagerly at boot', () => {
    expect(read('backend/src/prisma/prisma.service.ts')).not.toMatch(/await this\.\$connect\(\)/);
  });

  it('the deploy workflow prepares the DB before deploying the backend, and flags Cloud Run to skip it', () => {
    const wf = read('.github/workflows/deploy.yml');
    const prepare = wf.indexOf('db-prepare.sh');
    const deploy = wf.indexOf('gcloud run deploy aecms-backend');
    expect(prepare).toBeGreaterThan(-1);
    expect(prepare).toBeLessThan(deploy);
    expect(wf).toContain('SKIP_STARTUP_DB_PREPARE=true');
    expect(wf).toContain('--clear-cloudsql-instances');
    expect(wf).toContain('::add-mask::');
    expect((wf.match(/--min-instances 0/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
