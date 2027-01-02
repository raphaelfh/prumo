/**
 * Says to the other tabs that a person chose to sign out. Supabase tells them only that the session is
 * gone, in the same words as for one that ended by itself. The mark holds no more than that it happened.
 */
const KEY = 'prumo:signed-out';

export const markSignOut = (): void => localStorage.setItem(KEY, '1');
export const forgetSignOut = (): void => localStorage.removeItem(KEY);
export const isSignOutChosen = (): boolean => localStorage.getItem(KEY) !== null;

/** Calls `heard` when another tab sets the mark. Returns what ends it. */
export function onSignOutChosen(heard: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === KEY && event.newValue !== null) heard();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}
