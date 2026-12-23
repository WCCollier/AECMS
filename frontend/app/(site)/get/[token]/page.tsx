import type { Metadata } from 'next';
import Link from 'next/link';

// Per-link, per-request page: never cached, never indexed, never leaks the token via Referer.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Get your file',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

interface LinkMeta {
  productName: string;
  format: string;
  expiresAt: string;
}

/**
 * Read-only lookup (GET): safe for scanners and previews — it never consumes the link.
 * The file is only released by the POST below.
 */
async function loadLink(token: string): Promise<LinkMeta | null> {
  const backendUrl = process.env.BACKEND_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${backendUrl}/digital-products/device-links/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as LinkMeta;
  } catch {
    return null;
  }
}

export default async function GetFilePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const meta = await loadLink(token);

  if (!meta) {
    return (
      <div className="container mx-auto px-4 py-16 max-w-md text-center">
        <h1 className="text-xl font-semibold mb-3">This link is no longer valid</h1>
        <p className="text-foreground/70 mb-6">
          It has expired or was already used. Sign in to your account and create a new one from your library.
        </p>
        <Link href="/account" className="underline">
          Go to my account
        </Link>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-16 max-w-md text-center">
      <h1 className="text-xl font-semibold mb-2">{meta.productName}</h1>
      <p className="text-foreground/70 mb-6">
        {meta.format.toUpperCase()} file · this link works once and expires{' '}
        {new Date(meta.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
      </p>
      {/* Plain HTML form: works in minimal e-reader browsers without fetch/blob support. */}
      <form method="post" action={`/api-proxy/digital-products/device-links/${encodeURIComponent(token)}/redeem`}>
        <button
          type="submit"
          className="px-6 py-3 rounded-lg bg-accent text-white font-medium"
        >
          Download to this device
        </button>
      </form>
    </div>
  );
}
