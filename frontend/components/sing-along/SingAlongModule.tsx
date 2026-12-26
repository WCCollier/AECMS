import { SingAlongPlayer } from './SingAlongPlayer';
import { getSingAlongList } from '@/lib/singAlong';
import type { Page } from '@/types';

/**
 * Server component mounted by the CMS page whose `module_key` is 'sing-along'.
 * The page row decides route, visibility, status and SEO; this only renders the body.
 * The song list is fetched without credentials, so the module renders for anonymous requests
 * (the API enforces the same visibility as the page); song data loads in the browser on demand.
 */
export async function SingAlongModule({ page }: { page: Pick<Page, 'title'> }) {
  const initial = await getSingAlongList();
  return <SingAlongPlayer title={page.title} initial={initial} />;
}
