import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { CapabilitiesService } from '../../capabilities/capabilities.service';
import { PAGE_ACCESS } from '../../capabilities/content-access';
import { RecommendationsService } from '../recommendations.service';
import { readingListDisabled } from './reading-list.errors';

/**
 * Kill switch and page gate for every reading-list route (PRD 17, 9.4). Must run AFTER JwtAuthGuard.
 * `off` -> 404; `owner` -> owner role only (a rollout flag, not a permission); `on` -> any signed-in member.
 * The backing CMS page must also be visible to the caller. Every refusal is the same 404.
 */
@Injectable()
export class ReadingListGateGuard implements CanActivate {
  constructor(private service: RecommendationsService, private capabilities: CapabilitiesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    const mode = await this.service.getReadingListMode();
    if (mode === 'off') throw readingListDisabled();
    if (mode === 'owner' && user?.role !== 'owner') throw readingListDisabled();
    try {
      const isAdmin = user ? await this.capabilities.canAny(user, PAGE_ACCESS) : false;
      await this.service.assertBackingPageAccess(user, isAdmin);
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() === 404) throw readingListDisabled();
      throw err;
    }
    return true;
  }
}
