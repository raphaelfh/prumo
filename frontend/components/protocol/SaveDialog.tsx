import {zodResolver} from '@hookform/resolvers/zod';
import {useState} from 'react';
import {useForm} from 'react-hook-form';
import {z} from 'zod';

import {ChangeList} from '@/components/protocol/ChangeList';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi, SaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {changesOf, removesExclusion} from '@/lib/protocol/changes';
import {applyEdits} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {editsIn} from '@/lib/protocol/ledger';
import {NOTE_LIMIT} from '@/lib/protocol/rules';

const noteSchema = z.object({
  note: z.string().max(NOTE_LIMIT, fillCopy(t('protocol', 'saveNoteLimit'), {n: NOTE_LIMIT})),
});
type NoteForm = z.infer<typeof noteSchema>;

interface SaveDialogProps {
  doc: ProtocolDocumentApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How the save ended, said as the dialog closes: the page decides where focus goes. */
  onOutcome?: (outcome: SaveOutcome) => void;
  /** Focus is coming back: the page may send it somewhere better than the Save button, which may be gone. */
  onCloseAutoFocus?: (event: Event) => void;
}

function SaveForm({doc, onOpenChange, onOutcome}: Omit<SaveDialogProps, 'open' | 'onCloseAutoFocus'>) {
  // What is listed is what a save would carry when the dialog opened, by the hook's own rule (clashes
  // and kept fields included); the page is behind a modal until it closes, and a newer read waits.
  const [{changes, notice}] = useState(() => {
    const {document, screening_began_at} = doc.ledger.read;
    const edits = editsIn(doc.form.getValues(), doc.ledger);
    return {
      changes: changesOf(edits, document),
      notice: screening_began_at !== null && removesExclusion(document, applyEdits(document, edits)),
    };
  });
  const canSave = changes.length > 0 && !doc.saving;
  const form = useForm<NoteForm>({resolver: zodResolver(noteSchema), defaultValues: {note: doc.note}});

  const submit = form.handleSubmit(async (values) => {
    if (!canSave) return;
    const outcome = await doc.save(values.note);
    // A clash or a refused field is shown by the page; a failure or a busy page keeps this open.
    if (outcome === 'saved' || outcome === 'clash' || outcome === 'invalid') {
      onOutcome?.(outcome);
      onOpenChange(false);
    }
  });
  const error = form.formState.errors.note?.message;

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-auto flex-col">
      <DialogHeader>
        <DialogTitle>{t('protocol', 'saveTitle')}</DialogTitle>
        <DialogDescription>{t('protocol', 'saveDescription')}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        {notice && <p className="text-[13px] text-muted-foreground">{t('protocol', 'exclusionNotice')}</p>}
        {changes.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">{t('protocol', 'saveNothing')}</p>
        ) : (
          <ChangeList changes={changes} labels={doc.ledger.read.labels} />
        )}
      </DialogBody>
      {/* The note stays in view however long the list is. */}
      <div className="shrink-0 space-y-1.5 px-5 pt-3">
        <Label htmlFor="protocol-save-note">
          {t('protocol', 'saveNoteLabel')}{' '}
          <span className="font-normal text-muted-foreground">({t('protocol', 'saveNoteOptional')})</span>
        </Label>
        <Textarea
          grip={false}
          id="protocol-save-note"
          size="sm"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'protocol-save-note-error' : undefined}
          {...form.register('note', {onChange: (event: {target: {value: string}}) => doc.setNote(event.target.value)})}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        {error && (
          <p id="protocol-save-note-error" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive sm:mr-auto"
          disabled={doc.saving}
          onClick={() => {
            doc.discard();
            onOpenChange(false);
          }}
        >
          {t('protocol', 'discardEdits')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {t('common', 'cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {t('common', 'save')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Save with a summary: what changed, an optional note, and the way out for edits nobody wants. */
export function SaveDialog({doc, open, onOpenChange, onOutcome, onCloseAutoFocus}: SaveDialogProps) {
  // The note lives in `doc` (one place): Cancel, X, Esc, a refused save or a failure never lose it.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" onCloseAutoFocus={onCloseAutoFocus}>
        {open && <SaveForm doc={doc} onOpenChange={onOpenChange} onOutcome={onOutcome} />}
      </DialogContent>
    </Dialog>
  );
}
