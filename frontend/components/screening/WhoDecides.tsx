/**
 * Who decides, per phase (spec 3.4). Nothing stored preselects one person. A
 * changed choice asks the server what it would move, and Save waits for that;
 * with extraction or quality data on the line the change is confirmed first,
 * and the first save also offers to mark those articles as selected outside prumo.
 * The tick that lets the AI also read every record shows its offer, which the save agrees to. "One person,
 * AI first" is one person with the AI, whose match and suggestion come before the answer: the tick goes.
 * "AI only" is a choice here only once it is stored: a manager takes it on the page of a random check.
 * A refused save refetches, and what the person picked stays picked.
 * Who cannot manage, and everybody while a random check is open, reads the same sentences from the config (`WhoDecidesRead`):
 * the policy endpoints are a manager's.
 */
import {useId, useState, type FormEvent, type ReactNode} from 'react';
import {toast} from 'sonner';

import {GuardedLink} from '@/components/layout/GuardedLink';
import {AppDialog} from '@/components/patterns/AppDialog';
import {ErrorState} from '@/components/patterns/ErrorState';
import {SettingsActions, SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {RadioGroup, RadioGroupItem} from '@/components/ui/radio-group';
import {
  useScreeningPolicy,
  useScreeningPolicyPreview,
  useSetScreeningPolicy,
} from '@/hooks/screening/useScreeningPolicy';
import {useAiCheck} from '@/hooks/screening/useAiCheck';
import {useAiOffer} from '@/hooks/screening/useScreeningAi';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {acceptedLines} from '@/lib/screening/aiDecides';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {isAiFirstChosen, isAiMatchChosen, whoDecides} from '@/lib/screening/home';
import {cn} from '@/lib/utils';
import type {
  ScreeningConfigRead,
  ScreeningPhasePreview,
  ScreeningPolicyChange,
  ScreeningPolicyPreview,
  ScreeningPolicyRead,
} from '@/services/screeningService';
import type {SaveOutcome} from '@/stores/leaveGuard';

import {ConsentOffer} from './ai/ConsentOffer';
import {CriteriaLink, LINK, OfferProblem} from './ai/OfferProblem';
import {LoadingState} from './ScreeningParts';
import {useSetupPlace} from './title/setupPlace';
import {NO_CHOICE, useGuardChoice, useWhoDecidesChoice} from './whoDecidesChoice';

type Decides = ScreeningPolicyChange['title_abstract'];
type Phase = keyof ScreeningPolicyChange;
/** What a line stands for: with AI first, who decides and what the AI shows are one choice. */
type Line = Decides | 'ai_first';

const PHASES = {
  title_abstract: {
    title: 'whoTaTitle',
    one_person: 'whoOnePersonTa',
    two_people: 'whoTwoPeopleTa',
    options: ['one_person', 'ai_first', 'two_people', 'ai_only'],
  },
  full_text: {
    title: 'whoFtTitle',
    one_person: 'whoOnePersonFt',
    two_people: 'whoTwoPeopleFt',
    options: ['one_person', 'two_people', 'none'],
  },
} as const;

const OPTION_KEY = {
  one_person: 'whoOnePerson',
  two_people: 'whoTwoPeople',
  none: 'whoNoFullText',
  ai_only: 'whoAiOnly',
} as const;
const lineText = (line: Line) => (line === 'ai_first' ? t('screeningAi', 'first') : t('screening', OPTION_KEY[line]));

/** What stands under the line that is taken. */
function lineAbout(phase: Phase, line: Line): string | null {
  if (line === 'none') return null;
  if (line === 'ai_only') return t('screeningAiOnly', 'about');
  if (line === 'ai_first') return t('screeningAi', 'firstAbout');
  return t('screening', PHASES[phase][line]);
}

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

interface PhaseChoiceProps {
  phase: Phase;
  value: Line;
  /** The line that is stored; none before the first choice. */
  stored: Line | undefined;
  read: ScreeningPolicyRead;
  disabled: boolean;
  /** Left out where the server has no AI first. */
  aiFirst?: {isWithoutCriteria: boolean; about: ReactNode};
  /** Under AI only. */
  aiOnlyAbout?: ReactNode;
  /** The AI decides alone at title and abstract, or something it kept stands. */
  isHeldByAi?: boolean;
  onChange: (value: Line) => void;
  /** Under the list. */
  children?: ReactNode;
}

/** One phase's radio list; guidance shows under the chosen line, a reason under one that is off. */
function PhaseChoice({phase, value, stored, read, disabled, aiFirst, aiOnlyAbout, isHeldByAi, onChange, children}: PhaseChoiceProps) {
  const idPrefix = useId();
  const {title} = PHASES[phase];
  const options = PHASES[phase].options.filter(
    (option) => (option !== 'ai_first' || aiFirst !== undefined) && (option !== 'ai_only' || stored === 'ai_only'),
  );
  const tooFew = read.reviewer_capable < 2;

  /** Why the option cannot be taken; a stored one can always be gone back to. */
  const blocked = (option: Line) => {
    if (option === stored) return null;
    if (option === 'two_people' && tooFew) return t('screening', 'whoNeedsTwoMembers');
    if (option === 'ai_first' && aiFirst?.isWithoutCriteria) return t('screeningAi', 'noCriteria');
    if (option === 'none' && !read.can_remove_full_text) {
      return isHeldByAi ? t('screeningAiOnly', 'stepStays') : t('screening', 'whoStepStays');
    }
    return null;
  };

  return (
    <SettingsGroup title={t('screening', title)}>
      <RadioGroup
        aria-label={t('screening', title)}
        value={value}
        onValueChange={(next) => onChange(next as Line)}
        disabled={disabled}
        className="gap-1.5"
      >
        {options.map((option) => {
          const itemId = `${idPrefix}-${option}`;
          const reason = blocked(option);
          const note = reason ?? (option === value ? lineAbout(phase, option) : null);
          return (
            <div key={option} className="flex items-start gap-2 [@media(pointer:coarse)]:min-h-11">
              <RadioGroupItem
                id={itemId}
                value={option}
                disabled={disabled || reason !== null}
                aria-describedby={note ? `${itemId}-note` : undefined}
                // 44px to a finger, in a row as tall: the options do not take each other's taps.
                className="mt-0.5 [@media(pointer:coarse)]:after:-inset-[15px]"
              />
              <div className="min-w-0">
                <label htmlFor={itemId} className={cn('block text-[13px]', reason && 'text-muted-foreground')}>
                  {lineText(option)}
                </label>
                {note && (
                  <p id={`${itemId}-note`} className="text-xs text-muted-foreground">
                    {note}
                  </p>
                )}
                {option === 'two_people' && reason !== null && (
                  <div className="text-[13px]">
                    {/* This form is a manager's, and only managers invite. */}
                    <GuardedLink to={{search: '?tab=settings&section=team'}} className={LINK}>
                      {t('invitations', 'formTitle')}
                    </GuardedLink>
                  </div>
                )}
                {option === 'ai_first' && reason !== null && (
                  <div className="text-[13px]">
                    <CriteriaLink />
                  </div>
                )}
                {option === 'ai_only' && value === 'ai_only' && aiOnlyAbout}
                {option === 'ai_first' && aiFirst?.about && <div className="mt-1.5">{aiFirst.about}</div>}
                {phase === 'full_text' && option === 'one_person' && value === 'one_person' && !tooFew && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="mt-1 block"
                    disabled={disabled}
                    onClick={() => {
                      // This button goes away: keep the keyboard on what it chose.
                      document.getElementById(`${idPrefix}-two_people`)?.focus();
                      onChange('two_people');
                    }}
                  >
                    {t('screening', 'whoUseTwoPeople')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </RadioGroup>
      {children}
    </SettingsGroup>
  );
}

/** Who let the AI decide alone, and when; a later check that nobody accepted changes nothing of it. */
function LetBy({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const {isOpen} = useSetupPlace();
  const {data: check} = useAiCheck(projectId, config, isOpen);
  if (!check?.in_force) return null;
  return acceptedLines(check.in_force).map((line) => (
    <p key={line} className="text-xs text-muted-foreground">
      {line}
    </p>
  ));
}

/** The choices in the form's own words, with no control. */
export function WhoDecidesRead({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const decides = whoDecides(config);
  if (decides.title_abstract === null) {
    return <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'nobodyChose')}</p>;
  }
  return (['title_abstract', 'full_text'] as const).map((phase) => {
    const {title} = PHASES[phase];
    const isFirst = phase === 'title_abstract' && isAiFirstChosen(config);
    const value: Line = isFirst ? 'ai_first' : (decides[phase] ?? 'none');
    const about = lineAbout(phase, value);
    return (
      <section key={phase} aria-label={t('screening', title)} className="mt-4 first:mt-0">
        <SettingsGroup title={t('screening', title)}>
          <p className="text-[13px] text-foreground">{lineText(value)}</p>
          {about && <p className="text-xs text-muted-foreground">{about}</p>}
          {value === 'ai_only' && <LetBy projectId={projectId} config={config} />}
          {phase === 'title_abstract' && !isFirst && value !== 'ai_only' && isAiMatchChosen(config) && (
            <p className="text-[13px] text-foreground">{t('screeningAi', 'tick')}</p>
          )}
        </SettingsGroup>
      </section>
    );
  });
}

function counted(
  n: number,
  one: 'previewStayOne' | 'previewStopWaitingOne' | 'previewReopenOne',
  many: 'previewStay' | 'previewStopWaiting' | 'previewReopen',
): string | null {
  if (n === 0) return null;
  return n === 1 ? t('screening', one) : fill(t('screening', many), {n});
}

/** One phase's sentences; empty when the change moves nothing in it. */
function moves(phase: ScreeningPhasePreview): string {
  return [
    counted(phase.decided_stay, 'previewStayOne', 'previewStay'),
    counted(phase.stop_waiting, 'previewStopWaitingOne', 'previewStopWaiting'),
    counted(phase.reopen, 'previewReopenOne', 'previewReopen'),
  ]
    .filter(Boolean)
    .join(' ');
}

function PreviewLines({preview}: {preview: ScreeningPolicyPreview}) {
  const lines = [
    {key: 'previewTa', text: moves(preview.title_abstract)},
    {key: 'previewFt', text: moves(preview.full_text)},
  ] as const;
  return lines
    .filter(({text}) => text)
    .map(({key, text}) => <p key={key}>{fill(t('screening', key), {text})}</p>);
}

function AffectedDialog({
  preview,
  starting,
  mark,
  onMarkChange,
  open,
  onClose,
  onConfirm,
}: {
  preview: ScreeningPolicyPreview;
  /** Nothing is stored yet: saving starts screening. */
  starting: boolean;
  mark: boolean;
  onMarkChange: (mark: boolean) => void;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const markId = useId();
  const {affected, affected_titles: titles} = preview;
  const [one, many] = starting
    ? (['startScreeningNoticeOne', 'startScreeningNotice'] as const)
    : (['affectedNoticeOne', 'affectedNotice'] as const);
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t('screening', starting ? 'startScreeningTitle' : 'confirmChangeTitle')}
      description={affected === 1 ? t('screening', one) : fill(t('screening', many), {n: affected})}
      confirmLabel={t('screening', 'configureSave')}
      onConfirm={onConfirm}
    >
      {/* Above the titles: it is on by default, so it must be seen without scrolling. */}
      {starting && (
        <div className="mb-3 flex items-start gap-2">
          <Checkbox
            id={markId}
            checked={mark}
            onCheckedChange={(next) => onMarkChange(next === true)}
            className="mt-0.5"
          />
          <label htmlFor={markId} className="min-w-0 text-[13px]">
            {t('screening', affected === 1 ? 'markSelectedOne' : 'markSelected')}
          </label>
        </div>
      )}
      <ul className="flex flex-col gap-0.5 text-[13px]">
        {titles.map((title, index) => (
          // Two articles can share a title; the list is never reordered.
          <li key={index}>{title}</li>
        ))}
      </ul>
      {affected > titles.length && (
        <p className="mt-1 text-xs text-muted-foreground">
          {fill(t('screening', 'affectedMore'), {n: affected - titles.length})}
        </p>
      )}
    </AppDialog>
  );
}

interface AiTickProps {
  isOn: boolean;
  /** There is nothing to read the records with. */
  isWithoutCriteria: boolean;
  disabled: boolean;
  onChange: (isOn: boolean) => void;
  /** What turning it on lets the AI read. */
  children: ReactNode;
}

/** Whether the AI also reads every record. */
function AiTick({isOn, isWithoutCriteria, disabled, onChange, children}: AiTickProps) {
  const id = useId();
  const isWithout = !isOn && isWithoutCriteria;
  return (
    <div className="mt-3 flex items-start gap-2 [@media(pointer:coarse)]:min-h-11">
      <Checkbox
        id={id}
        checked={isOn}
        // Not the native `disabled`, which would drop the focus while the save runs.
        aria-disabled={disabled || isWithout}
        aria-describedby={isOn || isWithout ? `${id}-note` : undefined}
        onCheckedChange={(next) => {
          if (!disabled && !isWithout) onChange(next === true);
        }}
        className="mt-0.5 aria-disabled:opacity-50"
      />
      <div className="flex min-w-0 flex-col items-start gap-1">
        <label htmlFor={id} className={cn('block text-[13px]', isWithout && 'text-muted-foreground')}>
          {t('screeningAi', 'tick')}
        </label>
        {(isOn || isWithout) && (
          <p id={`${id}-note`} className="text-xs text-muted-foreground">
            {t('screeningAi', isOn ? 'tickAbout' : 'noCriteria')}
          </p>
        )}
        {isWithout && (
          <div className="text-[13px]">
            <CriteriaLink />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function PolicyForm({projectId, config, read}: {projectId: string; config: ScreeningConfigRead; read: ScreeningPolicyRead}) {
  const kept = useWhoDecidesChoice();
  const {choice, setChoice} = kept;
  const {picked} = choice;
  const [confirming, setConfirming] = useState(false);
  // Held here, not in the dialog: it outlives the preview that a refused save refetches.
  const [mark, setMark] = useState(true);
  const starting = !read.title_abstract;
  const change: ScreeningPolicyChange = {
    title_abstract: picked.title_abstract ?? read.title_abstract?.decides ?? 'one_person',
    full_text: picked.full_text ?? read.full_text?.decides ?? 'one_person',
  };
  const changed =
    change.title_abstract !== read.title_abstract?.decides || change.full_text !== read.full_text?.decides;
  const preview = useScreeningPolicyPreview(projectId, changed ? change : null);
  const save = useSetScreeningPolicy(projectId);
  const current = changed && !preview.isFetching && !preview.isError ? preview.data : undefined;

  const {isOpen} = useSetupPlace();
  const storedAi = read.title_abstract?.ai_match ?? false;
  const storedFirst = storedAi && read.title_abstract?.match_shows === 'before';
  const isFirst = choice.aiFirst ?? storedFirst;
  const isOnly = change.title_abstract === 'ai_only';
  const isAi = isFirst || isOnly || (choice.ai ?? storedAi);
  // An older server sends no such field, and takes none.
  const aiChange = config.ai && isAi !== storedAi ? isAi : null;
  const showsChange = isFirst !== storedFirst;
  const {data: records} = useScreeningRecords(projectId, 'title_abstract', Boolean(config.ai));
  const isWithoutCriteria =
    records !== undefined && records.inclusion_criteria.length + config.exclusion_reasons.length === 0;
  const offer = useAiOffer(projectId, isOpen && aiChange === true);
  const consent = aiChange && !offer.isFetching && !offer.isError ? offer.data?.offer : undefined;
  const isReady =
    (changed || aiChange !== null || showsChange) &&
    (!changed || current !== undefined) &&
    (aiChange !== true || consent !== undefined) &&
    !save.isPending;

  const send = (confirmedAffected: number | null): Promise<SaveOutcome> => {
    setConfirming(false);
    return save
      .mutateAsync({
        ...change,
        expected_title_abstract_id: read.title_abstract?.id ?? null,
        expected_full_text_id: read.full_text?.id ?? null,
        confirmed_affected: confirmedAffected,
        mark_selected: starting && confirmedAffected !== null && mark,
        ...(aiChange === null && !showsChange
          ? {}
          : {
              title_abstract_ai: {
                match: isAi,
                ...(showsChange && {shows: isFirst ? ('before' as const) : ('after' as const)}),
                ...(consent && {consent}),
              },
            }),
      })
      .then(
        // Not the mutation's own callbacks: they are skipped once the person went to a view without this form.
        () => {
          toast.success(t('screening', 'configSavedToast'));
          setChoice((now) => (now === choice ? NO_CHOICE : now));
          return 'saved';
        },
        (error) => {
          if (!isForbidden(error)) toast.error(screeningErrorMessage(error));
          return 'failed';
        },
      );
  };
  // Only what the person chose: before the first choice the form proposes one, which is nothing to lose.
  const hasChosen = choice !== NO_CHOICE && (changed || aiChange !== null || showsChange);
  const asksFirst = current !== undefined && current.affected > 0;
  useGuardChoice(kept, hasChosen, isReady && !asksFirst ? () => send(null) : undefined);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!isReady) return;
    if (asksFirst) setConfirming(true);
    else void send(null);
  };

  if (save.isError && isForbidden(save.error)) {
    return <ErrorState title={t('screening', 'managerOnlyError')} message={screeningErrorMessage(save.error)} />;
  }

  /** What the AI would read, once it is let. */
  const offered = aiChange && (
    <div role="status">
      {consent && <ConsentOffer offer={consent} />}
      {!consent && !offer.isFetching && offer.isError && (
        <OfferProblem projectId={projectId} error={offer.error} onRetry={() => void offer.refetch()} />
      )}
      {offer.isFetching && <p className="text-[13px] text-muted-foreground">{t('screeningAi', 'offerLoading')}</p>}
    </div>
  );
  const firstAbout =
    offered || (showsChange && <p className="text-[13px] text-foreground">{t('screeningAi', 'firstReads')}</p>);
  const pick = (phase: Phase, line: Line) => {
    const decides = line === 'ai_first' ? 'one_person' : line;
    setChoice((previous) => ({
      ...previous,
      picked: {...previous.picked, [phase]: decides},
      aiFirst: phase === 'title_abstract' ? line === 'ai_first' : previous.aiFirst,
    }));
  };
  // The server that has it says what the match shows.
  const hasFirst = config.ai?.title_abstract.shows !== undefined;

  return (
    <form onSubmit={onSubmit}>
      <PhaseChoice
        phase="title_abstract"
        value={isFirst ? 'ai_first' : change.title_abstract}
        stored={storedFirst ? 'ai_first' : read.title_abstract?.decides}
        read={read}
        disabled={save.isPending}
        aiFirst={hasFirst ? {isWithoutCriteria, about: isFirst ? firstAbout : null} : undefined}
        aiOnlyAbout={<LetBy projectId={projectId} config={config} />}
        onChange={(line) => pick('title_abstract', line)}
      >
        {config.ai && !isFirst && !isOnly && (
          <AiTick isOn={isAi} isWithoutCriteria={isWithoutCriteria} disabled={save.isPending} onChange={(ai) => setChoice((previous) => ({...previous, ai}))}>
            {offered}
          </AiTick>
        )}
      </PhaseChoice>
      <PhaseChoice
        phase="full_text"
        value={change.full_text}
        stored={read.full_text?.decides}
        read={read}
        disabled={save.isPending}
        isHeldByAi={read.ai_needs_full_text}
        onChange={(line) => pick('full_text', line)}
      />
      <div role="status" className="mt-3 flex flex-col gap-0.5 text-[13px] text-muted-foreground empty:mt-0">
        {read.title_abstract?.decides === 'ai_only' && !isOnly && <p>{t('screeningAiOnly', 'endsForGood')}</p>}
        {changed && preview.isFetching && <p>{t('screening', 'previewLoading')}</p>}
        {changed && !preview.isFetching && preview.isError && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive">{t('screening', 'previewError')}</p>
            <Button type="button" variant="outline" size="xs" onClick={() => void preview.refetch()}>
              {t('patterns', 'errorTryAgain')}
            </Button>
          </div>
        )}
        {current && <PreviewLines preview={current} />}
      </div>
      <SettingsActions flush>
        {/* Not the native `disabled`: the closed question returns focus here, while the save runs. */}
        <Button type="submit" size="sm" aria-disabled={!isReady}>
          {t('screening', 'configureSave')}
        </Button>
      </SettingsActions>
      {current && (
        <AffectedDialog
          preview={current}
          starting={starting}
          mark={mark}
          onMarkChange={setMark}
          open={confirming && current.affected > 0}
          onClose={() => setConfirming(false)}
          onConfirm={() => void send(current.affected)}
        />
      )}
    </form>
  );
}

export function WhoDecides({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const query = useScreeningPolicy(projectId);
  if (query.data) return <PolicyForm projectId={projectId} config={config} read={query.data} />;
  if (query.isPending) return <LoadingState />;
  return (
    <ErrorState
      title={t('screening', 'whoLoadError')}
      message={screeningErrorMessage(query.error)}
      onRetry={() => void query.refetch()}
    />
  );
}
