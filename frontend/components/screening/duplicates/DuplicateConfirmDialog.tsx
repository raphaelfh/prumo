/**
 * Asked by the server before an answer moves records that hold data: which records leave,
 * what they hold, and whether the kept one may leave the included list. Only those are listed,
 * so the button says how many go in all.
 */
import {AppDialog} from '@/components/patterns/AppDialog';
import {t} from '@/lib/copy';
import type {DuplicateConfirmNeeded} from '@/services/duplicateGroupsService';

type Copy = DuplicateConfirmNeeded['copies'][number];

const WORK = {
  extraction: 'confirmExtraction',
  full_text: 'confirmFullText',
  title_abstract: 'confirmTitleAbstract',
} as const;

function holds(copy: Copy): string {
  const text = [
    copy.work && t('duplicates', WORK[copy.work]),
    copy.selected && t('duplicates', 'confirmSelected'),
    copy.in_study && t('duplicates', 'confirmInStudy'),
  ]
    .filter(Boolean)
    .join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

interface Props {
  open: boolean;
  needed: DuplicateConfirmNeeded;
  keptId: string;
  /** How many records the answer removes, listed or not. */
  removes: number;
  sending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function DuplicateConfirmDialog({open, needed, keptId, removes, sending, onConfirm, onClose}: Props) {
  const leaving = needed.copies.filter((copy) => copy.article_id !== keptId);
  const kept = needed.copies.find((copy) => copy.article_id === keptId);
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !sending) onClose();
      }}
      title={t('duplicates', 'confirmTitle')}
      description={t('duplicates', 'confirmDescription')}
      size="sm"
      confirmLabel={
        removes > 1
          ? t('duplicates', 'sameRecordRemove').replace('{{n}}', String(removes))
          : t('duplicates', 'sameRecord')
      }
      onConfirm={onConfirm}
      isLoading={sending}
    >
      <div className="flex flex-col gap-3 text-[13px]">
        {leaving.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground">{t('duplicates', 'confirmLeaving')}</p>
            <ul className="flex flex-col gap-2">
              {leaving.map((copy) => (
                <li key={copy.article_id} className="break-words">
                  <p className="font-medium text-foreground">{copy.title}</p>
                  <p className="text-muted-foreground">{holds(copy)}</p>
                </li>
              ))}
            </ul>
            <p className="text-foreground">{t('duplicates', 'confirmDataStays')}</p>
          </div>
        )}
        {needed.kept_may_leave && kept && (
          <div className="break-words">
            <p className="font-medium text-foreground">{kept.title}</p>
            <p className="text-foreground">{t('duplicates', 'confirmKeptMayLeave')}</p>
          </div>
        )}
      </div>
    </AppDialog>
  );
}
