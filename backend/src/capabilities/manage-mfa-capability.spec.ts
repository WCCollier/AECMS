import { CAPABILITY_DEFINITIONS } from './capability-definitions';
import { AGENT_ALLOWED_CAPABILITIES } from '../agent/agent-capabilities';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('user.manage_mfa capability', () => {
  it('is a backstage capability in the users category', () => {
    expect(CAPABILITY_DEFINITIONS.find((c) => c.name === 'user.manage_mfa')).toMatchObject({
      category: 'users',
      scope: 'backstage',
    });
  });

  it('can never be held by an agent token', () => {
    for (const list of Object.values(AGENT_ALLOWED_CAPABILITIES)) {
      expect(list).not.toContain('user.manage_mfa');
    }
  });

  it('is not part of any default role grant in seed-minimal (Owner-only until delegated)', () => {
    const seed = readFileSync(join(__dirname, '../../scripts/seed-minimal.js'), 'utf8');
    const occurrences = seed.match(/user\.manage_mfa/g) ?? [];
    expect(occurrences).toHaveLength(1); // the definition row only
  });
});
