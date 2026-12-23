'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { BookOpen, Download, Send } from 'lucide-react';
import { Button } from '@/components/ui';
import { fetcher } from '@/lib/swr';
import api, { getErrorMessage } from '@/lib/api';
import type { LibraryItem, LibraryFileTarget } from '@/types';
import { KindleWizard } from './KindleWizard';

/**
 * The signed-in member's permanent digital library (FR-021). Titles never expire and downloads
 * are unlimited; every download is an authenticated request (no shareable links).
 */
export function LibraryList({ items, heading = 'Digital Library' }: { items: LibraryItem[]; heading?: string }) {
  const [kindleTarget, setKindleTarget] = useState<LibraryFileTarget | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [error, setError] = useState('');

  const handleDownload = async (item: LibraryItem, file: { id: string; format: string }) => {
    setDownloading(file.id);
    setError('');
    try {
      const res = await api.get(`/digital-products/library/files/${file.id}/download`, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: res.headers['content-type'] ?? 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${item.productName}.${file.format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      // A blob error body is unreadable here; 429 is the one refusal worth explaining.
      const status = (err as { response?: { status?: number } })?.response?.status;
      setError(
        status === 429
          ? "You've reached today's download limit for this title. Please try again tomorrow."
          : status === 403
            ? 'You do not have access to this file.'
            : getErrorMessage(err) || 'Download failed. Please try again.',
      );
    } finally {
      setDownloading(null);
    }
  };

  return (
    <>
      <section className="bg-surface border border-border rounded-xl p-6 mb-6">
        <h2 className="font-semibold text-lg flex items-center gap-2 mb-4">
          <BookOpen className="w-5 h-5 text-accent" />
          {heading}
        </h2>
        <p className="text-xs text-foreground/50 mb-4">
          These are yours to keep — download them again or send them to your e-reader any time.
        </p>

        {error && <p role="alert" className="text-sm text-red-500 mb-3">{error}</p>}

        <div className="space-y-6">
          {items.map((item) => (
            <div key={item.entitlementId}>
              <p className="font-medium text-sm mb-2">{item.productName}</p>
              <div className="space-y-2 pl-2">
                {item.files.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-foreground/3"
                  >
                    <span className="text-xs font-mono font-semibold uppercase tracking-wider text-foreground/60 bg-foreground/10 px-2 py-0.5 rounded">
                      {f.format}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDownload(item, f)}
                        isLoading={downloading === f.id}
                      >
                        <Download className="w-3 h-3 mr-1" />
                        Download
                      </Button>
                      {(f.format === 'epub' || f.format === 'pdf') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setKindleTarget({ fileId: f.id, format: f.format, productName: item.productName })}
                          title={f.format === 'pdf' ? 'PDF files are supported by Kindle but display as fixed-layout documents. EPUB is recommended for the best reading experience.' : undefined}
                        >
                          <Send className="w-3 h-3 mr-1" />
                          Kindle
                          {f.format === 'pdf' && (
                            <span className="ml-1 text-[10px] text-orange-400 font-normal">(PDF)</span>
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {kindleTarget && <KindleWizard download={kindleTarget} onClose={() => setKindleTarget(null)} />}
    </>
  );
}

export function DigitalLibraryPanel() {
  const { data: items, isLoading } = useSWR<LibraryItem[]>('/digital-products/library', fetcher);
  if (isLoading || !items || items.length === 0) return null;
  return <LibraryList items={items} />;
}
