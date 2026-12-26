/** Another version was saved first, by somebody else or by the same person in another window: both queries, and the choice. Closing it chooses nothing. */
import {useId, useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import {toResult} from '@/lib/error-utils';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';

interface StrategyConflictDialogProps {
  conflict: NonNullable<StrategyDraft['conflict']>;
  open: boolean;
  onClose: () => void;
  onUseTheirs: () => void;
  onOpenAutoFocus: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function StrategyConflictDialog({
  conflict: {current, yourQueryText},
  open,
  onClose,
  onUseTheirs,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: StrategyConflictDialogProps) {
  const id = useId();
  const [copy, setCopy] = useState<'copyMine' | 'copied' | 'copyFailed'>('copyMine');

  const copyMine = () =>
    void toResult(() => navigator.clipboard.writeText(yourQueryText), 'StrategyConflictDialog.copyMine').then(
      (result) => setCopy(result.ok ? 'copied' : 'copyFailed'),
    );

  const queries = [
    {name: 'theirs', label: t('strategy', 'theirQuery'), text: current.query_text},
    {name: 'yours', label: t('strategy', 'yourQuery'), text: yourQueryText},
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('strategy', 'conflictTitle')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3 text-[13px]">
          <DialogDescription>
            {fill(t('strategy', 'conflictBody'), {
              name: current.updated_by_name ?? t('strategy', 'conflictSomeone'),
              date: formatLocalDate(current.updated_at),
            })}
          </DialogDescription>
          {current.query_text === yourQueryText && <p>{t('strategy', 'conflictSameQuery')}</p>}
          {queries.map(({name, label, text}) => (
            <div key={name} className="grid gap-2">
              <Label htmlFor={`${id}-${name}`}>{label}</Label>
              <Textarea id={`${id}-${name}`} size="sm" readOnly value={text} />
            </div>
          ))}
          {copy === 'copyFailed' && (
            <p role="alert" className="text-destructive">
              {t('strategy', 'copyFailed')}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={copyMine}>
            {copy === 'copied' ? t('strategy', 'copied') : t('strategy', 'copyMine')}
          </Button>
          <Button size="sm" onClick={onUseTheirs}>
            {t('strategy', 'useTheirs')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
