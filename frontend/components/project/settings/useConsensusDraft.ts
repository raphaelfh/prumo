/** The consensus rule being chosen, for the project or for one form, until it is saved. Leaving it asks. */
import {useState} from 'react';
import {toast} from 'sonner';

import {useSettingsGuard} from '@/hooks/useSettingsGuard';
import {t} from '@/lib/copy';
import {failureText} from '@/lib/error-utils';
import type {HitlConfigPayload, HitlConfigRead} from '@/services/hitlConfigService';

const SYSTEM_DEFAULT: HitlConfigPayload = {reviewer_count: 1, consensus_rule: 'unanimous', arbitrator_id: null};

const choiceOf = (stored: HitlConfigRead | undefined): HitlConfigPayload =>
  stored
    ? {
        reviewer_count: stored.reviewer_count,
        consensus_rule: stored.consensus_rule,
        arbitrator_id: stored.arbitrator_id,
      }
    : SYSTEM_DEFAULT;

export function useConsensusDraft(
  stored: HitlConfigRead | undefined,
  store: (draft: HitlConfigPayload) => Promise<unknown>,
  savedText: string,
) {
  const [draft, setDraft] = useState(() => choiceOf(stored));
  // What is stored was read again or changed: it takes the draft's place, adjusted during render.
  const [seen, setSeen] = useState(stored);
  if (stored !== seen) {
    setSeen(stored);
    if (stored) setDraft(choiceOf(stored));
  }

  const isIncomplete = draft.consensus_rule === 'arbitrator' && !draft.arbitrator_id;
  const now = choiceOf(stored);
  const isUnsaved =
    stored !== undefined && (draft.consensus_rule !== now.consensus_rule || draft.arbitrator_id !== now.arbitrator_id);

  const save = () =>
    store(draft).then(
      () => {
        toast.success(savedText);
        return 'saved' as const;
      },
      (error: Error) => {
        toast.error(failureText(t('consensus', 'saveError'), error));
        return 'failed' as const;
      },
    );
  useSettingsGuard(isUnsaved, isIncomplete ? undefined : save);

  return {draft, setDraft, isIncomplete, save};
}
