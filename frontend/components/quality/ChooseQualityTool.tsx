/**
 * Quality before a tool is chosen, on every tab. The manager picks one right
 * here, those made for the review type first; everybody else learns who does.
 */
import {useState} from 'react';
import {Loader2, ShieldCheck} from 'lucide-react';

import {ListSkeleton} from '@/components/hitl/ListSkeleton';
import {ManagerSetup} from '@/components/hitl/ManagerSetup';
import {ErrorState} from '@/components/patterns/ErrorState';
import {EmptyListState} from '@/components/shared/list';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {useHITLProjectTemplates} from '@/hooks/hitl/useHITLProjectTemplates';
import {useReviewType} from '@/hooks/protocol/useReviewType';
import type {UseProjectMemberRoleReturn} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {fitsReviewType, toolsByFit, USUAL_TOOL} from '@/lib/quality/toolFit';
import type {GlobalTemplateRow} from '@/services/qaTemplateService';

const MADE_FOR = {
  probast: 'toolForProbast',
  probast_ai: 'toolForProbastAi',
  quadas2: 'toolForQuadas2',
} as const;

/** One plain line; the catalogue's own description is written for the form's methods. */
function purposeOf({instrument, description}: GlobalTemplateRow): string | null {
  return instrument in MADE_FOR ? t('qa', MADE_FOR[instrument as keyof typeof MADE_FOR]) : description;
}

export function ChooseQualityTool({projectId, member}: {projectId: string; member: UseProjectMemberRoleReturn}) {
  return (
    <ManagerSetup
      member={member}
      others={
        <EmptyListState icon={ShieldCheck} title={t('qa', 'noToolTitle')} description={t('qa', 'noToolOthers')} />
      }
    >
      <ToolChoice projectId={projectId} />
    </ManagerSetup>
  );
}

function ToolChoice({projectId}: {projectId: string}) {
  const {globalTemplates, loading, error, retry, enableTemplate} = useHITLProjectTemplates({
    projectId,
    kind: 'quality_assessment',
  });
  const reviewType = useReviewType(projectId);
  const [choosing, setChoosing] = useState<string | null>(null);

  if (error) return <ErrorState title={t('qa', 'toolsErrorTitle')} message={t('hitl', 'tryAgainBody')} onRetry={retry} />;
  if (loading || reviewType === undefined) return <ListSkeleton />;

  const tools = toolsByFit(globalTemplates, reviewType);
  const someFit = tools.some((tool) => fitsReviewType(tool.instrument, reviewType));
  const choose = (toolId: string) => {
    setChoosing(toolId);
    void enableTemplate(toolId).finally(() => setChoosing(null));
  };

  return (
    <section className="mx-auto w-full max-w-2xl space-y-4 py-6" data-testid="choose-quality-tool">
      <div className="space-y-1">
        <h2 className="text-base font-medium">{t('qa', 'chooseToolTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">{t('qa', 'chooseToolBody')}</p>
        {reviewType !== null && !someFit && (
          <p className="text-[13px] text-foreground">
            {t('qa', 'chooseToolNoneFits')}
            {reviewType in USUAL_TOOL && ` ${t('qa', USUAL_TOOL[reviewType as keyof typeof USUAL_TOOL])}`}
          </p>
        )}
      </div>
      {tools.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t('qa', 'configEmptyGlobals')}</p>
      ) : (
        <ul className="divide-y divide-border/40 rounded-md border border-border/40">
          {tools.map((tool) => {
            const fits = fitsReviewType(tool.instrument, reviewType);
            const purpose = purposeOf(tool);
            return (
              <li key={tool.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                    {tool.name}
                    {fits && <Badge variant="secondary">{t('qa', 'toolFits')}</Badge>}
                  </h3>
                  {purpose && <p className="text-[13px] text-muted-foreground">{purpose}</p>}
                </div>
                <Button
                  variant={fits ? 'default' : 'outline'}
                  className="w-full shrink-0 sm:w-auto"
                  disabled={choosing !== null}
                  onClick={() => choose(tool.id)}
                  aria-label={t('qa', 'useToolNamed').replace('{{name}}', tool.name)}
                >
                  {choosing === tool.id && <Loader2 className="animate-spin" aria-hidden="true" />}
                  {t('qa', 'useTool')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
