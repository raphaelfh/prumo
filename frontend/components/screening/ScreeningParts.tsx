/**
 * Pieces every screening surface shares: the centered notice, the busy
 * region, a record's title and the decision labels.
 */
import {useId, type ReactNode, type Ref} from 'react';

import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';
import type {ScreeningDecisionCreate} from '@/services/screeningService';

export function Notice({title, body, children}: {title: string; body?: string; children?: ReactNode}) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {body && <p className="max-w-sm text-[13px] text-muted-foreground">{body}</p>}
      </div>
      {children}
    </div>
  );
}

/** A project with no records: records are imported elsewhere, so whoever can import gets one link to Articles. */
export function NoRecords({canImport}: {canImport: boolean}) {
  return (
    <Notice
      title={t('articles', 'listNoArticlesYet')}
      body={t('screening', canImport ? 'noArticlesBody' : 'noArticlesViewerBody')}
    >
      {canImport && (
        <Button asChild size="sm">
          <GuardedLink to={{search: '?tab=articles'}}>{t('articles', 'importReferences')}</GuardedLink>
        </Button>
      )}
    </Notice>
  );
}

/** Full text before any record was kept, or before anybody chose who decides: they come from title/abstract. */
export function NoFullTexts({onOpenTitle}: {onOpenTitle: () => void}) {
  return (
    <Notice title={t('screening', 'ftNotYetTitle')} body={t('screening', 'ftNotYetBody')}>
      <Button size="sm" onClick={onOpenTitle}>
        {t('navigation', 'tabTitleAbstract')}
      </Button>
    </Notice>
  );
}

export function LoadingState() {
  const labelId = useId();
  return (
    <section aria-busy="true" aria-labelledby={labelId} className="flex flex-col gap-2 p-2">
      <span id={labelId} className="sr-only">
        {t('screening', 'loading')}
      </span>
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-5 w-1/2" />
    </section>
  );
}

const DECISION_LABEL = {
  include: 'decisionInclude',
  exclude: 'decisionExclude',
  maybe: 'decisionMaybe',
  not_retrieved: 'decisionNotRetrieved',
} as const;

export function decisionLabel(decision: ScreeningDecisionCreate['decision']): string {
  return t('screening', DECISION_LABEL[decision]);
}

/**
 * A record's title. It takes the focus when the record is opened, for a screen reader to read it: no
 * control, so no frame.
 */
export function RecordHeading({ref, children}: {ref?: Ref<HTMLHeadingElement>; children: ReactNode}) {
  return (
    <h2 ref={ref} tabIndex={-1} className="text-xl font-semibold leading-snug text-foreground outline-hidden">
      {children}
    </h2>
  );
}
