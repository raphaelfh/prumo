/**
 * Pick concepts of the strategy in the protocol, else of the one in Search, see
 * what ClinicalTrials.gov finds, then run them as a search of the project.
 * Opening it reads the strategy and sends nothing to the register; the picks
 * are not kept, so closing asks nothing.
 */
import {ChevronRight} from 'lucide-react';
import {useEffect, useEffectEvent, useId, useRef, useState, type RefObject} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {LINE_LINK} from '@/components/protocol/draftCopy';
import {MayGo} from '@/components/search/MayGo';
import type {Unread} from '@/components/search/PubmedPlan';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {Label} from '@/components/ui/label';
import {TOUCH_LABEL} from '@/components/ui/touch';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useForgetRunOnClose} from '@/hooks/search/useHeldRun';
import {useRegisterCheck, useRegisterWords, type useRunRegister} from '@/hooks/search/useRegisterSearch';
import type {StrategyReading} from '@/hooks/search/useStrategyRead';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import type {RegisterReading} from '@/lib/search/registerReading';
import {
  isExpressionRefused,
  isStrategyChanged,
  isTooLarge,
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
  /** The strategy whose concepts are offered, by `registerReading`. */
  reading: StrategyReading;
  from: RegisterReading['from'];
  /** Check and Run are off, and the ticks stay. */
  held: boolean;
  /** While it is open the panel is the place that says it. */
  unread: Unread | null;
  /** Opens the Search view of the protocol. */
  onBuild: () => void;
  onLogIctrp: () => void;
  /** Held by the section: a run must not go with the panel. */
  run: ReturnType<typeof useRunRegister>;
  /** May be called after the panel closed. */
  onStarted: (started: SearchStarted) => void;
  onClose: () => void;
}

