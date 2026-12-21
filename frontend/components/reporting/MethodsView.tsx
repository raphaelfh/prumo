/**
 * Reporting > Methods: a draft Methods paragraph built only from stored facts,
 * for the author to edit. The AI sentence is the PRISMA tab's statement (one
 * owner), limited to provenance and purpose for every role, and claims nothing
 * until both AI reads succeed: a failed read is an error, never "no AI used".
 */
import {useId} from 'react';
import {Check, Copy} from 'lucide-react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useAiState, useCalibration} from '@/hooks/screening/useScreeningAi';
import {useMethodsFacts} from '@/hooks/reporting/useMethodsFacts';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import {buildMethodsText} from '@/lib/reporting/methodsText';
import {buildAiUseStatement} from '@/lib/screening/aiStatement';

export function MethodsView({projectId}: {projectId: string}) {
  const facts = useMethodsFacts(projectId);
  const aiState = useAiState(projectId);
  const calibration = useCalibration(projectId);
  const {copied, copy} = useCopyToClipboard();
  const headingId = useId();

  if (facts.isError || aiState.isError || calibration.isError) {
    const retry = () => {
      if (facts.isError) void facts.refetch();
      if (aiState.isError) void aiState.refetch();
      if (calibration.isError) void calibration.refetch();
    };
    return <ErrorState message={t('reporting', 'methodsError')} onRetry={retry} />;
  }
  if (!facts.isSuccess || !aiState.isSuccess || !calibration.isSuccess) {
    return (
      <section role="status" aria-busy="true" aria-label={t('reporting', 'methodsLoading')} className="flex flex-col gap-2 p-4">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-40 w-full" />
      </section>
    );
  }

  // The reviewer sentence belongs to the methods text itself; the figures stay a manager's (prefixSize null).
  const statement = buildAiUseStatement({
    reviewerCount: null,
    aiVisibleSince: aiState.data.ai_visible_since,
    prefixSize: null,
    keys: calibration.data.keys,
  });
  const aiText = statement ?? t('reporting', aiState.data.run === null ? 'mNoAi' : 'mAiPending');
  const text = buildMethodsText(facts.data, aiText);

  return (
    <section aria-labelledby={headingId} className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6">
      <h2 id={headingId} className="text-sm font-semibold text-foreground">
        {t('reporting', 'methodsTitle')}
      </h2>
      <p className="text-[13px] text-muted-foreground">{t('reporting', 'methodsDraftNote')}</p>
      <p className="select-text whitespace-pre-wrap rounded-md border border-border/50 p-3 text-[13px] text-foreground">{text}</p>
      <div>
        <Button size="sm" variant="outline" onClick={() => copy(text)}>
          {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
          {copied ? t('reporting', 'methodsCopied') : t('reporting', 'methodsCopy')}
        </Button>
      </div>
    </section>
  );
}
