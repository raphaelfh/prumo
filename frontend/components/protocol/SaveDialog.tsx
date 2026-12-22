import {zodResolver} from '@hookform/resolvers/zod';
import {useState} from 'react';
import {useForm} from 'react-hook-form';
import {z} from 'zod';

import {ChangeList} from '@/components/protocol/ChangeList';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {diffDocuments, removesExclusion} from '@/lib/protocol/changes';

const NOTE_LIMIT = 500;

const noteSchema = z.object({
  note: z.string().max(NOTE_LIMIT, t('protocol', 'saveNoteLimit').replace('{{n}}', String(NOTE_LIMIT))),
});
type NoteForm = z.infer<typeof noteSchema>;

interface SaveDialogProps {
  doc: ProtocolDocumentApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function SaveForm({doc, onOpenChange}: Omit<SaveDialogProps, 'open'>) {
  // What is listed is what was asked when the dialog opened; the page is behind a modal until it closes.
  const [{changes, notice}] = useState(() => {
    const {document, screening_began_at} = doc.ledger.read;
    const values = doc.form.getValues();
    return {
      changes: diffDocuments(document, values),
      notice: screening_began_at !== null && removesExclusion(document, values),
    };
  });
  // A save the server refused kept its note: it is not typed twice.
  const form = useForm<NoteForm>({
    resolver: zodResolver(noteSchema),
    defaultValues: {note: doc.ledger.refused?.note ?? ''},
  });

  const submit = form.handleSubmit(async ({note}) => {
    const outcome = await doc.save(note);
    // A clash or a refused field is shown by the page; a failure or a busy page keeps this open.
    if (outcome === 'saved' || outcome === 'clash' || outcome === 'invalid') onOpenChange(false);
  });
  const error = form.formState.errors.note?.message;

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-1 flex-col">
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
          id="protocol-save-note"
          size="sm"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'protocol-save-note-error' : undefined}
          {...form.register('note')}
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
          className="sm:mr-auto"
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
        <Button type="submit" size="sm" disabled={doc.saving || changes.length === 0}>
          {t('common', 'save')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Save with a summary: what changed, an optional note, and the way out for edits nobody wants. */
export function SaveDialog({doc, open, onOpenChange}: SaveDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">{open && <SaveForm doc={doc} onOpenChange={onOpenChange} />}</DialogContent>
    </Dialog>
  );
}
