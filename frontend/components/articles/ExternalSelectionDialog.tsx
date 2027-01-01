/**
 * ExternalSelectionDialog: record that the selected reports were chosen
 * outside prumo (hand search, a registry, an earlier review). It previews
 * exactly what the write would do before it is confirmed: the titles that
 * enter the external scope and the ones an internal screening exclusion keeps
 * out (that exclusion always wins). The fields, the preview and the write are
 * held above the content, which goes while Sources is shown and comes back with
 * what was typed; each opening starts fresh.
 */

import {useId, useState} from 'react';
import {toast} from 'sonner';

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
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Skeleton} from '@/components/ui/skeleton';
import {Textarea} from '@/components/ui/textarea';
import {useExternalPreview, useSelectExternal} from '@/hooks/screening/useExternalSelection';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {MAX_EXTERNAL_SELECTION_IDS, type ExternalPreviewRead} from '@/services/externalSelectionService';

interface ExternalSelectionDialogProps {
  projectId: string;
  articleIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The write went through: the caller clears its list selection and refreshes. */
  onSelected: () => void;
}

const count = (key: 'willSelect' | 'alreadySelected' | 'refused' | 'overlapWarning' | 'selected', n: number) =>
  t('external', key).replace('{{n}}', String(n));

function TitleList({label, items}: {label: string; items: ExternalPreviewRead['items']}) {
  if (items.length === 0) return null;
  return (
    <ul aria-label={label} className="max-h-40 space-y-1 overflow-auto rounded-md border border-border/40 p-2 text-sm">
      {items.map((item) => (
        <li key={item.article_id} className="truncate">
          {item.title ?? t('runs', 'untitledArticle')}
        </li>
      ))}
    </ul>
  );
}

function PreviewSummary({preview}: {preview: ExternalPreviewRead}) {
  const entering = preview.items.filter((i) => i.status === 'will_enter');
  const overlapping = preview.items.filter((i) => i.status === 'overlap');
  if (preview.entering === 0) {
    return <p className="text-sm text-muted-foreground">{t('external', 'nothingNew')}</p>;
  }
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">
        {preview.entering === 1 ? t('external', 'willSelectOne') : count('willSelect', preview.entering)}
      </p>
      <TitleList label={t('external', 'enteringList')} items={entering} />
      {preview.overlapping > 0 && (
        <>
          <p className="text-muted-foreground">{count('overlapWarning', preview.overlapping)}</p>
          <TitleList label={t('external', 'overlapList')} items={overlapping} />
        </>
      )}
      {preview.already_selected > 0 && (
        <p className="text-muted-foreground">{count('alreadySelected', preview.already_selected)}</p>
      )}
      {preview.refused > 0 && (
        <p className="text-muted-foreground">
          {preview.refused === 1 ? t('external', 'refusedOne') : count('refused', preview.refused)}
        </p>
      )}
    </div>
  );
}

/** One opening of the dialog. */
function OneSelection({projectId, articleIds, open, onOpenChange, onSelected}: ExternalSelectionDialogProps) {
  const ids = useId();
  const [source, setSource] = useState('');
  const [selectedOn, setSelectedOn] = useState('');
  const [note, setNote] = useState('');
  // Above the server's cap preview and write answer 422: do not ask, say why.
  const overLimit = articleIds.length > MAX_EXTERNAL_SELECTION_IDS;
  const preview = useExternalPreview(projectId, open && !overLimit ? articleIds : []);
  const select = useSelectExternal(projectId);

  const today = new Date().toISOString().slice(0, 10);
  const checking = preview.isPending || preview.isFetching;
  const canConfirm =
    !overLimit && source.trim() !== '' && !checking && !preview.isError && (preview.data?.entering ?? 0) > 0 && !select.isPending;

  const confirm = () =>
    select.mutate(
      {article_ids: articleIds, source: source.trim(), selected_on: selectedOn || null, note: note.trim() || null},
      {
        onSuccess: (result) => {
          toast.success(result.selected === 1 ? t('external', 'selectedOne') : count('selected', result.selected));
          onOpenChange(false);
          onSelected();
        },
      },
    );

  let previewBody;
  if (overLimit) {
    previewBody = (
      <p role="alert" className="text-sm text-destructive">
        {t('external', 'overLimit')
          .replace('{{max}}', String(MAX_EXTERNAL_SELECTION_IDS))
          .replace('{{n}}', String(articleIds.length))}
      </p>
    );
  } else if (checking) {
    previewBody = (
      <div role="status" className="space-y-2">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-16 w-full" />
        <span className="text-sm text-muted-foreground">{t('external', 'checking')}</span>
      </div>
    );
  } else if (preview.isError || !preview.data) {
    previewBody = (
      <div role="alert" className="flex items-center justify-between gap-3 text-sm">
        <span className="text-destructive">{t('external', 'previewErrorTitle')}</span>
        <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>
          {t('patterns', 'errorTryAgain')}
        </Button>
      </div>
    );
  } else {
    previewBody = <PreviewSummary preview={preview.data} />;
  }

  const writeError =
    select.error instanceof ApiError && select.error.status === 404
      ? t('external', 'notFound')
      : select.isError
        ? t('external', 'writeError')
        : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t('external', 'dialogTitle')}</DialogTitle>
          <DialogDescription>{t('external', 'dialogDescription')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          {previewBody}
          <div className="space-y-2">
            <Label htmlFor={`${ids}-source`}>{t('external', 'sourceLabel')}</Label>
            <Input id={`${ids}-source`} value={source} maxLength={200} onChange={(e) => setSource(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${ids}-date`}>{t('external', 'dateLabel')}</Label>
            <Input
              id={`${ids}-date`}
              type="date"
              value={selectedOn}
              max={today}
              onChange={(e) => setSelectedOn(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${ids}-note`}>{t('external', 'noteLabel')}</Label>
            <Textarea id={`${ids}-note`} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          </div>
          {writeError && (
            <p role="alert" className="text-sm text-destructive">
              {writeError}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)} disabled={select.isPending}>
            {t('common', 'cancel')}
          </Button>
          <Button size="sm" onClick={confirm} disabled={!canConfirm} aria-busy={select.isPending}>
            {select.isPending ? t('external', 'confirming') : t('external', 'confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ExternalSelectionDialog(props: ExternalSelectionDialogProps) {
  const {open} = props;
  const [opening, setOpening] = useState({open, count: open ? 1 : 0});
  if (open !== opening.open) setOpening({open, count: opening.count + (open ? 1 : 0)});
  // Nothing to hold before the first opening.
  if (opening.count === 0) return null;
  return <OneSelection key={opening.count} {...props} />;
}
