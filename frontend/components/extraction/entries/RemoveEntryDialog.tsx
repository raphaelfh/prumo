/**
 * Asks before removing one entry of a repeating section. The removal takes its
 * sub-sections and answers along and cannot be undone, so it always asks.
 */
import {useState} from 'react';

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

export interface RemoveEntryDialogProps {
  open: boolean;
  entryName: string;
  /** The section's word for one entry. */
  entryLabel: string;
  /** How many answers of this person go with it. */
  ownAnswers: number;
  /** Whether a colleague's answers may go with it: a manager's removal. */
  othersToo: boolean;
  /** Resolves to the sentence to show when it was refused. */
  onConfirm: () => Promise<string | null>;
  onCancel: () => void;
}

export function RemoveEntryDialog({open, entryName, entryLabel, ownAnswers, othersToo, onConfirm, onCancel}: RemoveEntryDialogProps) {
  const [removing, setRemoving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const close = () => {
    setRefused(null);
    onCancel();
  };
  const confirm = async () => {
    setRemoving(true);
    setRefused(await onConfirm());
    setRemoving(false);
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !removing && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('extraction', 'removeEntryTitle').replace('{{name}}', entryName)}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('extraction', 'removeEntryDesc').replace('{{noun}}', entryLabel)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {(ownAnswers > 0 || othersToo || refused) && (
          <AlertDialogBody className="space-y-2 text-sm">
            {ownAnswers > 0 && (
              <p>
                {ownAnswers === 1
                  ? t('extraction', 'removeEntryOwnAnswer')
                  : t('extraction', 'removeEntryOwnAnswers').replace('{{n}}', String(ownAnswers))}
              </p>
            )}
            {othersToo && <p>{t('extraction', 'removeEntryOthers')}</p>}
            {refused && <p role="alert" className="text-destructive">{refused}</p>}
          </AlertDialogBody>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>{t('common', 'cancel')}</AlertDialogCancel>
          <Button size="sm" variant="destructive" disabled={removing} onClick={() => void confirm()}>
            {removing
              ? t('extraction', 'removeEntryRemoving')
              : t('extraction', 'removeEntryConfirm').replace('{{noun}}', entryLabel)}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
