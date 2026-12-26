/** What came of a draft, or that one runs: the two lines the page says about it. */
import {useEffect, useRef} from 'react';

import {LINE, OUTCOME_CLASS, skippedSentences} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {RUNNING_LINE_ID} from '@/hooks/protocol/headerFocus';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {OUTCOME, useDocumentReadFailed, useFocusHandOff} from '@/hooks/protocol/useProtocolDraft';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {fieldLabel, isFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import type {ProtocolDraft} from '@/services/protocolDraftService';

/** A draft that filled fields: how many, what it could not, and whether the page shows them yet. */
export function DoneLine({doc, draft, onCheckAgain}: {doc: ProtocolDocumentApi; draft: ProtocolDraft; onCheckAgain: () => void}) {
  const dirty = useProtocolFact(doc, isDirty);
  const unread = useDocumentReadFailed(doc.projectId);
  const goTo = useGoToField();
  const {version, labels} = doc.ledger.read;
  const drafted = draft.version ?? 0;
  // Saved over since, by me or anyone: the news is old.
  if ((version ?? 0) > drafted) return null;
  if ((version ?? 0) < drafted) {
    if (dirty) {
      return (
        <p role="status" {...OUTCOME} className={`${LINE} ${OUTCOME_CLASS}`}>
          {t('protocolStart', 'noticePending')}
        </p>
      );
    }
    // With nothing edited the page is about to read it, unless that read failed.
    if (!unread) return null;
    return (
      <div role="status" className={LINE}>
        <p {...OUTCOME} className={OUTCOME_CLASS}>
          {t('protocolStart', 'draftUnread')}
        </p>
        <Button size="sm" variant="outline" onClick={onCheckAgain}>
          {t('protocolStart', 'draftCheckAgain')}
        </Button>
      </div>
    );
  }
  const count = draft.filled.length;
  const kept = (draft.kept_fields ?? []).filter(isFieldKey);
  const sentences = [
    count === 1 ? t('protocolStart', 'noticeDoneOne') : fillCopy(t('protocolStart', 'noticeDone'), {n: count}),
    ...skippedSentences(draft, labels),
    draft.source === 'protocol' ? t('protocolStart', 'noticeReviewStage') : '',
  ];
  const line = sentences.filter(Boolean).join(' ');
  if (kept.length === 0) {
    return (
      <p role="status" {...OUTCOME} className={`${LINE} ${OUTCOME_CLASS}`}>
        {line}
      </p>
    );
  }
  return (
    <div className="border-b border-border/40 px-4 py-2 text-[13px]">
      <p role="status" {...OUTCOME} className={OUTCOME_CLASS}>
        {line}
      </p>
      {/* Many fields are taller than a phone: they scroll here, and the document stays in reach. */}
      <ul className="max-h-[30vh] space-y-1 overflow-y-auto pt-1.5 [@media(pointer:coarse)]:space-y-2">
        {kept.map((key) => (
          <li key={key} className="flex flex-wrap items-baseline gap-x-2">
            <Button variant="link" size="sm" className="-ml-2.5 [@media(pointer:coarse)]:-ml-3.5" onClick={() => goTo(key)}>
              {fieldLabel(key, labels)}
            </Button>
            <span className="text-muted-foreground">{t('protocolAgain', 'kept')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface RunningProps {
  /** The draft that runs; none while a finished one is still being read. */
  draft: ProtocolDraft | null | undefined;
  checkFailed: boolean;
  takeFocus: boolean;
  onFocused: () => void;
}

/** What runs: a suggestion, a redraw, or a draft that leaves what the person fills in. */
function runningSentence(draft: ProtocolDraft | null | undefined): string {
  if (draft?.kind === 'suggest') return t('protocolAgain', 'runningSuggest');
  if (draft?.replaces) return t('protocolAgain', 'runningRedraw');
  return t('protocolStart', 'noticeRunning');
}

export function RunningLine({draft, checkFailed, takeFocus, onFocused}: RunningProps) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    // Only from a control that went away with the press: a person who went on to a field stays there.
    if (document.activeElement === document.body) line.current?.focus();
    onFocused();
  }, [takeFocus]);
  useFocusHandOff(line);
  return (
    <p ref={line} id={RUNNING_LINE_ID} tabIndex={-1} role="status" className={`${LINE} ${OUTCOME_CLASS}`}>
      {runningSentence(draft)}
      {checkFailed && <span>{t('protocolStart', 'noticeRetrying')}</span>}
    </p>
  );
}
