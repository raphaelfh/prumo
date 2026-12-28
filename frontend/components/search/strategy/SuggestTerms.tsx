/**
 * *Suggest terms* of one concept: the button with what it sends, how the run goes, and the box of
 * terms, each of which enters the strategy by a press of its own.
 */
import {ChevronRight} from 'lucide-react';
import {useId, useRef, useState} from 'react';
import {Link} from 'react-router';

import {DISCLOSURE_TRIGGER} from '@/components/search/disclosure';
import {SuggestedTermRow} from '@/components/search/strategy/SuggestedTermRow';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {useClearMyEngine} from '@/hooks/extraction/useLlmEngine';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import type {Suggestions} from '@/hooks/search/useSuggestions';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {MAX_TERMS, type BlocksStrategy, type Term} from '@/lib/search/strategyDocument';
import {runMessage} from '@/lib/search/suggestionMessages';
import {waitingCandidates} from '@/lib/search/suggestionState';
import {cn} from '@/lib/utils';
import type {SuggestionRun, SuggestionsRead, Verdict} from '@/services/suggestionService';

/** The strategy on screen is not the saved one: its save is on its way, failed, or met another version. */
export type Closed = 'saving' | 'failed' | 'conflict' | null;

type Problem = NonNullable<SuggestionsRead['engine_problem']>;

const PROBLEM: Record<Problem, () => string> = {
  MISSING_API_KEY: () => t('suggest', 'noKey'),
  ENGINE_RETIRED: () => t('protocolStart', 'draftEngineRetired'),
  OWN_ENGINE_RETIRED: () => t('protocolStart', 'draftOwnEngineRetired'),
  LLM_ENDPOINT_UNAVAILABLE: () => t('protocolStart', 'draftConnectionUnavailable'),
};

/** What MeSH did not have, and what it did not answer for: never one number. */
function headingLines({unknown_headings: unknown, unchecked_headings: unchecked}: SuggestionRun): string[] {
  return [
    unknown > 0 && fill(t('suggest', unknown === 1 ? 'unknownOne' : 'unknownMany'), {n: unknown}),
    unchecked > 0 && fill(t('suggest', unchecked === 1 ? 'uncheckedOne' : 'uncheckedMany'), {n: unchecked}),
  ].filter((line) => line !== false);
}

/** The way on when the project's engine is gone. The role is read only once somebody asks why. */
function ChooseEngine({projectId, again}: {projectId: string; again: (act: () => void) => void}) {
  const {role, isManager, loading, reload} = useProjectMemberRole(projectId);
  if (loading) return null;
  if (role === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-2">
        <p className="text-destructive">{t('suggest', 'roleUnread')}</p>
        <Button variant="ghost" size="xs" onClick={() => again(() => void reload())}>
          {t('strategy', 'retry')}
        </Button>
      </div>
    );
  }
  if (!isManager) return <p>{t('suggest', 'managerChooses')}</p>;
  return (
    <Button asChild variant="outline" size="sm">
      <Link to={`/projects/${projectId}?tab=settings&section=ai-engine`}>{t('protocolStart', 'draftChooseEngine')}</Link>
    </Button>
  );
}

interface SuggestTermsProps {
  projectId: string;
  concept: BlocksStrategy['concepts'][number];
  suggestions: Suggestions;
  /** The saved version, which is what a run reads. */
  version: number | null;
  closed: Closed;
  /** The concept has all the terms it can hold; `reasonId` is the line that says so. */
  full: boolean;
  reasonId: string | undefined;
  /** Whether the draft took the term. */
  onAdd: (term: Term) => boolean;
}

