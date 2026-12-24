import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  DEVICE_LINK_METHOD_IDS,
  DEVICE_LINK_METHODS,
  isDeviceLinkMethod,
} from './device-link-methods';

const guidesPath = join(
  __dirname,
  '../../../frontend/components/digital/readerGuides.ts',
);
const sourceAvailable = existsSync(guidesPath);

describe('device-link methods', () => {
  it('recognises only known ids (no prototype keys, no non-strings)', () => {
    expect(isDeviceLinkMethod('kobo')).toBe(true);
    expect(isDeviceLinkMethod('kindle')).toBe(false); // email delivery, not a device link
    expect(isDeviceLinkMethod('nook-glowlight')).toBe(false); // no device link offered
    expect(isDeviceLinkMethod('__proto__')).toBe(false);
    expect(isDeviceLinkMethod('constructor')).toBe(false);
    expect(isDeviceLinkMethod(undefined)).toBe(false);
    expect(isDeviceLinkMethod(42)).toBe(false);
    expect(DEVICE_LINK_METHOD_IDS).toEqual(Object.keys(DEVICE_LINK_METHODS));
  });

  // Same pattern as the seed-copy tests: two copies of one list must not drift apart.
  (sourceAvailable ? it : it.skip)(
    'matches the readers the frontend guides mark as deviceLink: untested',
    () => {
      const src = readFileSync(guidesPath, 'utf8');
      const listed = /DEVICE_LINK_METHOD_IDS = \[([^\]]*)\]/
        .exec(src)![1]
        .split(',')
        .map((s) => s.trim().replace(/['"]/g, ''))
        .filter(Boolean);
      const untested = [
        ...src.matchAll(/id: '([a-z-]+)',[\s\S]*?deviceLink: '(\w+)'/g),
      ]
        .filter((m) => m[2] === 'untested')
        .map((m) => m[1]);

      expect([...listed].sort()).toEqual([...DEVICE_LINK_METHOD_IDS].sort());
      expect([...untested].sort()).toEqual([...DEVICE_LINK_METHOD_IDS].sort());
    },
  );
});
