/** Each field changed since the mark, before and now, and why: recorded as an amendment. */
import {toast} from 'sonner';

import {ChangeList} from '@/components/protocol/ChangeList';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolVersion} from '@/hooks/protocol/useProtocolVersions';
import {t} from '@/lib/copy';
import {diffDocuments} from '@/lib/protocol/changes';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {REASON_LIMIT} from '@/lib/protocol/rules';
import {cn} from '@/lib/utils';

interface AmendFormProps {
  doc: ProtocolDocumentApi;
  onClose: () => void;
  unsaved: boolean;
  /** Held by the caller: it outlives the form when a field to choose closes the dialog. */
  reason: string;
  onReasonChange: (reason: string) => void;
}

function AmendForm({doc, onClose, unsaved, reason, onReasonChange}: AmendFormProps) {
  const {read} = doc.ledger;
  const final = read.marks?.final;
  const before = useProtocolVersion(doc.projectId, final?.version ?? null);
  // Which fields count is the server's to say; the two texts only word them.
  const changes =
    final && before.data
      ? diffDocuments(before.data.document, read.document).filter((change) => final.changed.includes(change.key))
      : null;
  // An older tab may not know a field the server counts: nobody records what the page cannot show.
  const complete = changes !== null && final!.changed.every((key) => changes.some((change) => change.key === key));

  // Counted in code points, as the server counts it. What was typed or pasted is never cut.
  const length = [...reason].length;
  const tooLong = length > REASON_LIMIT;

  const record = async () => {
    // Nobody records what they have not seen.
    if (!complete || tooLong) return;
    // What this list is drawn from: a read that lands meanwhile makes the server refuse.
    const outcome = await doc.mark(
      {kind: 'amendment', reason: reason.trim() ? reason : null},
      {base: read.base_version, last: read.marks?.last ?? null},
    );
    if (outcome !== 'marked') return;
    toast.success(t('protocolFinal', 'amendDone'));
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('protocolFinal', 'amendTitle')}</DialogTitle>
        <DialogDescription>{t('protocolFinal', 'amendFixed')}</DialogDescription>
      </DialogHeader>
      {/* In a short window (a phone on its side) the list and the reason scroll as one: there is no room
          for a list that scrolls above a reason that stays. */}
      <div className="flex min-h-0 flex-auto flex-col [@media(max-height:500px)]:block [@media(max-height:500px)]:overflow-y-auto [@media(max-height:500px)]:has-[>[role=region]:focus-visible]:ring-2 [@media(max-height:500px)]:has-[>[role=region]:focus-visible]:ring-inset [@media(max-height:500px)]:has-[>[role=region]:focus-visible]:ring-ring">
        {/* First in the dialog, so it opens on what is being recorded, and a keyboard scrolls it: this
            box, or in a short window its parent, which then draws the ring. */}
        <DialogBody
          role="region"
          aria-label={t('protocolFinal', 'changesSinceLabel')}
          tabIndex={0}
          className="space-y-4 text-[13px] outline-hidden first-of-type:pt-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(max-height:500px)]:focus-visible:ring-0">
          {unsaved && <p className="text-foreground">{t('protocolFinal', 'unsaved')}</p>}
          {read.screening_began_at !== null && <p className="text-foreground">{t('protocolFinal', 'begunNow')}</p>}
          <p className="text-muted-foreground">
            {fillCopy(t('protocolFinal', 'amendLead'), {
              since: fillCopy(t('protocol', 'versionNumber'), {n: String(final?.version ?? '')}),
            })}
          </p>
          {changes && !complete && (
            <p role="alert" className="text-destructive">
              {t('protocolFinal', 'incomplete')}
            </p>
          )}
          {changes ? (
            changes.length > 0 && <ChangeList changes={changes} labels={read.labels} label={t('protocolFinal', 'changesSinceLabel')} />
          ) : before.isError ? (
            <div className="space-y-2">
              <p role="alert" className="text-destructive">
                {t('protocolFinal', 'compareFailed')}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void before.refetch()}>
                {t('protocol', 'versionsRetry')}
              </Button>
            </div>
          ) : (
            <div role="status" className="space-y-2">
              <span className="sr-only">{t('protocol', 'versionLoading')}</span>
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
        </DialogBody>
        {/* It stays in view however long the list is. */}
        <div className="shrink-0 space-y-1.5 px-5 pt-3">
          <Label htmlFor="protocol-amend-reason">{t('protocolFinal', 'reason')}</Label>
          <Textarea
            grip={false}
            id="protocol-amend-reason"
            size="sm"
            // Low enough to leave the list and the footer in the sheet of a phone.
            className="max-h-24 [@media(max-height:500px)]:max-h-14"
            aria-describedby="protocol-amend-reason-hint"
            aria-invalid={tooLong || undefined}
            value={reason}
            onChange={(event) => onReasonChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void record();
              }
            }}
          />
          <div className="flex items-start justify-between gap-3 text-[11px] text-muted-foreground">
            {/* Two elements, so that the alert is a new one and is announced. */}
            {tooLong ? (
              <p key="long" id="protocol-amend-reason-hint" role="alert" className="text-destructive">
                {t('protocolFinal', 'reasonTooLong')}
              </p>
            ) : (
              <p key="optional" id="protocol-amend-reason-hint">
                {t('protocolFinal', 'reasonOptional')}
              </p>
            )}
            <p className={cn('shrink-0 tabular-nums', tooLong && 'text-destructive')}>
              {fillCopy(t('protocol', 'previewCounter'), {n: length, max: REASON_LIMIT})}
            </p>
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t('common', 'cancel')}
        </Button>
        {/* `aria-disabled` keeps the focus here while it saves; a second press is answered `busy`. */}
        <Button type="button" size="sm" disabled={!complete || tooLong} aria-disabled={doc.saving || undefined} onClick={() => void record()}>
          {t('protocolFinal', 'amendButton')}
        </Button>
      </DialogFooter>
    </>
  );
}

interface AmendDialogProps extends AmendFormProps {
  open: boolean;
  onCloseAutoFocus: (event: Event) => void;
}

export function AmendDialog({open, onCloseAutoFocus, ...form}: AmendDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && form.onClose()}>
      <DialogContent size="md" keepsText={form.doc.saving} onCloseAutoFocus={onCloseAutoFocus}>
        {open && <AmendForm {...form} />}
      </DialogContent>
    </Dialog>
  );
}
