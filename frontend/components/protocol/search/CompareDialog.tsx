/** The protocol's search text and the query of the strategy, one under the other. */
import {useId} from 'react';

import {Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';

interface CompareDialogProps {
  open: boolean;
  inProtocol: string;
  inSearch: string;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function CompareDialog({open, inProtocol, inSearch, onClose, onCloseAutoFocus}: CompareDialogProps) {
  const id = useId();
  const texts = [
    {name: 'protocol', label: t('protocolSearch', 'inProtocol'), text: inProtocol},
    {name: 'search', label: t('protocolSearch', 'inSearch'), text: inSearch},
  ];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="md" aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('protocolSearch', 'compareTitle')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3 text-[13px]">
          {texts.map(({name, label, text}) => (
            <div key={name} className="grid gap-2">
              <Label htmlFor={`${id}-${name}`}>{label}</Label>
              <Textarea id={`${id}-${name}`} size="sm" readOnly value={text} />
            </div>
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
