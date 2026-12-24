'use client';

import { useState } from 'react';
import { CheckCircle } from 'lucide-react';
import { Button } from '@/components/ui';
import api from '@/lib/api';

/**
 * The emailed "did it arrive?" link lands here. Opening the page (GET) records nothing — mail
 * scanners and link previews do that — only pressing a button below POSTs the answer.
 */
export function ConfirmDeliveryForm({
  token,
  productName,
  readerLabel,
}: {
  token: string;
  productName: string;
  readerLabel: string;
}) {
  const [state, setState] = useState<'ask' | 'saving' | 'yes' | 'no' | 'gone' | 'error'>('ask');

  const answer = async (a: 'yes' | 'no') => {
    setState('saving');
    try {
      await api.post(`/digital-products/device-link-confirmations/${encodeURIComponent(token)}/answer`, {
        answer: a,
      });
      setState(a);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      setState(status === 410 ? 'gone' : 'error');
    }
  };

  if (state === 'yes' || state === 'no') {
    return (
      <div role="status" className="text-center">
        <CheckCircle className="w-10 h-10 text-green-500 mx-auto mb-3" />
        <p className="font-medium mb-1">Thank you!</p>
        <p className="text-foreground/70 text-sm">
          {state === 'yes'
            ? 'Glad it worked — this helps other readers.'
            : 'Sorry it didn’t work. We’ve noted it; the USB or cloud steps in your library’s guide should still work.'}
        </p>
      </div>
    );
  }
  if (state === 'gone') {
    return (
      <p role="alert" className="text-center text-foreground/70">
        This question was already answered or has expired. Thank you!
      </p>
    );
  }

  return (
    <div className="text-center">
      <p className="text-foreground/70 mb-6">
        Did <span className="font-medium text-foreground">{productName}</span> arrive and open on your {readerLabel}?
      </p>
      {state === 'error' && (
        <p role="alert" className="text-sm text-red-500 mb-3">
          Could not save your answer. Please try again.
        </p>
      )}
      <div className="flex gap-3 justify-center">
        <Button onClick={() => answer('yes')} disabled={state === 'saving'}>
          Yes, it worked
        </Button>
        <Button variant="outline" onClick={() => answer('no')} disabled={state === 'saving'}>
          No
        </Button>
      </div>
    </div>
  );
}
