/**
 * ExternalSelectionSheet: the reports chosen outside prumo, with where and
 * when. Every member reads it; a manager also sees which reports an internal
 * screening exclusion keeps out of the scope and can remove selections (that
 * is how an overlap is resolved). A removal asks for a confirm, like the
 * Articles list's other destructive actions.
 */

import {useState} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle} from '@/components/ui/sheet';
import {useRemoveExternalSelection} from '@/hooks/screening/useExternalSelection';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import type {ExternalSelectionRead} from '@/services/externalSelectionService';

interface ExternalSelectionSheetProps {
  projectId: string;
  isManager: boolean;
  data: ExternalSelectionRead;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ExternalSelectionSheet({projectId, isManager, data, open, onOpenChange}: ExternalSelectionSheetProps) {
  const remove = useRemoveExternalSelection(projectId);
  // The ids a pending confirm would remove: one row's, or all of them.
  const [confirming, setConfirming] = useState<string[] | null>(null);

  const removing = remove.isPending ? remove.variables : [];
  const failed = remove.isError ? remove.variables : [];
  const removeFailedForAll = failed.length > 1;
  const confirmAll = (confirming?.length ?? 0) > 1;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right">
          <SheetHeader>
            <SheetTitle>{t('external', 'sheetTitle')}</SheetTitle>
            <SheetDescription>{t('external', 'sheetDescription')}</SheetDescription>
          </SheetHeader>
          {isManager && data.items.length > 0 && (
            <div className="px-4 pb-2">
              <Button
                size="sm"
                variant="outline"
                disabled={remove.isPending}
                onClick={() => setConfirming(data.items.map((i) => i.article_id))}
              >
                {t('external', 'removeAll')}
              </Button>
            </div>
          )}
          {removeFailedForAll && (
            <p role="alert" className="px-4 pb-2 text-sm text-destructive">
              {t('external', 'removeAllError')}
            </p>
          )}
          {data.items.length === 0 ? (
            <p className="px-4 text-sm text-muted-foreground">{t('external', 'sheetEmpty')}</p>
          ) : (
            <ul className="flex-1 divide-y divide-border/40 overflow-auto px-4">
              {data.items.map((item) => {
                const title = item.title ?? t('runs', 'untitledArticle');
                const busy = removing.includes(item.article_id);
                return (
                  <li key={item.article_id} className="space-y-1 py-3 text-sm">
                    <p className="font-medium">{title}</p>
                    <p className="text-muted-foreground">
                      {t('external', 'sourceLine').replace('{{source}}', item.source)}
                    </p>
                    <p className="text-muted-foreground">
                      {t('external', 'selectedLine').replace(
                        '{{date}}',
                        item.selected_on ? formatCalendarDate(item.selected_on) : t('external', 'dateUnknown'),
                      )}
                    </p>
                    {item.note && <p className="text-muted-foreground">{item.note}</p>}
                    {item.overlap && (
                      <div className="space-y-1">
                        <Badge variant="outline">{t('external', 'overlapBadge')}</Badge>
                        <p className="text-muted-foreground">{t('external', 'overlapNote')}</p>
                      </div>
                    )}
                    {isManager && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={remove.isPending}
                        aria-label={
                          busy ? t('external', 'removing') : t('external', 'removeAria').replace('{{title}}', title)
                        }
                        onClick={() => setConfirming([item.article_id])}
                      >
                        {busy ? t('external', 'removing') : t('external', 'remove')}
                      </Button>
                    )}
                    {failed.length === 1 && failed[0] === item.article_id && (
                      <p role="alert" className="text-destructive">
                        {t('external', 'removeError')}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirming !== null} onOpenChange={(next) => !next && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAll
                ? t('external', 'confirmRemoveAllTitle').replace('{{n}}', String(confirming?.length))
                : t('external', 'confirmRemoveTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAll ? t('external', 'confirmRemoveAllBody') : t('external', 'confirmRemoveBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => confirming && remove.mutate(confirming)}>
              {confirmAll ? t('external', 'removeAll') : t('external', 'remove')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
