import type { ReactElement } from 'react';
import type { Page } from '@/types';
import { RecommendationsModule } from '@/components/recommendations/RecommendationsModule';
import { SingAlongModule } from '@/components/sing-along/SingAlongModule';

/**
 * Code modules that can mount on a CMS page via `Page.module_key`.
 * The page row owns route, nesting, visibility, status and SEO; the module only renders the body.
 * Add a module by registering its server component under the same key the backend seeds.
 */
export interface PageModule {
  Component: (props: { page: Page }) => Promise<ReactElement> | ReactElement;
}

export const MODULES: Record<string, PageModule> = {
  recommendations: { Component: RecommendationsModule },
  'sing-along': { Component: SingAlongModule },
};

export function getModule(key: string | null | undefined): PageModule | null {
  return key && Object.prototype.hasOwnProperty.call(MODULES, key) ? MODULES[key] : null;
}
