import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Throttle per signed-in user (falls back to IP). Must run AFTER JwtAuthGuard so `req.user`
 * is set. Counters live in per-instance memory (accepted on Cloud Run — see FR-021 risks).
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    const id = (req.user as { id?: string } | undefined)?.id;
    return Promise.resolve(id ? `user:${id}` : `ip:${String(req.ip)}`);
  }
}

/** Sends per minute per user on POST /kindle/send. */
export const KINDLE_SEND_LIMIT_PER_MINUTE = 5;
