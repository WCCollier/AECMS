import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RecommendationNodeHook } from '../identity/types';
import { ReadingListService } from './reading-list.service';
import { mergeCollidingRows } from './reading-list.rules';

const BATCH = 500;

/** The reading list's part in merges, reader counts and publishing (PRD 17, 9.1). */
@Injectable()
export class ReadingListNodeHook implements RecommendationNodeHook {
  /**
   * ReadingListService is resolved lazily, not injected. It depends on RecommendationsService, which depends on
   * GraphEngine, which depends on the RECOMMENDATION_NODE_HOOKS factory that builds this hook; injecting it
   * would close that loop and Nest's module init would never finish (no error, the app just never listens).
   */
  constructor(
    private prisma: PrismaService,
    private moduleRef: ModuleRef,
  ) {}

  private get list(): ReadingListService {
    return this.moduleRef.get(ReadingListService, { strict: false });
  }

  /** Distinct users with a matched item per node (unique(user_id, node_id) makes rows equal users). */
  async countReaders(nodeIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!nodeIds.length) return out;
    const groups = await this.prisma.userReadingItem.groupBy({ by: ['node_id'], where: { node_id: { in: nodeIds }, match_state: 'matched' }, _count: { _all: true } });
    for (const g of groups) if (g.node_id) out.set(g.node_id, g._count._all);
    return out;
  }

  /**
   * Runs inside mergeNodes' transaction (which holds the exclusive graph lock). The order keeps both unique
   * indexes satisfied: update collision survivors, delete their loser rows, then rewrite the rest in one statement.
   */
  async repointOnMerge(txRaw: unknown, loserId: string, survivorId: string): Promise<void> {
    const tx = txRaw as Prisma.TransactionClient;
    await this.repointSelfLinks(tx, loserId, survivorId);
    for (;;) {
      const loserRows = await tx.userReadingItem.findMany({ where: { node_id: loserId, match_state: 'matched' }, orderBy: { user_id: 'asc' }, take: BATCH });
      if (loserRows.length === 0) return; // none left (also makes a re-run a no-op)
      const userIds = loserRows.map((r) => r.user_id);
      const survivorRows = await tx.userReadingItem.findMany({ where: { node_id: survivorId, user_id: { in: userIds } } });
      const survivorByUser = new Map(survivorRows.map((r) => [r.user_id, r]));

      const collisionLoserIds: string[] = [];
      const plainLoserIds: string[] = [];
      for (const loser of loserRows) {
        const survivor = survivorByUser.get(loser.user_id);
        if (!survivor) {
          plainLoserIds.push(loser.id);
          continue;
        }
        const merged = mergeCollidingRows(survivor, loser);
        await tx.userReadingItem.update({
          where: { id: survivor.id },
          data: { rating: merged.rating, rating_source: merged.rating_source, read_at: merged.read_at, source: merged.source, match_method: merged.match_method, created_at: merged.created_at },
        });
        collisionLoserIds.push(loser.id);
      }
      if (collisionLoserIds.length) await tx.userReadingItem.deleteMany({ where: { id: { in: collisionLoserIds } } });
      if (plainLoserIds.length) {
        await tx.userReadingItem.updateMany({ where: { id: { in: plainLoserIds } }, data: { node_id: survivorId, source_key: `n:${survivorId}` } });
      }
    }
  }

  /**
   * "This is me" links and "Not now" lists follow a merge. A link to a survivor that is not an active reviewer/author
   * (it should not happen: merges are same-kind) is dropped rather than left pointing somewhere unlinkable.
   */
  private async repointSelfLinks(tx: Prisma.TransactionClient, loserId: string, survivorId: string): Promise<void> {
    const survivor = await tx.recommendationNode.findUnique({ where: { id: survivorId }, select: { kind: true, status: true } });
    const ok = !!survivor && survivor.status === 'active' && (survivor.kind === 'reviewer' || survivor.kind === 'author');
    await tx.userReadingProfile.updateMany({ where: { self_node_id: loserId }, data: { self_node_id: ok ? survivorId : null, ...(ok ? {} : { self_node_dismissed_ids: [] }) } });
    const dismissed = await tx.userReadingProfile.findMany({ where: { self_node_dismissed_ids: { has: loserId } }, select: { user_id: true, self_node_dismissed_ids: true } });
    for (const p of dismissed) {
      const ids = [...new Set(p.self_node_dismissed_ids.map((i) => (i === loserId ? survivorId : i)))];
      await tx.userReadingProfile.update({ where: { user_id: p.user_id }, data: { self_node_dismissed_ids: ids } });
    }
  }

  async afterPublish(): Promise<void> {
    await this.list.housekeeping();
  }
}
