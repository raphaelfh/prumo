/**
 * Link a related report: choose it from the project's reports and compare the identifiers
 * side by side. Managers only (the panel mounts it for a manager; the server answers 403 to
 * anyone else).
 */
import {useState} from 'react';

import {ReportCompareTable} from '@/components/articles/ReportCompareTable';
import {ReportPicker} from '@/components/articles/ReportPicker';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {t} from '@/lib/copy';
import {identityOfArticle, type ReportIdentity} from '@/lib/studies';
import type {Article} from '@/types/article';

interface Props {
  projectId: string;
  /** The report whose panel this is. */
  current: ReportIdentity;
  /** Article id -> label of the study it is already in (not offered). */
  linkedLabels: ReadonlyMap<string, string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LinkRelatedReportDialog({projectId, current, linkedLabels, open, onOpenChange}: Props) {
  const [selected, setSelected] = useState<Article | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('studies', 'linkDialogTitle')}</DialogTitle>
          <DialogDescription>{t('studies', 'linkDialogDescription')}</DialogDescription>
        </DialogHeader>

        <ReportPicker
          projectId={projectId}
          currentId={current.id}
          linkedLabels={linkedLabels}
          selectedId={selected?.id ?? null}
          onSelect={setSelected}
        />

        {selected && <ReportCompareTable current={current} selected={identityOfArticle(selected)} />}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('studies', 'cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
