/** One source: its newest search, or that it waits for one, with its other and its withdrawn runs folded under it. */
import {ChevronRight} from 'lucide-react';
import {useId, useState} from 'react';

import {PubmedPlan, type PubmedPlanSource} from '@/components/search/PubmedPlan';
import {SearchListRow, type RowActions} from '@/components/search/SearchListRow';
import {SourceState, StateIcon} from '@/components/search/SourceState';
import {DISCLOSURE_TRIGGER} from '@/components/search/disclosure';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {SourceGroup} from '@/lib/search/sourceGroups';
import {sourceRowName, type SearchSource} from '@/lib/search/sources';
import {cn} from '@/lib/utils';
import type {SearchListRead, SearchRow} from '@/services/searchService';

export interface SourceRowActions {
  /** What a run's `strategy` was compared with; absent from an older API, which meant `working`. */
  comparedWith: SearchListRead['compared_with'];
  /** The search that must take the focus: a fold that holds it opens. */
  focusId: string | null;
  /** The person may run and log searches. */
  canReview: boolean;
  /** What PubMed's row offers to run. */
  pubmed: PubmedPlanSource;
  onSearchRegister: () => void;
  onLog: (source: SearchSource, label: string | null) => void;
  /** The writes of a run. */
  actions: RowActions;
}

interface FoldProps extends Pick<SourceRowActions, 'comparedWith' | 'focusId' | 'actions'> {
  title: string;
  rows: SearchRow[];
  /** The id of the source's name. */
  nameId: string;
}

function Fold({title, rows, nameId, comparedWith, focusId, actions}: FoldProps) {
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  // It opens once for each search that must take the focus; from then on it is the person's.
  const wanted = rows.some((row) => row.id === focusId) ? focusId : null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (wanted !== openedFor) {
    setOpenedFor(wanted);
    if (wanted) setOpen(true);
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          id={triggerId}
          variant="ghost"
          size="xs"
          aria-describedby={nameId}
          className={DISCLOSURE_TRIGGER}
        >
          <ChevronRight
            className="transition-transform group-data-[state=open]:rotate-90"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {title}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul aria-labelledby={triggerId} className="divide-y divide-border/40 border-t border-border/40">
          {rows.map((row) => (
            <li key={row.id} className="py-2">
              <SearchListRow row={row} isLatest={false} comparedWith={comparedWith} actions={actions} />
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What stands beside the name of a source that waits for its first live run. */
function waitingWords({source, planned}: SourceGroup): string {
  if (!planned) return t('search', 'notSearched');
  // prumo has the query of these two.
  return source === 'pubmed' || source === 'clinicaltrials' ? t('search', 'planned') : t('search', 'plannedOwnQuery');
}

const HELP: Partial<Record<SearchSource, 'offerRegister' | 'offerIctrp'>> = {
  clinicaltrials: 'offerRegister',
  ictrp: 'offerIctrp',
};

export function SourceRow({group, ...props}: {group: SourceGroup} & SourceRowActions) {
  const {source, label, newest, others, withdrawn, earlierUnfinished, state} = group;
  const {comparedWith, focusId, canReview, onSearchRegister, onLog, pubmed, actions} = props;
  const nameId = useId();
  const isNarrow = useIsNarrow();
  const help = HELP[source];
  const register = source === 'clinicaltrials' && canReview && (
    <Button variant="outline" size="sm" aria-describedby={nameId} onClick={onSearchRegister}>
      {t('register', 'title')}
    </Button>
  );
  const log = canReview && (
    <Button variant="outline" size="sm" aria-describedby={nameId} onClick={() => onLog(source, label)}>
      {t('search', 'logThis')}
    </Button>
  );
  // PubMed needs a query to run; the panel of the register says itself what it lacks.
  const updates = source === 'clinicaltrials' || (source === 'pubmed' && pubmed.offer !== null);
  const folds = [
    {
      key: 'others',
      rows: others,
      title: others.length === 1 ? t('search', 'otherRunsOne') : fill(t('search', 'otherRuns'), {n: others.length}),
    },
    {
      key: 'withdrawn',
      rows: withdrawn,
      title:
        withdrawn.length === 1
          ? t('search', 'withdrawnRunsOne')
          : fill(t('search', 'withdrawnRuns'), {n: withdrawn.length}),
    },
  ];
  return (
    <li className={isNarrow ? 'rounded-lg border border-border/40 p-3' : 'py-2'}>
      {newest ? (
        <>
          {/* Keyed: what was opened or refused on a run stays with it when a newer one takes its place. */}
          <SearchListRow
            key={newest.id}
            row={newest}
            nameId={nameId}
            isLatest
            comparedWith={comparedWith}
            actions={updates ? actions : {...actions, onUpdate: undefined}}
          />
          {earlierUnfinished && (
            <p className="flex max-w-[36em] items-start gap-1.5 text-muted-foreground">
              <StateIcon tone="attention" />
              {t('search', 'earlierUnfinished')}
            </p>
          )}
          {register && <div className="mt-1">{register}</div>}
          {/* Its searches are made on its own site: the next one is logged from here too. */}
          {source === 'ictrp' && log && <div className="mt-1">{log}</div>}
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span id={nameId} className={cn('min-w-0 break-words font-medium', !isNarrow && 'w-40')}>
            {sourceRowName(source, label)}
          </span>
          {state === 'planned' && (
            <>
              <div className={cn('min-w-0 text-muted-foreground', isNarrow ? 'basis-full' : 'flex-1')}>
                <SourceState tone={group.planned ? 'planned' : 'plain'}>{waitingWords(group)}</SourceState>
                {help && canReview && <p>{t('register', help)}</p>}
              </div>
              {register || (source !== 'pubmed' && log)}
            </>
          )}
        </div>
      )}
      {/* In one place, waiting or searched: what a press said stays, and its status is read out. */}
      {source === 'pubmed' && (
        <PubmedPlan {...pubmed} waiting={state === 'planned'} canReview={canReview} nameId={nameId} />
      )}
      {folds.map(
        ({key, rows, title}) =>
          rows.length > 0 && (
            <Fold
              key={key}
              title={title}
              rows={rows}
              nameId={nameId}
              comparedWith={comparedWith}
              focusId={focusId}
              actions={actions}
            />
          ),
      )}
    </li>
  );
}
