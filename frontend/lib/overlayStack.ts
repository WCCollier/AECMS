/**
 * The overlays currently open on the Recommendations page (suggest form, import drawer, teaser and rating popovers,
 * and any confirm dialog). One Escape handler asks for the topmost to close (PRD 17, D21, 10.3 rule 1), so a single
 * keypress can never close an overlay and also clear the pin or leave Focus.
 */
interface Entry {
  close: () => void;
}
const stack: Entry[] = [];

/** Registers an open overlay; returns the unregister function. */
export function pushOverlay(close: () => void): () => void {
  const entry: Entry = { close };
  stack.push(entry);
  return () => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

export const hasOpenOverlay = () => stack.length > 0;

/** Closes the topmost overlay only. Returns false when none is open. */
export function closeTopOverlay(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}
