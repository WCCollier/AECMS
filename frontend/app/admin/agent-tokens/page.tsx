import type { Metadata } from 'next';
import AgentTokensClient from './AgentTokensClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Bot access',
};

export default function AgentTokensPage() {
  return <AgentTokensClient />;
}
