import type { Metadata } from 'next';
import Link from 'next/link';
import { ConfirmDeliveryForm } from '@/components/digital/ConfirmDeliveryForm';

// Per-link, per-request page: never cached, never indexed, never leaks the token via Referer.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Did it arrive?',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

interface ConfirmationMeta {
  productName: string;
  format: string;
  readerLabel: string;
  expiresAt: string;
}

/** Read-only lookup (GET): safe for mail scanners — it never records an answer. */
async function loadConfirmation(token: string): Promise<ConfirmationMeta | null> {
  const backendUrl = process.env.BACKEND_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${backendUrl}/digital-products/device-link-confirmations/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as ConfirmationMeta;
  } catch {
    return null;
  }
}

export default async function ConfirmDeliveryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const meta = await loadConfirmation(token);

  if (!meta) {
    return (
      <div className="container mx-auto px-4 py-16 max-w-md text-center">
        <h1 className="text-xl font-semibold mb-3">This question is closed</h1>
        <p className="text-foreground/70 mb-6">It was already answered or the link has expired. Thank you!</p>
        <Link href="/account" className="underline">
          Go to my account
        </Link>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-16 max-w-md">
      <h1 className="text-xl font-semibold mb-4 text-center">Did it arrive?</h1>
      <ConfirmDeliveryForm token={token} productName={meta.productName} readerLabel={meta.readerLabel} />
    </div>
  );
}
