/** What the mark will cover, said before it is made. */
import {ChevronRight} from 'lucide-react';
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {firstBlank} from '@/lib/protocol/blanks';
import {
  fieldLabel,
  isFieldKey,
  isToRegister,
  readValue,
  type ProtocolFieldKey,
  type ProtocolNeed,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

interface RowsProps {
  needs: ProtocolNeed[];
  read: ProtocolRead;
  onGoToField: (key: ProtocolFieldKey) => void;
}

function OpenFields({needs, read: {document, labels}, onGoToField}: RowsProps) {
  return (
    <ul className="space-y-1">
      {needs.map(({key}) => {
        if (!isFieldKey(key)) return null;
        return (
          <li key={key} className="flex items-center justify-between gap-3 [@media(pointer:coarse)]:min-h-11">
            <span className="min-w-0 break-words text-foreground">
              {fieldLabel(key, labels)}
              {firstBlank(readValue(document, key)) && (
                <span className="block text-xs text-muted-foreground">{t('protocolFinal', 'hasBlanks')}</span>
              )}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0"
              aria-label={`${t('protocolFinal', 'goToField')} ${fieldLabel(key, labels)}`}
              onClick={() => onGoToField(key)}>
              {t('protocolFinal', 'goToField')}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

interface MarkFinalDialogProps {
  doc: ProtocolDocumentApi;
  open: boolean;
  onClose: () => void;
  unsaved: boolean;
  onGoToField: (key: ProtocolFieldKey) => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function MarkFinalDialog({doc, open, onClose, unsaved, onGoToField, onCloseAutoFocus}: MarkFinalDialogProps) {
  const {read} = doc.ledger;
  // The saved text's, not `openNeeds`: an unsaved fill is not part of what is marked.
  const missing = read.needs.filter((need) => need.missing);
  const ofProtocol = missing.filter((need) => !isToRegister(need));
  const ofRegistration = missing.filter(isToRegister);

  const mark = async () => {
    // What this dialog is drawn from: a read that lands meanwhile makes the server refuse.
    const outcome = await doc.mark({kind: 'final'}, {base: read.base_version, last: read.marks?.last ?? null});
    if (outcome === 'marked') toast.success(t('protocolFinal', 'marked'));
    if (outcome === 'marked' || outcome === 'refused') onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('protocolFinal', 'markTitle')}</DialogTitle>
          <DialogDescription>{t('protocolFinal', 'keepEditing')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-[13px]">
          {unsaved && <p className="text-foreground">{t('protocolFinal', 'unsaved')}</p>}
          {read.screening_began_at !== null && <p className="text-foreground">{t('protocolFinal', 'begunNow')}</p>}
          <div className="space-y-1.5">
            <h3 className="font-semibold text-foreground">{t('protocolFinal', 'openTitle')}</h3>
            {ofProtocol.length === 0 ? (
              <p className="text-muted-foreground">{t('protocolFinal', 'nothingOpen')}</p>
            ) : (
              <OpenFields needs={ofProtocol} read={read} onGoToField={onGoToField} />
            )}
          </div>
          {ofRegistration.length > 0 && (
            <Collapsible className="space-y-1.5">
              <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-lg text-left text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11">
                <ChevronRight className="h-3.5 w-3.5 shrink-0 group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
                {fillCopy(t('protocolFinal', 'registration'), {n: ofRegistration.length})}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <OpenFields needs={ofRegistration} read={read} onGoToField={onGoToField} />
              </CollapsibleContent>
            </Collapsible>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('common', 'cancel')}
          </Button>
          {/* `aria-disabled` keeps the focus here; a second press is answered `busy` and sends nothing. */}
          <Button type="button" size="sm" aria-disabled={doc.saving} onClick={() => void mark()}>
            {ofProtocol.length > 0
              ? fillCopy(t('protocolFinal', 'markOpen'), {n: ofProtocol.length})
              : t('protocolFinal', 'markButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
