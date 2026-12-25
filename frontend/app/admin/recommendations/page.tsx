import type { Metadata } from 'next';
import { RecommendationsAdminClient } from './RecommendationsAdminClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Recommendations',
};

export default function RecommendationsAdminPage() {
  return <RecommendationsAdminClient />;
}
