/** What the screen says besides the answers: the one live region of Screening (`Announcer`) hears it. */
const listeners = new Set<(text: string) => void>();

export function announce(text: string): void {
  listeners.forEach((listener) => listener(text));
}

export function onAnnounced(listener: (text: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
