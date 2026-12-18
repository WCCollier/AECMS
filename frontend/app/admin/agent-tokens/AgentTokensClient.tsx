'use client';

import adminApi from '@/lib/adminApi';
import { AgentTokenManager } from '@/components/agent/AgentTokenManager';

export default function AgentTokensClient() {
  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-bold text-neutral-100 mb-1">Bot access</h1>
      <p className="text-sm text-neutral-400 mb-6">Backstage connection for your bot (MCP). Drafts only.</p>
      <AgentTokenManager client={adminApi} endpoint="backstage" stepUp="totp" dark />
    </div>
  );
}
