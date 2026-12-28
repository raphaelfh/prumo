/**
 * Key terms the AI suggests, which mark nothing until the person uses one. Beside a record they have not
 * answered it says that they wait, and nothing is asked for.
 */
import {X} from 'lucide-react';
import {useId, useRef, type ReactNode, type Ref} from 'react';
import {Link} from 'react-router';

import {EngineProblem} from '@/components/ai/EngineProblem';
import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {useFocusFollows} from '@/hooks/screening/useFocusFollows';
import type {TermPanel} from '@/hooks/screening/useTermPanel';
import {useTermSuggestions, type SuggestionsPlace} from '@/hooks/screening/useTermSuggestions';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {suggestionRunMessage} from '@/lib/screening/termSuggestionText';
import type {SuggestedKeyTerm, TermSuggestionsRead} from '@/services/termSuggestionsService';

import {WordButton} from './TermRow';

export function SuggestKeyTerms({terms}: {terms: TermPanel}) {
  const {place, read} = terms;
  if (!place || !read?.can_add) return null;
  if (!place.isAnswered) return <Waits />;
  return <Suggestions key={place.key} place={place} terms={terms} />;
}

function Section({headingRef, children}: {headingRef?: Ref<HTMLHeadingElement>; children: ReactNode}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col items-start gap-2">
      <h3 id={id} ref={headingRef} tabIndex={-1} className="font-semibold leading-5 outline-hidden">
        {t('keyTerms', 'suggested')}
      </h3>
      {children}
    </section>
  );
}

const Waits = () => (
  <Section>
    <p className="text-muted-foreground">{t('keyTerms', 'suggestWaits')}</p>
  </Section>
);

