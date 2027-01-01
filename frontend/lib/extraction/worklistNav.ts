/** The next article of the list, after the open one and then from the top, that still waits for this person; null when none does. */
export function nextArticleToDo<T extends { id: string }>(
  articles: readonly T[], currentId: string, waits: (articleId: string) => boolean,
): T | null {
  const at = articles.findIndex((a) => a.id === currentId);
  const inOrder = [...articles.slice(at + 1), ...articles.slice(0, Math.max(at, 0))];
  return inOrder.find((a) => waits(a.id)) ?? null;
}
