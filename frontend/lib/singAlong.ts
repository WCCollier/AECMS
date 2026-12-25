import type { SingAlongList } from '@/components/sing-along/types';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

/** Server-side fetch of the published song list; null on any failure (the client then retries). */
export async function getSingAlongList(): Promise<SingAlongList | null> {
  try {
    const res = await fetch(`${BACKEND}/sing-along/songs`, { next: { revalidate: 60 } });
    return res.ok ? ((await res.json()) as SingAlongList) : null;
  } catch {
    return null;
  }
}
