/** The button of a page with nothing left: where the person goes on, by `nextStep`. */
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import type {StepView} from '@/lib/screening/home';

import {EnterButton} from './EnterButton';

const LABEL = {title_abstract: 'openTitle', full_text: 'openFullText', duplicates: 'openDuplicates'} as const;

interface NextStepProps {
  view: StepView;
  /** How many wait in To resolve. */
  toResolve: number;
  className?: string;
}

export function NextStep({view, toResolve, className}: NextStepProps) {
  const go = useScreeningGo();
  let label: string;
  if (view !== 'second_look') label = t('screeningHome', LABEL[view]);
  else if (toResolve === 1) label = t('screeningHome', 'resolveOne');
  else label = fill(t('screeningHome', 'resolveMany'), {n: count(toResolve)});
  return <EnterButton label={label} onPress={() => go(view)} className={className} />;
}
