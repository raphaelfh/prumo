/**
 * Link a related report: choose it from the project's reports, compare the identifiers side
 * by side, set its role, give the justification, write. Managers only (the panel mounts it
 * for a manager; the server answers 403 to anyone else).
 *
 * A report with no study yet starts one with both reports: the report this panel is on takes
 * the role the chosen one does not. A report with a study adds to it, and cannot be made a
 * second primary. Each refusal has its own message; nothing is retried on its own.
 */
import {useState} from 'react';

import {ReportCompareTable} from '@/components/articles/ReportCompareTable';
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
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {useCreateStudy, useLinkReport} from '@/hooks/screening/useStudies';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {identityOfArticle, primaryOf, type ReportIdentity} from '@/lib/studies';
import type {StudyRead} from '@/services/studiesService';
import type {LibraryArticle} from '@/lib/libraryArticle';

/** Server maxima (backend/app/schemas/study.py). */
const STUDY_LABEL_MAX = 200;
const JUSTIFICATION_MAX = 2000;

type Role = 'primary' | 'secondary';
type ErrorKey =
  | 'errorAlreadyLinked'
  | 'errorPrimaryExists'
  | 'errorPrimaryRemovedDuplicate'
  | 'errorNotFound'
  | 'errorGeneric';

function errorKeyOf(error: Error): ErrorKey {
  if (!(error instanceof ApiError)) return 'errorGeneric';
  if (error.code === 'STUDY_ARTICLE_ALREADY_LINKED') return 'errorAlreadyLinked';
  if (error.code === 'STUDY_PRIMARY_EXISTS') {
    return error.details?.reason === 'primary_is_removed_duplicate' ? 'errorPrimaryRemovedDuplicate' : 'errorPrimaryExists';
  }
  if (error.status === 404) return 'errorNotFound';
  return 'errorGeneric';
}

interface Props {
  projectId: string;
  /** The report whose panel this is. */
  current: ReportIdentity;
  /** Its study, or null when it has none yet. */
  study: StudyRead | null;
  /** Article id -> label of the study it is already in (not offered). */
  linkedLabels: ReadonlyMap<string, string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LinkRelatedReportDialog({projectId, current, study, linkedLabels, open, onOpenChange}: Props) {
  const create = useCreateStudy(projectId);
  const add = useLinkReport(projectId);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<LibraryArticle | null>(null);
  const [role, setRole] = useState<Role>('secondary');
  const [justification, setJustification] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<ErrorKey | null>(null);

  const pending = create.isPending || add.isPending;
  const hasPrimary = study !== null && primaryOf(study) !== undefined;
  const effectiveLabel = (label ?? current.title.slice(0, STUDY_LABEL_MAX)).trim();
  const ready = selected !== null && justification.trim() !== '' && (study !== null || effectiveLabel !== '') && !pending;

  const outcome = {
    onSuccess: () => onOpenChange(false),
    onError: (error: Error) => setErrorKey(errorKeyOf(error)),
  };

  const submit = () => {
    if (!selected) return;
    setErrorKey(null);
    const text = justification.trim();
    if (study) {
      add.mutate({studyId: study.id, body: {article_id: selected.id, role, justification: text}}, outcome);
      return;
    }
    const currentRole: Role = role === 'primary' ? 'secondary' : 'primary';
    create.mutate(
      {
        label: effectiveLabel,
        reports: [
          {article_id: current.id, role: currentRole, justification: text},
          {article_id: selected.id, role, justification: text},
        ],
      },
      outcome,
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('studies', 'linkDialogTitle')}</DialogTitle>
          <DialogDescription>{t('studies', 'linkDialogDescription')}</DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3">
          <ReportPicker
            projectId={projectId}
            currentId={current.id}
            linkedLabels={linkedLabels}
            query={query}
            onQueryChange={setQuery}
            selectedId={selected?.id ?? null}
            onSelect={(next) => {
              setSelected(next);
              setErrorKey(null);
            }}
          />

          {selected && (
            <div className="flex flex-col gap-3">
              <ReportCompareTable current={current} selected={identityOfArticle(selected)} />

              {!study && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="study-label">{t('studies', 'labelLabel')}</Label>
                  <Input
                    id="study-label"
                    value={label ?? current.title.slice(0, STUDY_LABEL_MAX)}
                    maxLength={STUDY_LABEL_MAX}
                    disabled={pending}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </div>
              )}

              <div className="flex flex-col gap-1">
                <Label htmlFor="study-role">{t('studies', 'roleLabel')}</Label>
                <Select value={role} disabled={pending} onValueChange={(next) => setRole(next as Role)}>
                  <SelectTrigger id="study-role" aria-label={t('studies', 'roleLabel')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {!hasPrimary && <SelectItem value="primary">{t('studies', 'rolePrimary')}</SelectItem>}
                    <SelectItem value="secondary">{t('studies', 'roleSecondary')}</SelectItem>
                  </SelectContent>
                </Select>
                {!study && <p className="text-xs text-muted-foreground">{t('studies', 'roleHintNew')}</p>}
              </div>

              <div className="flex flex-col gap-1">
                <Label htmlFor="study-justification">{t('studies', 'justificationLabel')}</Label>
                <Textarea
                  id="study-justification"
                  value={justification}
                  maxLength={JUSTIFICATION_MAX}
                  disabled={pending}
                  onChange={(event) => setJustification(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('studies', 'justificationHint')}</p>
              </div>
            </div>
          )}
        </DialogBody>

        {errorKey && (
          <DialogError>
            <p>{t('studies', errorKey)}</p>
          </DialogError>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {t('studies', 'cancel')}
          </Button>
          <Button type="button" disabled={!ready} onClick={submit}>
            {pending ? t('studies', 'linking') : t('studies', 'confirmLink')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
