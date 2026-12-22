import {get, useFormState} from 'react-hook-form';
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import {CLASH_FIRST_BUTTON_ID, focusVersionsControl} from '@/hooks/protocol/headerFocus';
import {firstErrorKey, useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isStarting, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {fieldLabel, PROTOCOL_FIELDS, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {clearStartText, useStartText} from '@/stores/protocolStartText';

const ALL = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
const QUESTION: ProtocolFieldKey = 'protocol_metadata.review_question';

/** A flat line above the document, never a card: what the page must say before anything else. */
const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/40 px-4 py-2 text-[13px]';

/** The two choices of a line, side by side and together however narrow the page is. */
const CHOICES = 'flex shrink-0 items-center gap-2';

/**
 * Text typed in the start box that is still waiting after the protocol stopped being empty (a
 * colleague or an agent wrote while the person typed). It goes into the review question, as an
 * unsaved edit, when that field is empty; otherwise it can be copied. Dismissing drops it.
 */
function KeptText({doc, text}: {doc: ProtocolDocumentApi; text: string}) {
  const goTo = useGoToField();
  const questionEmpty = useProtocolFact(doc, (edits, ledger) => {
    const value = QUESTION in edits ? edits[QUESTION] : readValue(ledger.read.document, QUESTION);
    return typeof value !== 'string' || value.trim() === '';
  });
  const drop = () => clearStartText(doc.projectId);
  // The line goes with its button: focus goes to the bar, not to the page's top.
  const dismiss = () => {
    drop();
    focusVersionsControl();
  };
  const put = () => {
    doc.form.setValue(QUESTION, text, {shouldValidate: true});
    drop();
    goTo(QUESTION);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('protocolStart', 'textCopied'));
    } catch {
      toast.error(t('protocolStart', 'textCopyFailed'));
    }
  };
  return (
    <div role="status" className={LINE}>
      <p className="min-w-0 flex-1 basis-56">{t('protocolStart', 'textKept')}</p>
      <div className={CHOICES}>
        {questionEmpty ? (
          <Button size="sm" onClick={put}>
            {t('protocolStart', 'textPut')}
          </Button>
        ) : (
          <Button size="sm" onClick={() => void copy()}>
            {t('protocolStart', 'textCopy')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={dismiss}>
          {t('protocolStart', 'textDismiss')}
        </Button>
      </div>
    </div>
  );
}

/** What the page says above its body: a reader's note, a clash waiting for a choice, fields the server refused. */
export function ProtocolNotices({doc}: {doc: ProtocolDocumentApi}) {
  const {labels, can_edit: canEdit} = doc.ledger.read;
  const clashing = useProtocolFact(doc, (_edits, ledger) => ledger.clashes.length);
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  const keptText = useStartText(doc.projectId);
  const goTo = useGoToField();
  const {errors} = useFormState({control: doc.form.control});
  const refused = ALL.filter((key) => (get(errors, key) as {type?: string} | undefined)?.type === 'server');

  const keepMine = async () => {
    const outcome = await doc.keepMine();
    // The button is gone with the banner: focus goes to the bar, not to the page's top.
    if (outcome === 'saved' || outcome === 'kept') focusVersionsControl();
    if (outcome !== 'invalid') return;
    // Nothing was stored: another field of the page is refused. Say so, and go to it.
    const broken = ALL.filter((key) => doc.form.getFieldState(key).error);
    toast.error(t('protocol', 'keepMineInvalid').replace('{{fields}}', broken.map((key) => fieldLabel(key, labels)).join(', ')));
    const first = firstErrorKey(doc);
    if (first) goTo(first);
  };

  const loadLatest = async () => {
    if (await doc.loadLatest()) focusVersionsControl();
  };

  return (
    <>
      {!canEdit && (
        <p role="status" className={`${LINE} text-muted-foreground`}>
          {t('protocol', 'readOnlyNote')}
        </p>
      )}
      {canEdit && !starting && keptText !== '' && <KeptText doc={doc} text={keptText} />}
      {clashing > 0 && (
        <div role="alert" className={LINE}>
          <p className="min-w-0 flex-1 basis-56">
            {t('protocol', 'clashLead')}{' '}
            <strong>{doc.ledger.clashes.map(({key}) => fieldLabel(key as ProtocolFieldKey, labels)).join(', ')}</strong>
          </p>
          <div className={CHOICES}>
            <Button id={CLASH_FIRST_BUTTON_ID} size="sm" variant="outline" disabled={doc.saving} onClick={() => void loadLatest()}>
              {t('protocol', 'clashLoadLatest')}
            </Button>
            <Button size="sm" variant="outline" disabled={doc.saving} onClick={() => void keepMine()}>
              {t('protocol', 'clashKeepMine')}
            </Button>
          </div>
        </div>
      )}
      {refused.length > 0 && (
        <p role="alert" className={LINE}>
          {t('protocol', 'refusedLead')} <strong>{refused.map((key) => fieldLabel(key, labels)).join(', ')}</strong>
        </p>
      )}
    </>
  );
}
