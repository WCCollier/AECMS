import * as fs from 'fs';
import * as path from 'path';

/** Additive-only migrations, machine-checked (PRD 17, 8.7). Applies to every migration from Phase 32 onward. */
const FIRST_LINTED = '20261227000000';
const MIGRATIONS = path.join(__dirname, '../../prisma/migrations');

export function lintMigrationSql(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: [string, RegExp][] = [
    ['DROP', /\bDROP\b/i],
    ['RENAME', /\bRENAME\b/i],
    ['ALTER COLUMN', /\bALTER\s+COLUMN\b/i],
    ['SET NOT NULL', /\bSET\s+NOT\s+NULL\b/i],
    ['UPDATE', /(?<!\bON\s)\bUPDATE\b/i], // `ON UPDATE CASCADE` on a foreign key is a clause, not a statement
    ['DELETE', /(?<!\bON\s)\bDELETE\b/i],
    ['TRUNCATE', /\bTRUNCATE\b/i],
  ];
  return rules.filter(([, re]) => re.test(code)).map(([name]) => name);
}

describe('migration lint', () => {
  it('flags every destructive or rewriting statement', () => {
    expect(lintMigrationSql('DROP TABLE x;')).toEqual(['DROP']);
    expect(lintMigrationSql('ALTER TABLE x RENAME COLUMN a TO b;')).toEqual(['RENAME']);
    expect(lintMigrationSql('ALTER TABLE x ALTER COLUMN a TYPE int;')).toEqual(['ALTER COLUMN']);
    expect(lintMigrationSql('ALTER TABLE x ALTER COLUMN a SET NOT NULL;')).toEqual(['ALTER COLUMN', 'SET NOT NULL']);
    expect(lintMigrationSql('UPDATE x SET a = 1;')).toEqual(['UPDATE']);
    expect(lintMigrationSql('DELETE FROM x;')).toEqual(['DELETE']);
    expect(lintMigrationSql('TRUNCATE x;')).toEqual(['TRUNCATE']);
  });
  it('allows foreign-key ON UPDATE/ON DELETE clauses, additive DDL and comments', () => {
    expect(lintMigrationSql('-- DROP everything? no\nALTER TABLE a ADD CONSTRAINT f FOREIGN KEY (b) REFERENCES c(id) ON DELETE RESTRICT ON UPDATE CASCADE;\nALTER TABLE a ADD COLUMN IF NOT EXISTS z TEXT;')).toEqual([]);
  });
  it('finds no linted migrations missing: the Phase 32 migration exists', () => {
    expect(fs.existsSync(path.join(MIGRATIONS, '20261227100000_recommendation_graph_tables/migration.sql'))).toBe(true);
  });
  const dirs = fs.readdirSync(MIGRATIONS).filter((d) => /^\d{14}_/.test(d) && d >= FIRST_LINTED);
  it.each(dirs)('%s is additive only', (dir) => {
    expect(lintMigrationSql(fs.readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8'))).toEqual([]);
  });
  it('the graph migration is guarded so a re-run is a no-op', () => {
    const sql = fs.readFileSync(path.join(MIGRATIONS, '20261227100000_recommendation_graph_tables/migration.sql'), 'utf8');
    expect(sql).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(sql).not.toMatch(/ADD COLUMN (?!IF NOT EXISTS)/);
    const addConstraints = sql.match(/ADD CONSTRAINT/g)?.length ?? 0;
    expect(addConstraints).toBe(2);
    expect(sql.match(/EXCEPTION WHEN duplicate_object THEN NULL/g)?.length).toBe(2);
  });
  it('the reading-list migration sorts after the graph migration, is guarded, and adds no role_capabilities writes', () => {
    expect('20261228120000_user_reading_items' > '20261228100000_recommendation_dataset_versioning').toBe(true);
    const sql = fs.readFileSync(path.join(MIGRATIONS, '20261228120000_user_reading_items/migration.sql'), 'utf8');
    expect(sql).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(sql).not.toMatch(/role_capabilities/i);
    expect(sql).toMatch(/REFERENCES "recommendation_nodes"\("id"\) ON DELETE RESTRICT/);
  });
  it('the self-node migration sorts after the dataset-versioning migrations, is additive, guarded and nullable (live-safe)', () => {
    expect('20261228160000_user_reading_profile_self_node' > '20261228140000_recommendation_dataset_versioning_phase_b').toBe(true);
    const sql = fs.readFileSync(path.join(MIGRATIONS, '20261228160000_user_reading_profile_self_node/migration.sql'), 'utf8');
    expect(sql).not.toMatch(/ADD COLUMN (?!IF NOT EXISTS)/);
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(sql).toMatch(/"self_node_id" TEXT;/); // nullable, no default needed
    expect(sql).toMatch(/ON DELETE SET NULL/);
    expect(sql.match(/ADD CONSTRAINT/g)?.length).toBe(1);
    expect(sql.match(/EXCEPTION WHEN duplicate_object THEN NULL/g)?.length).toBe(1);
  });
});
