/**
 * Flag a suspected shared dataset between this report and another: choose the other report,
 * say why. A flag merges nothing and changes no count; the server orders the pair.
 */
import {useState} from 'react';

import {ReportPicker} from '@/components/articles/ReportPicker';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogError,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {useCreateFlag} from '@/hooks/screening/useStudies';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {LibraryArticle} from '@/lib/libraryArticle';

const NO_STUDY_LABELS: ReadonlyMap<string, string> = new Map();

interface Props {
  projectId: string;
  articleId: string;
  /** Reports already flagged with this one: not offered again. */
  flaggedIds: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
}

export function FlagOverlapDialog({projectId, articleId, flaggedIds, onOpenChange}: Props) {
  const create = useCreateFlag(projectId);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<LibraryArticle | null>(null);
  const [reason, setReason] = useState('');
  const pending = create.isPending;
  const ready = selected !== null && reason.trim() !== '' && !pending;
  const exists = create.error instanceof ApiError && create.error.code === 'STUDY_FLAG_EXISTS';

  const submit = () => {
    if (!selected) return;
    create.mutate(
      {article_a: articleId, article_b: selected.id, reason: reason.trim()},
      {onSuccess: () => onOpenChange(false)},
    );
  };

  return (
    <Dialog open onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('studies', 'flagDialogTitle')}</DialogTitle>
          <DialogDescription>{t('studies', 'flagDialogDescription')}</DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3">
          <ReportPicker
            projectId={projectId}
            currentId={articleId}
            linkedLabels={NO_STUDY_LABELS}
            excludeIds={flaggedIds}
            query={query}
            onQueryChange={setQuery}
            selectedId={selected?.id ?? null}
            onSelect={setSelected}
          />

          {selected && (
            <div className="flex flex-col gap-1">
              <Label htmlFor="flag-reason">{t('studies', 'flagReasonLabel')}</Label>
              <Textarea
                id="flag-reason"
                value={reason}
                maxLength={1000}
                disabled={pending}
                onChange={(event) => setReason(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('studies', 'flagsNote')}</p>
            </div>
          )}
        </DialogBody>

        {create.isError && (
          <DialogError>
            <p>{t('studies', exists ? 'errorFlagExists' : 'errorFlagGeneric')}</p>
          </DialogError>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {t('studies', 'cancel')}
          </Button>
          <Button type="button" disabled={!ready} onClick={submit}>
            {pending ? t('studies', 'flagging') : t('studies', 'flagConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