export function SuggestTerms(props: SuggestTermsProps) {
  const {projectId, concept, suggestions, version, closed, full, reasonId, onAdd} = props;
  const sendsId = useId();
  const unsavedId = useId();
  const titleId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [explained, setExplained] = useState(false);
  const clearMine = useClearMyEngine(projectId);
  const {state} = suggestions;
  if (!state || !suggestions.available) return null;

  const problem = state.engine_problem;
  const run = suggestions.runOf(concept.id);
  const busy = suggestions.starting === concept.id || run?.status === 'running';
  // One start at a time: during another concept's, a press here would not be taken.
  const waits = busy || suggestions.starting !== null || closed !== null || version === null || full;
  // How a run goes is not known once the reads fail: the page says that instead, with a way to read again.
  const unread = suggestions.lostSight(concept.id);
  const working = busy && !unread;
  const unsaved = closed === 'failed' || closed === 'conflict';
  const rows = waitingCandidates(suggestions, concept);
  const refusal = suggestions.refusal?.conceptId === concept.id ? suggestions.refusal.message : null;
  const message = run && !busy ? runMessage(run) : null;
  const failure = run?.status === 'failed' && !refusal ? message : null;

  const press = () => {
    if (waits) return;
    if (problem) setExplained(!explained);
    else suggestions.start(concept.id, version);
  };
  /** These buttons go as they are pressed: the one that stays takes the focus first. */
  const again = (act: () => void) => {
    button.current?.focus();
    act();
  };
  const decide = (from: SuggestionRun, at: number, verdict: Verdict) => {
    // The *Add* of the next row closes with the last free place.
    const adds = verdict === 'accepted' && concept.terms.length + 1 < MAX_TERMS;
    const same = list.current?.querySelectorAll<HTMLElement>(adds ? '[data-add-suggested]' : '[data-dismiss-suggested]');
    (same?.[at + 1] ?? same?.[at - 1] ?? button.current)?.focus();
    suggestions.decide(from, rows[at].index, verdict);
  };

  const described = [state.model && sendsId, unsaved && unsavedId, reasonId].filter(Boolean).join(' ');

  return (
    <div className="grid justify-items-start">
      <Button
        ref={button}
        variant="outline"
        size="sm"
        className="text-ai"
        aria-label={fill(t('suggest', 'suggestFor'), {name: concept.name})}
        aria-describedby={described || undefined}
        aria-disabled={waits}
        aria-expanded={problem ? explained : undefined}
        onClick={press}
      >
        {t('suggest', 'suggest')}
      </Button>
      {state.model && (
        <Collapsible className="mt-1 max-w-[36em] text-xs text-muted-foreground">
          <p id={sendsId}>
            {fill(t('suggest', state.sends_question ? 'sendsQuestionShort' : 'sendsShort'), {model: state.model})}
          </p>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className={DISCLOSURE_TRIGGER}>
              <ChevronRight
                className="transition-transform group-data-[state=open]:rotate-90"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {t('suggest', 'inFull')}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p>
              {fill(t('suggest', state.sends_question ? 'sendsQuestion' : 'sends'), {model: state.model})}{' '}
              {t('suggest', 'thenChecked')}
            </p>
          </CollapsibleContent>
        </Collapsible>
      )}
      {unsaved && (
        <p id={unsavedId} className="mt-1 text-xs text-foreground">
          {t('strategy', 'runClosedUnsaved')}
        </p>
      )}
      {problem && explained && (
        <div className="mt-1 grid justify-items-start gap-1">
          <p>{PROBLEM[problem]()}</p>
          {problem === 'MISSING_API_KEY' ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/settings?tab=integrations">{t('protocolStart', 'draftAddKey')}</Link>
            </Button>
          ) : problem === 'ENGINE_RETIRED' ? (
            <ChooseEngine projectId={projectId} again={again} />
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={clearMine.isPending}
              onClick={() => again(() => clearMine.mutate(undefined, {onSuccess: suggestions.reload}))}
            >
              {t('protocolStart', 'draftUseProjectEngine')}
            </Button>
          )}
          {clearMine.isError && (
            <p role="alert" className="text-destructive">
              {t('protocolStart', 'draftUseProjectEngineFailed')}
            </p>
          )}
        </div>
      )}
      {unread && (
        <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-2">
          <p className="text-destructive">{t('suggest', 'readFailed')}</p>
          <Button variant="ghost" size="xs" onClick={() => again(suggestions.reload)}>
            {t('strategy', 'retry')}
          </Button>
        </div>
      )}
      {refusal && !busy && (
        <p role="alert" className="mt-1 text-destructive">
          {refusal}
        </p>
      )}
      {failure && (
        <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-2">
          <p className="text-destructive">{failure}</p>
          <Button
            variant="ghost"
            size="xs"
            aria-disabled={waits}
            // With an engine problem it shows the way on, and never closes it.
            onClick={() => again(() => (problem ? setExplained(true) : press()))}
          >
            {t('strategy', 'retry')}
          </Button>
        </div>
      )}
      <div className={cn('w-full', rows.length > 0 && 'mt-2 rounded-lg bg-ai/[0.07] p-2')}>
        {/* Always there, so that what comes into it is read out; a status only while it says something. */}
        <div
          aria-live="polite"
          role={busy || run ? 'status' : undefined}
          className="grid gap-0.5 text-xs text-muted-foreground"
        >
          {working && <p>{t('suggest', 'working')}</p>}
          {run && rows.length > 0 && (
            <>
              <p id={titleId} className="text-ai">
                {t('suggest', 'title')}
              </p>
              {run.model && <p>{fill(t('suggest', 'madeBy'), {model: run.model})}</p>}
              <p>{t('suggest', 'countMeans')}</p>
            </>
          )}
          {run?.status === 'nothing' && message && <p>{message}</p>}
          {run && !busy && headingLines(run).map((line) => <p key={line}>{line}</p>)}
        </div>
        {run && rows.length > 0 && (
          <ul ref={list} aria-labelledby={titleId} className="mt-1 grid gap-1">
            {rows.map((candidate, at) => (
              <SuggestedTermRow
                key={candidate.index}
                candidate={candidate}
                addDisabled={full || closed === 'conflict'}
                reasonId={reasonId}
                onAdd={() => {
                  if (onAdd(candidate.term)) decide(run, at, 'accepted');
                }}
                onDismiss={() => decide(run, at, 'dismissed')}
              />
            ))}
          </ul>
        )}
      </div>
      {suggestions.unrecorded(concept.id) && (
        <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-2">
          <p className="text-destructive">{t('suggest', 'notRecorded')}</p>
          <Button variant="ghost" size="xs" onClick={() => again(suggestions.recordAgain)}>
            {t('strategy', 'retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
