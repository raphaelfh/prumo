/**
 * What a reopened article had published, shown beside each question (finding
 * C1). It is nobody's answer: only a click on Keep records it, as the caller's
 * own. Nothing here is a peer's answer before publication — the value was
 * published, so showing it breaks no blind rule.
 */
import { createContext, useContext, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { useRunEditability } from '@/components/runs/RunEditabilityContext';
import { t } from '@/lib/copy';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { answerText } from '@/lib/runs/answerText';
import { coordKey, parseCoordKey, type Coord } from '@/lib/runs/coord';
import { stableStringify } from '@/lib/runs/valueEquality';

interface PublishedBeforeValue {
  /** The values published before the reopen, by `coordKey`. */
  before: Record<string, unknown>;
  /** The caller's form, by `coordKey`. */
  values: Record<string, unknown>;
  /** Records the named values as the caller's own answers. */
  keep: (coordinates: Coord[]) => unknown;
  busy: boolean;
}

const PublishedBeforeCtx = createContext<PublishedBeforeValue | null>(null);

export function PublishedBeforeProvider({ value, children }: { value: PublishedBeforeValue; children: ReactNode }) {
  return <PublishedBeforeCtx.Provider value={value}>{children}</PublishedBeforeCtx.Provider>;
}

/** What was published before the reopen, by `coordKey`; empty when nothing was. */
export const usePublishedBefore = (): Record<string, unknown> => useContext(PublishedBeforeCtx)?.before ?? {};

/** The line under one question. Silent when nothing was published, or the answer is the same. */
export function PublishedBefore({ instanceId, field }: {
  instanceId: string;
  field: { id: string; label: string; allowed_values?: unknown };
}) {
  const context = useContext(PublishedBeforeCtx);
  const { readOnly } = useRunEditability();
  const key = coordKey(instanceId, field.id);
  if (!context || !(key in context.before)) return null;
  const text = answerText(context.before[key], field);
  const answer = context.values[key];
  if (text === null || stableStringify(answer) === stableStringify(context.before[key])) return null;
  return (
    <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid={`published-before-${key}`}>
      <span className="min-w-0 break-words">{t('runs', 'publishedBefore').replace('{{value}}', text)}</span>
      {!readOnly && isValueEmpty(answer) && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="shrink-0"
          disabled={context.busy}
          aria-label={t('runs', 'publishedKeepLabel').replace('{{question}}', field.label)}
          onClick={() => context.keep([{ instanceId, fieldId: field.id }])}
        >
          {t('runs', 'publishedKeep')}
        </Button>
      )}
    </div>
  );
}

/** One click for every question still empty. Hidden when none is left. */
export function KeepAllPublished() {
  const context = useContext(PublishedBeforeCtx);
  const { readOnly } = useRunEditability();
  if (!context || readOnly) return null;
  const open = Object.keys(context.before).filter(
    (key) => isValueEmpty(context.values[key]) && !isValueEmpty(context.before[key]),
  );
  if (open.length === 0) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={context.busy}
      data-testid="keep-all-published"
      onClick={() => context.keep(open.map(parseCoordKey))}
    >
      {t('runs', 'publishedKeepAll').replace('{{count}}', String(open.length))}
    </Button>
  );
}
