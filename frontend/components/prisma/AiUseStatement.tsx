/**
 * The AI-use statement on the PRISMA tab, built from the stored pre-screen rows. It claims nothing
 * until both reads succeed: loading renders nothing and a failed read renders an error, never "no AI
 * used". Only a successful read with no run says no AI pre-screening is recorded.
 */
import {Check, Copy} from 'lucide-react';
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {useAiState, useCalibration} from '@/hooks/screening/useScreeningAi';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import {buildAiUseStatement} from '@/lib/screening/aiStatement';

export function AiUseStatement({projectId, reviewerCount}: {projectId: string; reviewerCount: number | null}) {
  const state = useAiState(projectId);
  const calibration = useCalibration(projectId);
  const {copied, copy} = useCopyToClipboard();
  const headingId = useId();

  if (state.isError || calibration.isError) {
    return (
      <p role="alert" className="text-xs text-muted-foreground">
        {t('screeningAi', 'statementLoadError')}
      </p>
    );
  }
  if (!state.isSuccess || !calibration.isSuccess) return null;

  const text = buildAiUseStatement({
    reviewerCount,
    aiVisibleSince: state.data.ai_visible_since,
    prefixSize: calibration.data.prefix_size,
    keys: calibration.data.keys,
  });
  const empty = text === null ? t('screeningAi', state.data.run === null ? 'statementNone' : 'statementNotYet') : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        {t('screeningAi', 'statementTitle')}
      </h3>
      {text === null ? (
        <p className="text-[13px] text-muted-foreground">{empty}</p>
      ) : (
        <>
          {text.split('\n\n').map((paragraph) => (
            <p key={paragraph} className="select-text text-[13px] text-foreground">
              {paragraph}
            </p>
          ))}
          <div>
            <Button size="sm" variant="outline" onClick={() => copy(text)}>
              {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
              {copied ? t('screeningAi', 'statementCopied') : t('screeningAi', 'statementCopy')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
