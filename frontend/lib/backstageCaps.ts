'use client';

import { createContext, useContext } from 'react';

/** The signed-in backstage user's capability names, provided by the admin layout. */
export const BackstageCapsContext = createContext<string[] | null>(null);

/**
 * Returns a check for UI purposes only; the API enforces every capability.
 * Outside the admin layout the capabilities are unknown, so nothing is hidden.
 */
export function useHasCap(): (name: string) => boolean {
  const caps = useContext(BackstageCapsContext);
  return (name) => caps === null || caps.includes(name);
}
