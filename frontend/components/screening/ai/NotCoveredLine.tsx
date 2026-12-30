/** Over the list, for a manager while AI only is on: how many records no accepted check covers, and where a new one starts. */
import {Button} from '@/components/ui/button';
import {useAiCheck} from '@/hooks/screening/useAiCheck';
import {useAiDecisions} from '@/hooks/screening/useAiDecisions';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import type {ScreeningConfigRead} from '@/services/screeningService';

interface NotCoveredLineProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** Setup at the AI match, where a check starts. */
  onOpen: () => void;
}

export function NotCoveredLine({projectId, config, onOpen}: NotCoveredLineProps) {
  const n = useAiDecisions(projectId, config, true)?.not_covered ?? 0;
  const {data: check} = useAiCheck(projectId, config, n > 0);
  if (n === 0) return null;
  const answer = t('screeningAiOnly', n === 1 ? 'uncoveredAnswerOne' : 'uncoveredAnswer');
  const said = n === 1 ? t('screeningAiOnly', 'uncoveredOne') : fill(t('screeningAiOnly', 'uncovered'), {n: count(n)});
  const mayCheck = check?.can_start === true;
  return (
    <div data-news={mayCheck ? undefined : ''} className="flex flex-wrap items-center gap-2">
      <p>{`${said} ${mayCheck ? fill(t('screeningAiOnly', 'uncoveredCheck'), {answer}) : `${answer}.`}`}</p>
      {mayCheck && (
        <Button type="button" variant="outline" size="xs" onClick={onOpen}>
          {t('screeningHome', 'openSetup')}
        </Button>
      )}
    </div>
  );
}
