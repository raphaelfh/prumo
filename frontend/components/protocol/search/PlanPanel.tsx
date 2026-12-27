/**
 * Where and when to search. Databases and More are fields of the protocol, and wait for the page's Save.
 * Dates and languages are limits of a strategy with concepts, and fields of the protocol without one.
 */
import {ChevronRight} from 'lucide-react';
import {useEffect, useState} from 'react';

import {ProtocolField} from '@/components/protocol/ProtocolField';
import {
  limitProblems,
  StrategyLimits,
  type HeldLimits,
  type LimitProblems,
} from '@/components/protocol/search/StrategyLimits';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Skeleton} from '@/components/ui/skeleton';
import {COARSE_HIT} from '@/components/ui/touch';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {fieldId, PLAN_PREFIX, PROTOCOL_FIELDS, PROTOCOL_KEYS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import type {BlocksStrategy} from '@/lib/search/strategyDocument';

const DATES = ['protocol_metadata.search_date_from', 'protocol_metadata.search_date_to'] as const;
/** As the document has them behind "More details". */
const MORE = PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].section === 'searches' && PROTOCOL_FIELDS[key].rare);
export const isBehindMore = (key: ProtocolFieldKey): boolean => MORE.includes(key);

const NO_PROBLEM: LimitProblems = {dates: null, languages: null};

interface PanelProps {
  doc: ProtocolDocumentApi;
  draft: StrategyDraft;
  concepts: BlocksStrategy | null;
  loading: boolean;
  held: HeldLimits;
  onHold: (held: Partial<HeldLimits>) => void;
  more: boolean;
  onMore: (open: boolean) => void;
  /** The field that was asked for; it takes the focus as soon as it is drawn. */
  asked: ProtocolFieldKey | null;
  onArrived: () => void;
  onClose: () => void;
}

interface PlanPanelProps extends PanelProps {
  open: boolean;
  onCloseAutoFocus: (event: Event) => void;
}

export function PlanPanel({open, onCloseAutoFocus, ...panel}: PlanPanelProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && panel.onClose()}>
      <DialogContent
        size="md"
        onCloseAutoFocus={onCloseAutoFocus}
        // Only a strategy with concepts has something to explain.
        {...(!panel.concepts && {'aria-describedby': undefined})}
      >
        <Panel {...panel} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted with the dialog's content: what *Done* said of a limit goes with it. */
function Panel({doc, draft, concepts, loading, held, onHold, more, onMore, asked, onArrived, onClose}: PanelProps) {
  const [said, setSaid] = useState(NO_PROBLEM);
  useEffect(() => {
    // The dates and languages are drawn once the strategy is read.
    const field = asked && document.getElementById(fieldId(asked, PLAN_PREFIX));
    if (!field) return;
    field.focus();
    onArrived();
  }, [asked, loading, more]);

  const done = () => {
    const problems = concepts ? limitProblems(held) : NO_PROBLEM;
    if (problems.dates || problems.languages) setSaid(problems);
    else onClose();
  };
  const field = (key: ProtocolFieldKey) => <ProtocolField key={key} doc={doc} fieldKey={key} idPrefix={PLAN_PREFIX} />;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('protocolSearch', 'panelTitle')}</DialogTitle>
        {concepts && <DialogDescription>{t('protocolSearch', 'panelStrategyHint')}</DialogDescription>}
      </DialogHeader>
      <DialogBody className="space-y-6 text-[13px]">
        {field('protocol_metadata.databases')}
        {loading ? (
          <Skeleton role="status" aria-label={t('common', 'loading')} className="h-24" />
        ) : concepts ? (
          <StrategyLimits
            document={concepts}
            saved={draft.saved}
            held={held}
            onHold={(change) => {
              onHold(change);
              // What was said of a limit goes as it is written again.
              setSaid((now) => ({
                dates: 'dates' in change ? null : now.dates,
                languages: 'languages' in change ? null : now.languages,
              }));
            }}
            problems={said}
            locked={draft.conflict !== null || !draft.page?.can_review}
            onEdit={draft.edit}
          />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">{DATES.map(field)}</div>
            {field('protocol_metadata.language_restrictions')}
          </>
        )}
        <Collapsible open={more} onOpenChange={onMore} className="space-y-6">
          <CollapsibleTrigger
            className={`group relative flex items-center gap-1 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}
          >
            <ChevronRight
              className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            {t('protocolSearch', 'more')}
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-6">{MORE.map(field)}</CollapsibleContent>
        </Collapsible>
      </DialogBody>
      <DialogFooter>
        <Button size="sm" onClick={done}>
          {t('protocolSearch', 'done')}
        </Button>
      </DialogFooter>
    </>
  );
}
