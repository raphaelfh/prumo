import {useEffect, useRef} from 'react';

import {OUTCOME_CLASS} from '@/components/protocol/draftCopy';
import {OUTCOME} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import type {ProtocolDraftState} from '@/services/protocolDraftService';
import {useStartText} from '@/stores/protocolStartText';

interface Props {
  projectId: string;
  state: ProtocolDraftState | undefined;
  /** The person asked just now: what they clicked is gone, so focus comes here. */
  takeFocus: boolean;
  className: string;
}

/** The answer to a click whose text an earlier run had drafted, in a version the page has moved past. */
export function AlreadyDrafted({projectId, state, takeFocus, className}: Props) {
  // Only the answer to a start names a finished draft as `kept`. Over another text it is old news.
  const held = useStartText(projectId);
  const shown = state?.kept?.status === 'done' && held === '';
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (shown && takeFocus) line.current?.focus();
  }, [shown, takeFocus]);
  if (!shown) return null;
  return (
    <p ref={line} role="status" {...OUTCOME} className={`${className} ${OUTCOME_CLASS}`}>
      {t('protocolStart', 'draftAlready')}
    </p>
  );
}
