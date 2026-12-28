import { useEffect, useRef } from 'react';
import { pushOverlay } from '@/lib/overlayStack';

/** Registers the component as an open overlay while `open`; Escape then closes it through the shared handler. */
export function useOverlay(open: boolean, close: () => void) {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!open) return;
    return pushOverlay(() => ref.current());
  }, [open]);
}
