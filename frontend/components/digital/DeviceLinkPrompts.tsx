'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { Button } from '@/components/ui';
import api, { getErrorMessage } from '@/lib/api';
import { fetcher } from '@/lib/swr';
import { DEVICE_LINK_STATUS_URL } from './ReaderPicker';

interface Prompt {
  id: string;
  readerId: string;
  readerLabel: string;
  productName: string;
  format: string;
}

const PROMPTS_URL = '/digital-products/library/device-link-prompts';

/**
 * FR-021: "Did the file arrive and open?" for device links the member used on a reader whose
 * device-link route is not verified yet. Authenticated, so the server knows it is the member's own
 * consumed link; each prompt can be answered once.
 */
export function DeviceLinkPrompts() {
  // The link is used on another device, so re-check whenever the member comes back to this tab.
  const { data, mutate } = useSWR<{ data: Prompt[] }>(PROMPTS_URL, fetcher, { revalidateOnFocus: true });
  const { mutate: refreshStatus } = useSWR(DEVICE_LINK_STATUS_URL, fetcher);
  const [busy, setBusy] = useState<string | null>(null);
  const [thanks, setThanks] = useState('');
  const [error, setError] = useState('');

  const prompts = data?.data ?? [];
  if (prompts.length === 0 && !thanks) return null;

  const answer = async (p: Prompt, a: 'yes' | 'no') => {
    setBusy(p.id);
    setError('');
    try {
      await api.post(`${PROMPTS_URL}/${p.id}/answer`, { answer: a });
      setThanks(
        a === 'yes'
          ? 'Thanks — glad it worked!'
          : 'Thanks for letting us know. Try the USB or cloud steps in the guide for your reader instead.',
      );
      await mutate();
      void refreshStatus();
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 404 || status === 410) {
        await mutate(); // already answered or expired — drop it
      } else {
        setError(getErrorMessage(err) || 'Could not save your answer. Please try again.');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mb-4 space-y-2" data-testid="device-link-prompts">
      {thanks && (
        <p role="status" className="text-sm text-foreground/70">
          {thanks}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      {prompts.map((p) => (
        <div key={p.id} className="rounded-lg border border-accent/30 bg-accent/5 p-3 text-sm">
          <p className="mb-2">
            Did <span className="font-medium">{p.productName}</span> arrive and open on your {p.readerLabel}?
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => answer(p, 'yes')} isLoading={busy === p.id}>
              Yes, it worked
            </Button>
            <Button size="sm" variant="outline" onClick={() => answer(p, 'no')} disabled={busy === p.id}>
              No
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
