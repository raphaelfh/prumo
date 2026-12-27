/**
 * Who decides, per phase (spec 3.4). Nothing stored preselects one person. A
 * changed choice asks the server what it would move, and Save waits for that;
 * with extraction or quality data on the line the change is confirmed first,
 * and the first save also offers to mark those articles as selected outside prumo.
 * A refused save refetches, and what the person picked stays picked.
 * Who cannot manage reads the same sentences from the config (`WhoDecidesRead`):
 * the policy endpoints are a manager's.
 */
import {useId, useState, type FormEvent} from 'react';
import {toast} from 'sonner';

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
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {whoDecides} from '@/lib/screening/home';
import {cn} from '@/lib/utils';
import type {
  ScreeningConfigRead,
  ScreeningPhasePreview,
  ScreeningPolicyChange,
  ScreeningPolicyPreview,
  ScreeningPolicyRead,
} from '@/services/screeningService';

import {LoadingState} from './ScreeningParts';

type Decides = ScreeningPolicyChange['title_abstract'];
type Phase = keyof ScreeningPolicyChange;

const PHASES = {
  title_abstract: {title: 'whoTaTitle', onePerson: 'whoOnePersonTa', options: ['one_person', 'two_people']},
  full_text: {title: 'whoFtTitle', onePerson: 'whoOnePersonFt', options: ['one_person', 'two_people', 'none']},
} as const;

const OPTION_KEY = {one_person: 'whoOnePerson', two_people: 'whoTwoPeople', none: 'whoNoFullText'} as const;

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

interface PhaseChoiceProps {
  phase: Phase;
  value: Decides;
  read: ScreeningPolicyRead;
  disabled: boolean;
  onChange: (value: Decides) => void;
}

/** One phase's radio list; guidance shows under the chosen line, a reason under one that is off. */
function PhaseChoice({phase, value, read, disabled, onChange}: PhaseChoiceProps) {
  const idPrefix = useId();
  const {title, onePerson, options} = PHASES[phase];
  const stored = read[phase]?.decides;
  const tooFew = read.reviewer_capable < 2;

  /** Why the option cannot be taken; a stored one can always be gone back to. */
  const blocked = (option: Decides) => {
    if (option === stored) return null;
    if (option === 'two_people' && tooFew) return t('screening', 'whoNeedsTwoMembers');
    if (option === 'none' && !read.can_remove_full_text) return t('screening', 'whoStepStays');
    return null;
  };
  const guidance = (option: Decides) => {
    if (option !== value || option === 'none') return null;
    return t('screening', option === 'one_person' ? onePerson : 'whoTwoPeopleHint');
  };

  return (
    <SettingsGroup title={t('screening', title)}>
      <RadioGroup
        aria-label={t('screening', title)}
        value={value}
        onValueChange={(next) => onChange(next as Decides)}
        disabled={disabled}
        className="gap-1.5"
      >
        {options.map((option) => {
          const itemId = `${idPrefix}-${option}`;
          const reason = blocked(option);
          const note = reason ?? guidance(option);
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
                  {t('screening', OPTION_KEY[option])}
                </label>
                {note && (
                  <p id={`${itemId}-note`} className="text-xs text-muted-foreground">
                    {note}
                  </p>
                )}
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
    </SettingsGroup>
  );
}

/** The choices in the form's own words, with no control. */
export function WhoDecidesRead({config}: {config: ScreeningConfigRead}) {
  const decides = whoDecides(config);
  if (decides.title_abstract === null) {
    return <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'nobodyChose')}</p>;
  }
  return (['title_abstract', 'full_text'] as const).map((phase) => {
    const {title, onePerson} = PHASES[phase];
    const value = decides[phase] ?? 'none';
    return (
      <section key={phase} aria-label={t('screening', title)} className="mt-4 first:mt-0">
        <SettingsGroup title={t('screening', title)}>
          <p className="text-[13px] text-foreground">{t('screening', OPTION_KEY[value])}</p>
          {value !== 'none' && (
            <p className="text-xs text-muted-foreground">
              {t('screening', value === 'one_person' ? onePerson : 'whoTwoPeopleHint')}
            </p>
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

function PolicyForm({projectId, read}: {projectId: string; read: ScreeningPolicyRead}) {
  const [picked, setPicked] = useState<Partial<ScreeningPolicyChange>>({});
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

  const send = (confirmedAffected: number | null) => {
    setConfirming(false);
    save.mutate(
      {
        ...change,
        expected_title_abstract_id: read.title_abstract?.id ?? null,
        expected_full_text_id: read.full_text?.id ?? null,
        confirmed_affected: confirmedAffected,
        mark_selected: starting && confirmedAffected !== null && mark,
      },
      {
        onSuccess: () => {
          toast.success(t('screening', 'configSavedToast'));
          setPicked({});
        },
        onError: (error) => {
          if (!isForbidden(error)) toast.error(screeningErrorMessage(error));
        },
      },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!current || save.isPending) return;
    if (current.affected > 0) setConfirming(true);
    else send(null);
  };

  if (save.isError && isForbidden(save.error)) {
    return <ErrorState title={t('screening', 'managerOnlyError')} message={screeningErrorMessage(save.error)} />;
  }

  return (
    <form onSubmit={onSubmit}>
      {(['title_abstract', 'full_text'] as const).map((phase) => (
        <PhaseChoice
          key={phase}
          phase={phase}
          value={change[phase]}
          read={read}
          disabled={save.isPending}
          onChange={(value) => setPicked((previous) => ({...previous, [phase]: value}))}
        />
      ))}
      <div role="status" className="mt-3 flex flex-col gap-0.5 text-[13px] text-muted-foreground empty:mt-0">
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
        <Button type="submit" size="sm" aria-disabled={!current || save.isPending}>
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
          onConfirm={() => send(current.affected)}
        />
      )}
    </form>
  );
}

export function WhoDecides({projectId}: {projectId: string}) {
  const query = useScreeningPolicy(projectId);
  if (query.data) return <PolicyForm projectId={projectId} read={query.data} />;
  if (query.isPending) return <LoadingState />;
  return (
    <ErrorState
      title={t('screening', 'whoLoadError')}
      message={screeningErrorMessage(query.error)}
      onRetry={() => void query.refetch()}
    />
  );
}
