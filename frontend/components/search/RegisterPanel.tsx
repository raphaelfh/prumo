/**
 * Pick concepts of the saved strategy, see what ClinicalTrials.gov finds, then
 * run them as a search of the project. Opening it reads the strategy and sends
 * nothing to the register; the picks are not kept, so closing asks nothing.
 */
import {ChevronRight} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useRef, useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {Label} from '@/components/ui/label';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useRegisterCheck, useRegisterWords, useRunRegister} from '@/hooks/search/useRegisterSearch';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {
  isExpressionRefused,
  isStrategyChanged,
  registerErrorMessage,
  registerTooManyMessage,
  strategyReadMessage,
} from '@/lib/search/searchErrors';
import type {BlocksStrategy} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';
import type {RegisterCheck, RegisterPick} from '@/services/registerSearchService';
import type {SearchStarted} from '@/services/searchService';

/** The most studies one search brings in: `MAX_SEARCH_RECORDS` of the server. */
const MAX_STUDIES = 9_999;

interface RegisterPanelProps {
  projectId: string;
  draft: StrategyDraft;
  /** Switches to the Strategy view. */
  onBuild: () => void;
  onLogIctrp: () => void;
  onStarted: (started: SearchStarted) => void;
  onClose: () => void;
}

export function RegisterPanel(props: RegisterPanelProps) {
  const {draft, onBuild, onLogIctrp, onClose} = props;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const {page, document: strategy, loadError} = draft;

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 border-b border-border/40 pb-3 wrap-anywhere">
      <div className="flex max-w-[36em] items-center justify-between gap-3">
        <h2
          ref={heading}
          id={`${id}-title`}
          tabIndex={-1}
          className={cn(SECTION_HEADING, 'focus-visible:outline-2 focus-visible:outline-ring')}
        >
          {t('register', 'title')}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('common', 'close')}
        </Button>
      </div>

      {!page ? (
        loadError ? (
          <ErrorState
            title={t('strategy', 'loadErrorTitle')}
            message={strategyReadMessage(loadError)}
            onRetry={draft.reload}
          />
        ) : (
          <StrategySkeleton />
        )
      ) : strategy?.mode === 'blocks' ? (
        <ConceptSearch {...props} strategy={strategy} />
      ) : strategy ? (
        <p className="max-w-[36em]">{t('register', 'needsConcepts')}</p>
      ) : (
        <div className="max-w-[36em]">
          <p>{t('register', 'noStrategy')}</p>
          <Button variant="link" size="xs" className="-ml-2" onClick={onBuild}>
            {t('strategy', 'build')}
          </Button>
        </div>
      )}

      <div className="max-w-[36em] space-y-1">
        <p>{t('register', 'oneRegister')}</p>
        <Button variant="outline" size="sm" onClick={onLogIctrp}>
          {t('register', 'logIctrp')}
        </Button>
        <p className="text-muted-foreground">{t('register', 'credit')}</p>
      </div>
    </section>
  );
}

/** What a check was about: the picks and the version, whatever the order. */
const keyOf = ({strategy_version, concept_ids}: RegisterPick) =>
  JSON.stringify([strategy_version, [...concept_ids].sort()]);

