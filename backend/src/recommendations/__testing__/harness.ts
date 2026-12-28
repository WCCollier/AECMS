import { computeStats, Dataset } from '../dataset.schema';
import { GraphAdminService } from '../graph-admin.service';
import { GraphEngine } from '../graph-engine.service';
import { RecommendationsService } from '../recommendations.service';
import { createFakePrisma } from './fake-prisma';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function harness(opts: { source?: 'dataset' | 'tables' } = {}) {
  return harnessWith(createFakePrisma(), opts.source);
}

/** The same services over any prisma-shaped object (the fake, or a real client in the gated integration spec). */
export function harnessWith(prisma: any, source?: 'dataset' | 'tables') {
  const opts = { source };
  const store: Record<string, string> = {};
  if (opts.source) store['recommendations.graph_source'] = opts.source;
  const settings: any = {
    getEffective: jest.fn(async (k: string) => store[k] ?? ''),
    set: jest.fn(async (u: Record<string, string>) => void Object.assign(store, u)),
  };
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  const email: any = { send: jest.fn().mockResolvedValue({ success: true }) };
  const engine = new GraphEngine(prisma, settings, []);
  engine.warmupDelayMs = 0;
  const service = new RecommendationsService(prisma, audit, email, engine);
  const admin = new GraphAdminService(prisma, audit, settings, engine);
  return { prisma, store, settings, audit, engine, service, admin };
}
export type Harness = ReturnType<typeof harness>;

export async function addRow(h: Harness, data: Dataset, over: Record<string, unknown> = {}) {
  return h.prisma.recommendationDataset.create({
    data: { wave: data.wave, generated_at: new Date(data.generated_at), status: 'draft', payload: data, stats: computeStats(data), ...over },
  });
}

export const addPublished = (h: Harness, data: Dataset, over: Record<string, unknown> = {}) =>
  addRow(h, data, { status: 'published', published_at: new Date(), ...over });

/** Every table except the dataset table: what a rehearsal must leave untouched. */
export const liveTables = (h: Harness) => {
  const snap = h.prisma.__snapshot();
  delete snap.recommendationDataset;
  delete snap.auditLog;
  return snap;
};

export const codeOf = (err: any) => err?.response?.code ?? err?.getResponse?.()?.code;
export const rejectsWith = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as any;
  }
  throw new Error('expected a rejection');
};
