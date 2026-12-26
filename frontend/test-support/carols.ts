import * as fs from 'fs';
import * as path from 'path';
import { buildCarol, type Carol } from '@/components/sing-along/types';

const DIR = path.join(process.cwd(), '..', 'backend', 'prisma', 'seeds', 'sing-along');

export const SLUGS: string[] = JSON.parse(fs.readFileSync(path.join(DIR, 'catalog.json'), 'utf8'));

export function loadSong(slug: string) {
  return JSON.parse(fs.readFileSync(path.join(DIR, `${slug}.json`), 'utf8'));
}

export function loadCarol(slug: string): Carol {
  return buildCarol(loadSong(slug));
}

export const ALL_CAROLS: [string, Carol][] = SLUGS.map((s) => [s, loadCarol(s)]);
