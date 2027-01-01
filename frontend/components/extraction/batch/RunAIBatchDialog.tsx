/**
 * Confirm dialog for starting an AI batch run (spec 2026-09-15 §10 F1/F3/F4,
 * §11.3). The engine line reuses EngineGear's own label helper rather than
 * duplicating the catalogue/effective-engine logic; if the read is not
 * available yet (pending or errored) the line is simply omitted.
 *
 * When the AI cannot run, the dialog says why in place of the choices, before
 * anybody presses Run.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import type {MouseEvent, ReactElement} from 'react';
import {toast} from 'sonner';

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
import {EngineProblem} from '@/components/ai/EngineProblem';
import {Checkbox} from '@/components/ui/checkbox';
import {engineLabel} from '@/components/extraction/EngineGear';
import {ApiError} from '@/integrations/api/client';
import {useStartBatch} from '@/hooks/extraction/useExtractionBatches';
import {useLlmEngine} from '@/hooks/extraction/useLlmEngine';
import {engineProblemOf, engineProblemOfCode} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import {projectKeys} from '@/lib/query-keys';
import {invalidateScreening} from '@/lib/query-keys/screening';
import type {ListScope} from '@/lib/scope';
import type {ExtractionBatchDetail} from '@/types/extraction-batch';

interface RunAIBatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  templateId: string;
  articleIds: string[];
  /** The review scope the selection was made under; omitted when retrying an earlier batch. */
  scope?: ListScope;
  /** Titles for the "left the scope" message; an unknown id is shown as is. */
  titleById?: ReadonlyMap<string, string>;
  /** Called when the server refuses the start because reports left the scope. */
  onRefused?: () => void;
  /** §10: Retry failed / Run remaining reopen with the skip option off. */
  defaultSkipExisting?: boolean;
  onStarted: (batch: ExtractionBatchDetail) => void;
  /**
   * Success toast's "View" action. Separate from `onStarted` — that one
   * only closes this dialog for both callers (BatchSelectionBar,
   * BatchDetailsSheet), so wiring the toast to it left "View" doing
   * nothing. Omit when there's nowhere meaningful to navigate.
   */
  onViewBatch?: (batchId: string) => void;
}

const SHOWN_TITLES = 3;

function scopeChangedToast(error: ApiError, titleById?: ReadonlyMap<string, string>): void {
  const ids = (error.details?.article_ids as string[] | undefined) ?? [];
  const names = ids.map((id) => titleById?.get(id) ?? id);
  const shown = names.slice(0, SHOWN_TITLES).join(', ');
  const titles =
    names.length > SHOWN_TITLES
      ? t('scope', 'batchRefusedMore')
          .replace('{{titles}}', shown)
          .replace('{{n}}', String(names.length - SHOWN_TITLES))
      : shown;
  toast.error(t('scope', 'batchRefusedTitle'), {
    description: t('scope', 'batchRefusedBody').replace('{{titles}}', titles),
  });
}

function startFailedToast(error: unknown, titleById?: ReadonlyMap<string, string>): void {
  if (error instanceof ApiError) {
    if (error.code === 'BATCH_SCOPE_CHANGED') {
      scopeChangedToast(error, titleById);
      return;
    }
    if (error.code === 'SERVICE_UNAVAILABLE' || error.status === 503) {
      toast.error(t('aiBatch', 'startQueueDownTitle'), {
        description: t('aiBatch', 'startQueueDownDescription'),
      });
      return;
    }
    if (error.code === 'AI_BATCH_ALREADY_ACTIVE') {
      toast.error(t('aiBatch', 'startAlreadyActiveTitle'));
      return;
    }
    toast.error(t('aiBatch', 'startFailedTitle'), {description: error.message});
    return;
  }
  toast.error(t('aiBatch', 'startFailedTitle'), {
    description: error instanceof Error ? error.message : String(error),
  });
}

export function RunAIBatchDialog({
  open,
  onOpenChange,
  projectId,
  templateId,
  articleIds,
  scope,
  titleById,
  onRefused,
  defaultSkipExisting,
  onStarted,
  onViewBatch,
}: RunAIBatchDialogProps): ReactElement {
  const queryClient = useQueryClient();
  const [skipExisting, setSkipExisting] = useState(defaultSkipExisting ?? true);
  // Read only while open: opening it asks again about a key that was missing.
  const engine = useLlmEngine(open ? projectId : null);
  const startBatch = useStartBatch();
  const refused = startBatch.error instanceof ApiError ? engineProblemOfCode(startBatch.error.code) : null;
  const problem = engineProblemOf(engine.data, refused);
  const changeOpen = (next: boolean) => {
    // What was refused is not what the next opening is about.
    if (!next && startBatch.isError) startBatch.reset();
    onOpenChange(next);
  };

  const n = articleIds.length;
  const title =
    n === 1 ? t('aiBatch', 'confirmTitleOne') : t('aiBatch', 'confirmTitle').replace('{{n}}', String(n));

  const confirm = (event: MouseEvent) => {
    // AlertDialogAction auto-dismisses on click; the mutation is async and
    // must be able to keep the dialog open on error, so take over closing.
    event.preventDefault();
    startBatch.mutate(
      {
        project_id: projectId,
        template_id: templateId,
        article_ids: articleIds,
        ...(scope ? {scope} : {}),
        skip_articles_with_ai_suggestions: skipExisting,
      },
      {
        onSuccess: (batch) => {
          onOpenChange(false);
          onStarted(batch);
          toast.success(
            n === 1
              ? t('aiBatch', 'startedToastOne')
              : t('aiBatch', 'startedToast').replace('{{n}}', String(n)),
            onViewBatch
              ? {action: {label: t('aiBatch', 'view'), onClick: () => onViewBatch(batch.id)}}
              : undefined,
          );
        },
        onError: (error) => {
          if (error instanceof ApiError && engineProblemOfCode(error.code)) {
            void queryClient.invalidateQueries({queryKey: projectKeys.llmEngine(projectId)});
            return;
          }
          startFailedToast(error, titleById);
          if (error instanceof ApiError && error.code === 'BATCH_SCOPE_CHANGED') {
            // The list is the scope intersection: the refetch drops the reports that left.
            void invalidateScreening(queryClient, projectId);
            onRefused?.();
          }
        },
      },
    );
  };

  return (
    <AlertDialog open={open} onOpenChange={changeOpen}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            {problem ? (
              <div>
                <EngineProblem
                  problem={problem}
                  projectId={projectId}
                  variant="default"
                  onChanged={() => startBatch.reset()}
                />
              </div>
            ) : (
              <div className="space-y-2 text-[13px]">
                {engine.data && (
                  <p>{t('aiBatch', 'confirmEngineLine').replace('{{engine}}', engineLabel(engine.data))}</p>
                )}
                <p>{t('aiBatch', 'confirmKeepsHumanAnswers')}</p>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={skipExisting}
                    onCheckedChange={(checked) => setSkipExisting(checked === true)}
                  />
                  {t('aiBatch', 'confirmSkipLabel')}
                </label>
              </div>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{problem ? t('aiKey', 'goOn') : t('aiBatch', 'confirmCancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant={problem ? 'outline' : 'default'}
            onClick={confirm}
            disabled={startBatch.isPending || problem !== null}
          >
            {t('aiBatch', 'confirmRun')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
