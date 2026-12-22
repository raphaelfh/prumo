import {get, useFormState} from 'react-hook-form';

import {Button} from '@/components/ui/button';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {fieldLabel, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';

const ALL = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];

/** A flat line above the document, never a card: what the page must say before anything else. */
const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/40 px-4 py-2 text-[13px]';

/** What the page says above its body: a reader's note, a clash waiting for a choice, fields the server refused. */
export function ProtocolNotices({doc}: {doc: ProtocolDocumentApi}) {
  const {labels, can_edit: canEdit} = doc.ledger.read;
  const clashing = useProtocolFact(doc, (_edits, ledger) => ledger.clashes.length);
  const {errors} = useFormState({control: doc.form.control});
  const refused = ALL.filter((key) => (get(errors, key) as {type?: string} | undefined)?.type === 'server');

  return (
    <>
      {!canEdit && (
        <p role="status" className={`${LINE} text-muted-foreground`}>
          {t('protocol', 'readOnlyNote')}
        </p>
      )}
      {clashing > 0 && (
        <div role="alert" className={LINE}>
          <p className="min-w-0 flex-1 basis-56">
            {t('protocol', 'clashLead')}{' '}
            <strong>{doc.ledger.clashes.map(({key}) => fieldLabel(key as ProtocolFieldKey, labels)).join(', ')}</strong>
          </p>
          <Button size="sm" variant="ghost" disabled={doc.saving} onClick={() => void doc.loadLatest()}>
            {t('protocol', 'clashLoadLatest')}
          </Button>
          <Button size="sm" disabled={doc.saving} onClick={() => void doc.keepMine()}>
            {t('protocol', 'clashKeepMine')}
          </Button>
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