export function RegisterPanel(props: RegisterPanelProps) {
  const {reading, from, run, unread, onBuild, onLogIctrp, onClose} = props;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  useForgetRunOnClose(run);
  const {page, document: strategy, loadError} = reading;
  // A button that goes gives the title the focus it held.
  const focusTitle = () => heading.current?.focus();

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
      {page && strategy && (
        <p className="max-w-[36em] text-muted-foreground">
          {t('register', from === 'protocol' ? 'fromProtocol' : 'fromWorking')}
        </p>
      )}

      {!page ? (
        loadError ? (
          <div role="alert" id={unread?.id}>
            <MayGo onGone={focusTitle} className="block">
              <ErrorState
                title={t('strategy', 'loadErrorTitle')}
                message={strategyReadMessage(loadError)}
                onRetry={reading.reload}
              />
            </MayGo>
          </div>
        ) : (
          <StrategySkeleton />
        )
      ) : strategy?.mode === 'blocks' ? (
        <ConceptSearch {...props} strategy={strategy} unreadId={unread?.id} />
      ) : strategy ? (
        <p className="max-w-[36em]">{t('register', 'needsConcepts')}</p>
      ) : (
        <div className="max-w-[36em]">
          <p>{t('register', 'noStrategy')}</p>
          <Button variant="link" size="xs" className={LINE_LINK} onClick={onBuild}>
            {t('strategy', 'build')}
          </Button>
        </div>
      )}
      {unread && (page || !loadError) && (
        <div role="alert" className="flex max-w-[36em] flex-wrap items-center gap-x-2 text-destructive">
          <p id={unread.id}>{unread.text}</p>
          <MayGo onGone={focusTitle}>
            <Button variant="ghost" size="xs" onClick={unread.onRetry}>
              {t('search', 'retry')}
            </Button>
          </MayGo>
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

interface ConceptSearchProps extends RegisterPanelProps {
  strategy: BlocksStrategy;
  /** The id of the words that say why both buttons are off. */
  unreadId: string | undefined;
}

function ConceptSearch(props: ConceptSearchProps) {
  const {projectId, reading, held, strategy, unreadId, run, onBuild, onStarted} = props;
  const id = useId();
  const [picked, setPicked] = useState<string[]>([]);
  const check = useRegisterCheck(projectId);
  const words = useRegisterWords(projectId);
  // *Check the other words* was pressed: it stays while they are asked, with the focus it holds.
  const [askedRest, setAskedRest] = useState(false);
  const resultRegion = useRef<HTMLDivElement>(null);

  const version = reading.saved?.row_version;
  // A tick of a concept that is gone does not count.
  const concept_ids = strategy.concepts.filter((concept) => picked.includes(concept.id)).map((concept) => concept.id);
  const pick = version === undefined ? null : {strategy_version: version, concept_ids};
  const result = check.data;
  const isOfThePicks = (asked: RegisterPick | undefined) =>
    asked !== undefined && pick !== null && keyOf(asked) === keyOf(pick);
  const outdated =
    result !== undefined &&
    (!isOfThePicks(check.variables) || check.variables?.strategy_version === run.refusedVersion);
  const tooMany = result !== undefined && result.count > MAX_STUDIES;
  const canCheck = !reading.unsaved && concept_ids.length > 0;
  const canRun = canCheck && result !== undefined && !outdated && !tooMany;
  const sent = result?.words.map((word) => word.text) ?? [];
  const stoppedAt = (status: 'failed' | 'not_counted') => sent.some((text) => words.countOf(text)?.status === status);
  const restLeft =
    !outdated && (words.asking ? askedRest : sent.some((text) => words.countOf(text)?.status !== 'counted'));
  const whyLeft =
    !restLeft || words.asking || words.error
      ? null
      : stoppedAt('failed')
        ? 'wordsFailed'
        : stoppedAt('not_counted')
          ? 'wordsLater'
          : null;

  // The button goes once every word is counted: the focus it held goes to the result.
  const restWasLeft = useRef(false);
  useEffect(() => {
    const gone = restWasLeft.current && !restLeft;
    restWasLeft.current = restLeft;
    if (gone && document.activeElement === document.body) focusableUntilBlur(resultRegion.current)?.focus();
  }, [restLeft]);

  // A newer strategy, by a save here or elsewhere: nothing more is asked about the older one.
  const stopWords = useEffectEvent(() => words.stop());
  useEffect(() => {
    stopWords();
  }, [version]);

  const readAgainIfChanged = (error: unknown) => {
    if (isStrategyChanged(error)) reading.reload();
  };
  const toggle = (conceptId: string, on: boolean) => {
    words.stop();
    // What was said of the other picks is over. A run under way keeps its own.
    if (check.error) check.reset();
    if (!run.isBusy) run.reset();
    setPicked((current) => (on ? [...current, conceptId] : current.filter((one) => one !== conceptId)));
  };
  const sendCheck = () => {
    if (!pick || held || check.isPending || run.isBusy) return;
    run.reset();
    setAskedRest(false);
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
    if (!pick || held || run.isBusy) return;
    // Refused or lost: what was read may be old.
    run.mutate(pick, {onSuccess: onStarted, onError: () => void reading.reload()});
  };

  const askRest = () => {
    if (words.asking) return;
    setAskedRest(true);
    words.ask(sent);
  };

  // A refused expression points into the strategy that was sent by place: once that one is edited
  // or replaced, the place may hold another word.
  const stillHolds = (error: Error | null, asked: RegisterPick | undefined) =>
    isExpressionRefused(error) && (reading.unsaved || asked?.strategy_version !== version) ? null : error;
  // How many studies there were is about those picks of that strategy only.
  const runError =
    isTooLarge(run.error) && (reading.unsaved || !isOfThePicks(run.variables))
      ? null
      : stillHolds(run.error, run.variables);
  // A refusal that arrives after the picks changed is not about the ones on screen. That the
  // strategy changed is: it is what makes them another version.
  const checkError =
    isStrategyChanged(check.error) || isOfThePicks(check.variables) ? stillHolds(check.error, check.variables) : null;
  const error = runError
    ? registerErrorMessage(runError, reading, 'run')
    : checkError
      ? registerErrorMessage(checkError, reading, 'check')
      : words.error && registerErrorMessage(words.error, reading, 'words');

  return (
    <div className="max-w-[36em] space-y-3">
      <div className="space-y-1 text-muted-foreground">
        <p>{t('register', 'receiver')}</p>
        <p>{t('register', 'synonyms')}</p>
        <p>{t('register', 'limitsNotSent')}</p>
      </div>

      <fieldset aria-describedby={`${id}-help`} className="space-y-1.5 [@media(pointer:coarse)]:space-y-0">
        <legend className="font-medium text-foreground">{t('register', 'pick')}</legend>
        <p id={`${id}-help`} className="text-muted-foreground">
          {t('register', 'pickHelp')}
        </p>
        {strategy.concepts.map((concept) => (
          <div key={concept.id} className="flex items-center gap-2 [@media(pointer:coarse)]:min-h-11">
            <Checkbox
              id={`${id}-${concept.id}`}
              checked={picked.includes(concept.id)}
              onCheckedChange={(on) => toggle(concept.id, on === true)}
            />
            <Label htmlFor={`${id}-${concept.id}`} className={cn(TOUCH_LABEL, 'min-w-0 font-normal leading-normal')}>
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
          regionRef={resultRegion}
          words={words}
          onBuild={onBuild}
        />
      )}
      {restLeft && (
        <div className="flex flex-wrap items-center gap-x-2">
          <Button
            variant="ghost"
            size="xs"
            aria-disabled={words.asking}
            aria-describedby={whyLeft ? `${id}-left` : undefined}
            onClick={askRest}
          >
            {t('register', 'checkRest')}
          </Button>
          {whyLeft && (
            <p id={`${id}-left`} role="status" className="text-foreground">
              {t('register', whyLeft)}
            </p>
          )}
        </div>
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
            // aria-disabled while busy or held: a disabled button would drop the focus it holds.
            aria-disabled={held || check.isPending || run.isBusy}
            aria-describedby={unreadId}
            onClick={sendCheck}
          >
            {t('register', check.isPending ? 'checking' : 'check')}
          </Button>
          <Button
            size="sm"
            disabled={!canRun}
            aria-disabled={held || run.isBusy}
            aria-describedby={unreadId ?? (reading.unsaved ? `${id}-unsaved` : tooMany ? `${id}-limit` : undefined)}
            onClick={sendRun}
          >
            {t('register', run.isBusy ? 'running' : 'run')}
          </Button>
        </div>
        {reading.unsaved && (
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
  /** Takes the focus of a button that goes. */
  regionRef: RefObject<HTMLDivElement | null>;
  words: ReturnType<typeof useRegisterWords>;
  onBuild: () => void;
}

/** The count, each word on its own, and what is not sent as written. */
function CheckResult({result, outdated, tooMany, limitId, regionRef, words, onBuild}: CheckResultProps) {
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
      <div ref={regionRef} role="status" className="space-y-1">
        {outdated && <p className="font-medium text-foreground">{t('register', 'outdated')}</p>}
        {/* Ink, not opacity: what is about an earlier check still reads. */}
        <div className={cn('space-y-2', outdated && '**:text-muted-foreground')}>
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
          <Button variant="link" size="xs" className={LINE_LINK} onClick={onBuild}>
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
          <Button variant="ghost" size="xs" className="group -ml-2 text-muted-foreground data-[state=open]:text-foreground">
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