function ConceptSearch(props: RegisterPanelProps & {strategy: BlocksStrategy}) {
  const {projectId, draft, strategy, onBuild, onStarted} = props;
  const id = useId();
  const [picked, setPicked] = useState<string[]>([]);
  const check = useRegisterCheck(projectId);
  const words = useRegisterWords(projectId);
  const run = useRunRegister(projectId);

  const version = draft.saved?.row_version;
  // A tick of a concept that is gone does not count.
  const concept_ids = strategy.concepts.filter((concept) => picked.includes(concept.id)).map((concept) => concept.id);
  const pick = version === undefined ? null : {strategy_version: version, concept_ids};
  const result = check.data;
  const outdated =
    result !== undefined && (!pick || !check.variables || keyOf(check.variables) !== keyOf(pick));
  const tooMany = result !== undefined && result.count > MAX_STUDIES;
  const canCheck = !draft.unsaved && concept_ids.length > 0;
  const canRun = canCheck && result !== undefined && !outdated && !tooMany;
  const sent = result?.words.map((word) => word.text) ?? [];
  const restLeft =
    !outdated && !words.asking && sent.some((text) => words.countOf(text)?.status !== 'counted');

  // A newer strategy, by a save here or elsewhere: nothing more is asked about the older one.
  const stopWords = useEffectEvent(() => words.stop());
  useEffect(() => {
    stopWords();
  }, [version]);

  const readAgainIfChanged = (error: unknown) => {
    if (isStrategyChanged(error)) draft.reload();
  };
  const toggle = (conceptId: string, on: boolean) => {
    words.stop();
    // What was said of the other picks is over. A run under way keeps its own.
    if (check.error) check.reset();
    if (!run.isBusy) run.reset();
    setPicked((current) => (on ? [...current, conceptId] : current.filter((one) => one !== conceptId)));
  };
  const sendCheck = () => {
    if (!pick || check.isPending || run.isBusy) return;
    run.reset();
    const turn = words.stop();
    check.mutate(pick, {
      onSuccess: (read) =>
        words.ask(
          read.words.map((word) => word.text),
          turn,
        ),
      onError: readAgainIfChanged,
    });
  };
  const sendRun = () => {
    if (!pick || run.isBusy) return;
    run.mutate(pick, {onSuccess: onStarted, onError: readAgainIfChanged});
  };

  // A refused expression points into the strategy that was sent by place: once that one is edited
  // or replaced, the place may hold another word.
  const stillHolds = (error: Error | null, asked: RegisterPick | undefined) =>
    isExpressionRefused(error) && (draft.unsaved || asked?.strategy_version !== version) ? null : error;
  const runError = stillHolds(run.error, run.variables);
  const checkError = stillHolds(check.error, check.variables);
  const error = runError
    ? registerErrorMessage(runError, draft, 'run')
    : checkError
      ? registerErrorMessage(checkError, draft, 'check')
      : words.error && registerErrorMessage(words.error, draft, 'words');

  return (
    <div className="max-w-[36em] space-y-3">
      <div className="space-y-1 text-muted-foreground">
        <p>{t('register', 'receiver')}</p>
        <p>{t('register', 'synonyms')}</p>
        <p>{t('register', 'limitsNotSent')}</p>
      </div>

      <fieldset aria-describedby={`${id}-help`} className="space-y-1.5">
        <legend className="font-medium text-foreground">{t('register', 'pick')}</legend>
        <p id={`${id}-help`} className="text-muted-foreground">
          {t('register', 'pickHelp')}
        </p>
        {strategy.concepts.map((concept) => (
          <div key={concept.id} className="flex items-center gap-2">
            <Checkbox
              id={`${id}-${concept.id}`}
              checked={picked.includes(concept.id)}
              onCheckedChange={(on) => toggle(concept.id, on === true)}
            />
            <Label htmlFor={`${id}-${concept.id}`} className="min-w-0 font-normal">
              {concept.name}
            </Label>
          </div>
        ))}
      </fieldset>

      {result && (
        <CheckResult
          result={result}
          outdated={outdated}
          tooMany={tooMany}
          limitId={`${id}-limit`}
          words={words}
          onBuild={onBuild}
        />
      )}
      {restLeft && (
        <Button variant="ghost" size="xs" onClick={() => words.ask(sent)}>
          {t('register', 'checkRest')}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}

      <div className="space-y-1">
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!canCheck}
            // aria-disabled while busy: a disabled button would drop the focus it holds.
            aria-disabled={check.isPending || run.isBusy}
            onClick={sendCheck}
          >
            {t('register', check.isPending ? 'checking' : 'check')}
          </Button>
          <Button
            size="sm"
            disabled={!canRun}
            aria-disabled={run.isBusy}
            aria-describedby={draft.unsaved ? `${id}-unsaved` : tooMany ? `${id}-limit` : undefined}
            onClick={sendRun}
          >
            {t('register', run.isBusy ? 'running' : 'run')}
          </Button>
        </div>
        {draft.unsaved && (
          <p id={`${id}-unsaved`} className="text-muted-foreground">
            {t('register', 'saveFirst')}
          </p>
        )}
      </div>
    </div>
  );
}

const studies = (count: number) =>
  count === 1 ? t('register', 'foundOne') : fill(t('register', 'found'), {n: count.toLocaleString('en-US')});

interface CheckResultProps {
  result: RegisterCheck;
  outdated: boolean;
  tooMany: boolean;
  limitId: string;
  words: ReturnType<typeof useRegisterWords>;
  onBuild: () => void;
}

/** The count, each word on its own, and what is not sent as written. */
function CheckResult({result, outdated, tooMany, limitId, words, onBuild}: CheckResultProps) {
  const wordStatus = (text: string) => {
    const counted = words.countOf(text);
    if (counted?.status === 'counted' && counted.count !== null) {
      return counted.count === 0 ? t('register', 'unknownWord') : studies(counted.count);
    }
    return t('register', words.asking && !counted ? 'checking' : 'wordNotChecked');
  };
  const sent = [...new Set(result.words.map((word) => word.text))];

  return (
    <div className="space-y-2">
      <div role="status" className="space-y-1">
        {outdated && <p className="font-medium text-foreground">{t('register', 'outdated')}</p>}
        <div className={cn('space-y-2', outdated && 'opacity-60')}>
          <p className="font-medium tabular-nums text-foreground">{studies(result.count)}</p>
          {tooMany && (
            <div id={limitId} className="text-foreground">
              <p>{registerTooManyMessage(result.count, MAX_STUDIES)}</p>
              <p>{t('register', 'tooManySplit')}</p>
            </div>
          )}
          <ul className="space-y-0.5">
            {sent.map((text) => (
              <li key={text} className="flex flex-wrap justify-between gap-x-3">
                <span className="min-w-0">{text}</span>
                <span className="tabular-nums text-muted-foreground">{wordStatus(text)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {result.left_out.length > 0 && (
        <div>
          <p>{t('register', 'leftOut')}</p>
          <ul className="text-muted-foreground">
            {result.left_out.map((word) => (
              <li key={`${word.concept_id}:${word.text}`}>{word.text}</li>
            ))}
          </ul>
          <Button variant="link" size="xs" className="-ml-2" onClick={onBuild}>
            {t('register', 'writeWords')}
          </Button>
        </div>
      )}
      {result.as_phrase.length > 0 && (
        <div>
          <p>{t('register', 'asPhrase')}</p>
          <ul className="text-muted-foreground">
            {result.as_phrase.map((word) => (
              <li key={`${word.concept_id}:${word.text}`}>{word.text}</li>
            ))}
          </ul>
        </div>
      )}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="xs" className="group -ml-2 text-muted-foreground">
            <ChevronRight
              className="transition-transform group-data-[state=open]:rotate-90"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            {t('register', 'showExpression')}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">{result.expression}</p>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
