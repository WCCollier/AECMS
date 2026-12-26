import type { Metadata } from 'next';
import { SingAlongAdminClient } from './SingAlongAdminClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Sing-Along',
};

export default function SingAlongAdminPage() {
  return <SingAlongAdminClient />;
}
