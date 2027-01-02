/** What the protocol holds beside what a save from Search would write over it. Nothing is written before the choice. */
import {useEffect, useId, useRef, useState} from 'react';

import {ClashSides, Clamped} from '@/components/protocol/ChangeList';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {SaveQuestion} from '@/hooks/protocol/useSaveSearch';
import {t} from '@/lib/copy';
import {DATABASE_QUERIES, fieldLabel, listItems, readValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {writtenByStrategy, type Placement} from '@/lib/protocol/searchSave';
import type {StrategyRead} from '@/services/strategyService';

interface ReplaceDialogProps {
  doc: ProtocolDocumentApi;
  question: SaveQuestion | null;
  /** The strategy the question is about. */
  strategy: StrategyRead | null;
  visible: boolean;
  onAnswer: (placement: 'replace' | 'append') => void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function ReplaceDialog({doc, question, strategy, visible, onAnswer, onClose, onCloseAutoFocus}: ReplaceDialogProps) {
  // What it said stays in it while it fades out.
  const [shown, setShown] = useState<{question: SaveQuestion; strategy: StrategyRead} | null>(null);
  if (question && strategy && question !== shown?.question) setShown({question, strategy});
  const last = shown?.question;
  // Another question can take the place of one that still fades out, with the focus on the button that
  // answered it: Enter must not answer a question nobody has read. A dialog that opens starts on Cancel by itself.
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (question) cancel.current?.focus();
  }, [question]);

  return (
    // A dialog is not hidden with the view: it waits.
    <Dialog open={visible && question !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="md" aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('protocolSearch', last?.kind === 'typed' ? 'typedTitle' : 'clashTitle')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4 text-[13px]">
          {shown && rowsOf(shown.question).map(({key, stored}) => (
            <Row
              key={key}
              doc={doc}
              fieldKey={key}
              stored={stored}
              strategy={shown.strategy}
              placement={shown.question.kind === 'clash' ? shown.question.placement : undefined}
            />
          ))}
        </DialogBody>
        <DialogFooter>
          <Button ref={cancel} variant="outline" size="sm" onClick={onClose}>
            {t('common', 'cancel')}
          </Button>
          {last?.kind === 'typed' && last.canAppend && (
            <Button variant="outline" size="sm" onClick={() => onAnswer('append')}>
              {t('protocolSearch', 'keepAndAdd')}
            </Button>
          )}
          <Button size="sm" onClick={() => onAnswer('replace')}>
            {t('protocolSearch', 'replace')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The stored values the question names. */
function rowsOf(question: SaveQuestion): {key: ProtocolFieldKey; stored: FieldValue}[] {
  const clashes = question.kind === 'limits' ? [] : question.clashes;
  const limits = question.kind === 'clash' ? [] : question.limits;
  return [
    ...clashes.map(({key, current}) => ({key: key as ProtocolFieldKey, stored: current as FieldValue})),
    ...limits.map(({key, stored}) => ({key, stored})),
  ];
}

/** Never of the queries by database: they are no text (`ClashSides`). */
const textOf = (value: FieldValue): string => (Array.isArray(value) ? listItems(value).join(', ') : String(value ?? ''));

interface RowProps {
  doc: ProtocolDocumentApi;
  fieldKey: ProtocolFieldKey;
  stored: FieldValue;
  strategy: StrategyRead;
  /** Of a clash: what was chosen before for a text typed by hand. */
  placement: Placement | undefined;
}

/** The page cannot tell whether the newer text holds a query saved before: each says both cases. */
const whereItGoes = (placement: Placement) =>
  placement === null ? 'ifSavedThenAsk' : placement === 'replace' ? 'ifSavedElseReplace' : 'ifSavedElseAppend';

function Row({doc, fieldKey, stored, strategy, placement}: RowProps) {
  const id = useId();
  // As the page has it now: an edit can change while the question waits.
  // A fact is no object, so the value travels as its JSON.
  const fact = useProtocolFact(doc, (edits, {read}) => JSON.stringify(edits[fieldKey] ?? readValue(read.document, fieldKey)));
  const typed = JSON.parse(fact) as FieldValue;
  const names = {theirs: t('protocolSearch', 'now'), mine: t('protocolSearch', 'new')};
  return (
    <div role="group" aria-labelledby={id} className="space-y-1.5">
      <p id={id} className="font-medium text-foreground">
        {fieldLabel(fieldKey, doc.ledger.read.labels)}
      </p>
      {fieldKey === DATABASE_QUERIES ? (
        <ClashSides fieldKey={fieldKey} theirs={stored} mine={typed} names={names} columns="sm:grid-cols-2" />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          <Side name={names.theirs} text={textOf(stored)} />
          <Side name={names.mine} text={writtenByStrategy(strategy, fieldKey) ?? textOf(typed)} />
        </div>
      )}
      {fieldKey === 'search_strategy' && placement !== undefined && textOf(stored).trim() !== '' && (
        <p className="text-muted-foreground">{t('protocolSearch', whereItGoes(placement))}</p>
      )}
    </div>
  );
}

function Side({name, text}: {name: string; text: string}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="min-w-0 space-y-1 rounded-lg bg-muted px-3 py-2">
      <p id={id} className="text-muted-foreground">
        {name}
      </p>
      {text.trim() ? (
        <p className="whitespace-pre-wrap break-words text-foreground">
          <Clamped text={text} />
        </p>
      ) : (
        <p className="text-muted-foreground">{t('protocolSearch', 'empty')}</p>
      )}
    </div>
  );
}