function Suggestions({place, terms}: {place: SuggestionsPlace; terms: TermPanel}) {
  const suggestions = useTermSuggestions(place, terms.putInUse);
  const {state, run, rows, isBusy, refusal} = suggestions;
  const sendsId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const toWhatStays = () => (buttonRef.current ?? headingRef.current)?.focus();
  const press = useFocusFollows(boxRef, toWhatStays);

  if (!suggestions.isThere || (!state && !suggestions.isUnread)) return null;
  if (state?.answer_first) return <Waits />;

  /** These buttons go as they are pressed: what stays takes the focus first. */
  const again = (act: () => void) => {
    toWhatStays();
    act();
  };
  const stopped = state?.missing ?? state?.engine_problem ?? null;
  const message = run && !isBusy ? suggestionRunMessage(run) : null;
  const isFailed = run?.status === 'failed';

  return (
    <Section headingRef={headingRef}>
      {state?.missing && <Missing what={state.missing} projectId={place.projectId} />}
      {state && !state.missing && state.engine_problem && (
        <EngineProblem
          problem={state.engine_problem}
          projectId={place.projectId}
          again={again}
          onChanged={suggestions.reload}
        />
      )}
      {state && !stopped && (
        <>
          <p id={sendsId} className="text-xs text-muted-foreground">
            {fill(t('keyTerms', 'suggestSends'), {model: state.model ?? ''})}
          </p>
          <Button
            ref={buttonRef}
            type="button"
            variant="outline"
            size="sm"
            className="text-ai"
            aria-describedby={sendsId}
            aria-disabled={isBusy}
            onClick={() => {
              if (!isBusy) suggestions.start();
            }}
          >
            {t('suggest', 'suggest')}
          </Button>
        </>
      )}
      {suggestions.isUnread && (
        <Failed text={t('suggest', 'readFailed')} onRetry={() => again(suggestions.reload)} />
      )}
      {refusal && !isBusy && !stopped && (
        <p role="alert" className="text-destructive">
          {refusal}
        </p>
      )}
      {isFailed && message && !refusal && (
        <Failed text={message} onRetry={stopped ? undefined : () => again(suggestions.start)} />
      )}
      {/* Always there, so that what comes into it is read out. */}
      <div aria-live="polite" className="text-xs text-muted-foreground empty:hidden">
        {isBusy && !suggestions.isUnread && <p>{t('keyTerms', 'suggesting')}</p>}
        {!isBusy && !isFailed && message && <p>{message}</p>}
        {!isBusy && rows.length > 0 && run?.model && <p>{fill(t('suggest', 'madeBy'), {model: run.model})}</p>}
      </div>
      {suggestions.isChoiceLost && (
        <p role="alert" className="text-destructive">
          {t('keyTerms', 'choiceLost')}
        </p>
      )}
      <div ref={boxRef} className="w-full">
        {!isBusy && rows.length > 0 && (
          <ul className="flex flex-col divide-y divide-border/40">
            {rows.map(({candidate, isDismissed}, at) => {
              const word = wordOf(candidate);
              const next = rows[at + 1] ?? rows[at - 1];
              const number = numberOf(terms, candidate);
              return (
                <Candidate
                  key={word}
                  word={word}
                  candidate={candidate}
                  number={number}
                  isDismissed={isDismissed}
                  onUse={press(() => suggestions.putInUse(candidate, number), next && wordOf(next.candidate))}
                  onDismiss={press(() => suggestions.dismiss(candidate), word)}
                  onUndo={press(() => suggestions.bringBack(candidate), word)}
                />
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** Not a word of the list of terms, which may have the same one. */
const wordOf = ({index}: SuggestedKeyTerm) => `suggested:${index}`;

/** The number its criterion has on the page; null once it was reworded or removed. */
const numberOf = (terms: TermPanel, {criterion_text: text, side}: SuggestedKeyTerm) =>
  terms.rows.find((row) => row.side === side && row.text === text)?.number ?? null;

interface CandidateProps {
  word: string;
  candidate: SuggestedKeyTerm;
  number: number | null;
  isDismissed: boolean;
  onUse: () => void;
  onDismiss: () => void;
  onUndo: () => void;
}

function Candidate({word, candidate, number, isDismissed, onUse, onDismiss, onUndo}: CandidateProps) {
  const {text, criterion_text: criterion, reason, count} = candidate;
  const places = count === 1 ? t('keyTerms', 'inOneRecord') : fill(t('keyTerms', 'inRecords'), {n: count.toLocaleString('en-US')});
  return (
    <li data-word={word} className="flex items-start gap-2 py-2 [@media(pointer:coarse)]:min-h-11">
      <div className="min-w-0 flex-1 leading-5 wrap-anywhere">
        <p className={isDismissed ? 'text-muted-foreground' : 'font-medium'}>
          {text}
          {isDismissed && <span className="ml-2 text-xs">{t('keyTerms', 'isDismissed')}</span>}
        </p>
        {!isDismissed && (
          <>
            <p className="text-xs text-muted-foreground">
              {number !== null && <span className="tabular-nums">{number} </span>}
              {criterion} · {places}
            </p>
            {reason && <p className="text-xs">{reason}</p>}
          </>
        )}
      </div>
      {isDismissed ? (
        <WordButton key="undo" label={t('screeningRead', 'undo')} word={text} onClick={onUndo} />
      ) : (
        <div key="choose" className="flex shrink-0 items-center gap-1">
          <WordButton label={t('keyTerms', 'use')} word={text} onClick={onUse} />
          <IconButton
            size="icon-xs"
            label={t('keyTerms', 'dismiss').replace('{{term}}', () => text)}
            icon={<X strokeWidth={1.5} aria-hidden="true" />}
            onClick={onDismiss}
          />
        </div>
      )}
    </li>
  );
}

function Failed({text, onRetry}: {text: string; onRetry?: () => void}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2">
      <p className="text-destructive">{text}</p>
      {onRetry && (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          {t('screeningRead', 'retry')}
        </Button>
      )}
    </div>
  );
}

function Missing({what, projectId}: {what: NonNullable<TermSuggestionsRead['missing']>; projectId: string}) {
  const {isManager, loading} = useProjectMemberRole(projectId);
  return (
    <>
      <p>
        {t('keyTerms', what === 'criteria' ? 'noCriteria' : 'notShared')}{' '}
        {!loading && !isManager && t('keyTerms', 'managerOpens')}
      </p>
      {isManager && (
        <Button asChild variant="outline" size="sm">
          <Link to={`/projects/${projectId}?tab=protocol&section=eligibility`}>{t('keyTerms', 'openProtocol')}</Link>
        </Button>
      )}
    </>
  );
}
