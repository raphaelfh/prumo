/**
 * The last suggested line this browser saw, per person and project, so that a line that moved by itself
 * is said once.
 */
const lineKey = (userId: string, projectId: string) => `prumo:ai-line:${userId}:${projectId}`;

/** Null on a first visit, or where nothing usable is stored. */
export function lastSuggestedLine(userId: string, projectId: string): number | null {
  try {
    const stored = localStorage.getItem(lineKey(userId, projectId)) ?? '';
    return /^\d{1,3}$/.test(stored) && Number(stored) <= 100 ? Number(stored) : null;
  } catch {
    return null;
  }
}

/** `null`: none is suggested, so the next one is new and has not moved. */
export function rememberSuggestedLine(userId: string, projectId: string, line: number | null): void {
  try {
    if (line === null) localStorage.removeItem(lineKey(userId, projectId));
    else localStorage.setItem(lineKey(userId, projectId), String(line));
  } catch {
    /* ignore */
  }
}
