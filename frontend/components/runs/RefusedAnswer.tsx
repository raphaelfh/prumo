/**
 * An answer of the caller's that was typed and never stored, where the article
 * takes none any more: shown beside the stored answer of its question, so the
 * text can still be read and copied and nobody takes it for the answer.
 */
import { createContext, useContext, type ReactNode } from 'react';

import { t } from '@/lib/copy';
import { answerText } from '@/lib/runs/answerText';
import { coordKey } from '@/lib/runs/coord';

type RefusedAnswers = Readonly<Record<string, unknown>>;

const NONE: RefusedAnswers = {};
const RefusedAnswersCtx = createContext<RefusedAnswers>(NONE);

/** `value`: the refused answers by `coordKey` (`useRunValues`). */
export function RefusedAnswersProvider({ value, children }: { value: RefusedAnswers; children: ReactNode }) {
  return <RefusedAnswersCtx.Provider value={value}>{children}</RefusedAnswersCtx.Provider>;
}

export const useRefusedAnswers = (): RefusedAnswers => useContext(RefusedAnswersCtx);

/** The line under one question; silent when nothing typed there was refused. */
export function RefusedAnswer({ instanceId, field }: {
  instanceId: string;
  field: { id: string; allowed_values?: unknown };
}) {
  const refused = useRefusedAnswers();
  const key = coordKey(instanceId, field.id);
  if (!(key in refused)) return null;
  return (
    <p className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-xs text-destructive">
      {t('consensus', 'answerRefused').replace('{{value}}', () => answerText(refused[key], field) ?? t('shared', 'compareNoValue'))}
    </p>
  );
}
