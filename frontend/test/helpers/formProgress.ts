import type { FormProgress } from '@/lib/extraction/progress';

/** The progress of a form whose counted questions are all required. */
export const progressOf = (completed: number, total: number): FormProgress => ({
  completed,
  total,
  percentage: total > 0 ? Math.round((completed / total) * 100) : 0,
  requiredTotal: total,
  requiredLeft: total - completed,
});
