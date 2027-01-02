/**
 * The Duplicates screen (screening rethink spec, 3.3): one group of copies at a time.
 * `S` says that the ticked copies are the kept record, `D` that none is, a digit ticks its
 * copy, `U` takes the last answer back, `J` and `K` move. The buttons do the same. The side
 * panel has the removed records, Setup (the header's button) and, on `?`, the keys.
 *
 * With none left to compare, one button goes to what is left to screen; nothing goes there by itself.
 * `?article=` opens the group that holds that record. `?compare=` opens the articles a person selected in a list,
 * as one group that is answered and taken back in the same way: it waits for nobody, so there is no other to move
 * to, and a button leads back to the list. Nothing here toasts: what an answer
 * did stands in the bar and is read once by `DuplicateAnnouncer`, the only live region.
 * While a write is on its way buttons, ticks and keys are off. The keys also wait while
 * Setup or Keys is open, or any panel view covers the page.
 */
import {ChevronDown, ChevronUp, Keyboard, SlidersHorizontal, Trash2} from 'lucide-react';
import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';

import {SidePanel} from '@/components/layout/SidePanel';
import {ErrorState} from '@/components/patterns/ErrorState';
import {IconButton} from '@/components/patterns/IconButton';
import {Skeleton} from '@/components/ui/skeleton';
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {
  useChosenGroup,
  useDuplicateGroups,
  useDuplicateRestore,
  useDuplicateUndo,
  type GroupOnScreen,
} from '@/hooks/screening/useDuplicateGroups';
import type {DuplicateCheck} from '@/hooks/screening/useDuplicates';
import {useRecordSource} from '@/hooks/screening/useRecordSource';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useScreeningCounts} from '@/hooks/screening/useScreeningCounts';
import {useIsCoarsePointer, useIsPanelCover} from '@/hooks/use-mobile';
import {useAnswerGuard} from '@/hooks/useAnswerGuard';
import {useCurrentUser} from '@/hooks/useCurrentUser';
import {useKeyboardShortcuts, type Binding} from '@/hooks/useKeyboardShortcuts';
import {useSidePanel} from '@/hooks/useSidePanel';
import {useShowWayBack, useWayBack} from '@/hooks/useWayBack';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {checkDue} from '@/lib/duplicates/check';
import {confirmNeeded, duplicatesErrorMessage} from '@/lib/duplicates/errors';
import {answerFor, answerNews, isPair, isTicked, sameLabel, sameParts, type Ticks} from '@/lib/duplicates/groups';
import {nextStep} from '@/lib/screening/home';
import {readCompared} from '@/lib/screening/place';
import type {DuplicateAnswerCreate, DuplicateConfirmNeeded} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {SetupButton} from '../SetupButton';
import {EnterButton} from '../title/EnterButton';
import {NextStep} from '../title/NextStep';
import {SetupView} from '../title/SetupView';
import {useLedToHeading} from '../title/useLedToHeading';
import {DuplicateAnnouncer, type Announcement} from './DuplicateAnnouncer';
import {DuplicateAnswerBar} from './DuplicateAnswerBar';
import {DuplicateCheckLine} from './DuplicateCheckLine';
import {DuplicateConfirmDialog} from './DuplicateConfirmDialog';
import {DuplicateGroupTable, showCopy} from './DuplicateGroupTable';
import {DuplicateKeysView} from './DuplicateKeysView';
import {RemovedView} from './RemovedView';

const NO_TICKS: Ticks = new Map();
const KEYS_VIEW = 'keys';
const REMOVED_VIEW = 'removed';
const SETUP_VIEW = 'setup';
const DIGITS = ['2', '3', '4', '5', '6', '7', '8', '9'];

/** The last write that went through, with what takes it back. */
interface Result {
  text: string;
  undo?: {verdictIds: string[]; keptId: string};
}

interface Confirm {
  open: boolean;
  body: DuplicateAnswerCreate;
  needed: DuplicateConfirmNeeded;
}

interface KeyHandlers {
  same: () => void;
  different: () => void;
  undo: () => void;
  next: () => void;
  previous: () => void;
  tick: (number: number) => void;
}

function useScreenKeys(enabled: boolean, on: KeyHandlers) {
  const bare = (key: string, handler: () => void): Binding => ({type: 'chord', key, ignoreRepeat: true, handler});
  useKeyboardShortcuts({
    enabled,
    bindings: [
      bare('s', on.same),
      bare('d', on.different),
      bare('u', on.undo),
      bare('j', on.next),
      bare('k', on.previous),
      ...DIGITS.map((digit) => bare(digit, () => on.tick(Number(digit)))),
    ],
  });
}

interface DuplicatesViewProps {
  projectId: string;
  config: ScreeningConfigRead;
  check: DuplicateCheck;
}

export function DuplicatesView(props: DuplicatesViewProps) {
  const [searchParams] = useSearchParams();
  const compared = readCompared(searchParams);
  if (compared) return <ChosenGroup key={compared.join()} {...props} chosen={compared} />;
  return <WaitingGroups {...props} article={searchParams.get('article')} />;
}

function WaitingGroups({article, ...props}: DuplicatesViewProps & {article: string | null}) {
  return <GroupScreen {...props} groups={useDuplicateGroups(props.projectId, true, article)} />;
}

function ChosenGroup({chosen, ...props}: DuplicatesViewProps & {chosen: string[]}) {
  const groups = useChosenGroup(props.projectId, chosen);
  const way = useWayBack();
  const go = useScreeningGo();
  useShowWayBack();
  return <GroupScreen {...props} groups={groups} onBack={way?.goBack ?? (() => go('duplicates'))} />;
}

interface GroupScreenProps extends DuplicatesViewProps {
  groups: GroupOnScreen;
  /** Of articles a person selected: where they were selected. */
  onBack?: () => void;
}

function GroupScreen({projectId, config, check, groups, onBack}: GroupScreenProps) {
  const isChosen = onBack !== undefined;
  const {group, index, total, answer, undo} = groups;
  const {userId} = useCurrentUser();
  const members = useProjectMembers(projectId);
  const myName = members.data?.find((member) => member.user_id === userId)?.user_full_name ?? undefined;
  const counts = useScreeningCounts(projectId, true);
  const sourceOf = useRecordSource(projectId);
  const narrow = useIsPanelCover();
  const panel = useSidePanel('duplicates');

  // Ticks belong to what is shown: another group or version starts again.
  const [touched, setTouched] = useState<{version: string; ticks: Ticks} | null>(null);
  if (touched && group && touched.version !== group.version) setTouched(null);
  const ticks = group && touched?.version === group.version ? touched.ticks : NO_TICKS;
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const restore = useDuplicateRestore(projectId);
  const unrestore = useDuplicateUndo(projectId);
  const busy = answer.isPending || undo.isPending || restore.isPending || unrestore.isPending;
  // Two keys can arrive before a render says busy.
  const sendingRef = useRef(false);
  const allow = useAnswerGuard(group?.version);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLedToHeading(headingRef);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Another group is read from its top, wherever the last one was left.
  const shown = group?.version;
  useLayoutEffect(() => {
    if (shown !== undefined && scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [shown]);

  /** The pressed button is about to go off: the heading keeps the focus, unless it is in the panel. */
  const beginWrite = () => {
    sendingRef.current = true;
    setProblem(null);
    const active = document.activeElement;
    if (active === document.body || rootRef.current?.contains(active)) headingRef.current?.focus({preventScroll: true});
  };
  const refuse = (error: ApiError) => {
    const text = duplicatesErrorMessage(error);
    setProblem(text);
    setAnnouncement({text});
  };

  const send = (body: DuplicateAnswerCreate) => {
    beginWrite();
    answer.mutate(body, {
      onSuccess: ({removed, verdict_ids: verdictIds, next}) => {
        sendingRef.current = false;
        setConfirm((now) => now && {...now, open: false});
        setResult({
          text: answerNews(removed, undefined),
          undo: verdictIds.length > 0 ? {verdictIds, keptId: body.kept_article_id} : undefined,
        });
        setAnnouncement({text: answerNews(removed, next)});
      },
      onError: (error) => {
        sendingRef.current = false;
        const needed = confirmNeeded(error);
        if (needed && needed.copies.length > 0) {
          setConfirm({open: true, body, needed});
          return;
        }
        // What was confirmed no longer needs it.
        if (needed && body.confirmed?.length) {
          send({...body, confirmed: []});
          return;
        }
        setConfirm((now) => now && {...now, open: false});
        refuse(error);
      },
    });
  };

  const canSame = group !== undefined && answerFor(group, ticks, 'same').same.length > 0;
  const give = (kind: 'same' | 'different') => {
    if (!group || sendingRef.current || (kind === 'same' && !canSame) || !allow(kind)) return;
    send(answerFor(group, ticks, kind));
  };
  const takeBack = () => {
    const last = result?.undo;
    if (!last || sendingRef.current) return;
    beginWrite();
    undo.mutate(last, {
      onSuccess: () => {
        sendingRef.current = false;
        const text = t('duplicates', 'undone');
        setResult({text});
        setAnnouncement({text});
      },
      onError: (error) => {
        sendingRef.current = false;
        if (error.code === 'DUPLICATE_UNDO_CLOSED') setResult(null);
        refuse(error);
      },
    });
  };
  const move = (step: () => void) => {
    if (sendingRef.current) return;
    setProblem(null);
    step();
  };
  const setTick = (articleId: string, ticked: boolean) => {
    if (!group || sendingRef.current) return;
    setTouched({version: group.version, ticks: new Map(ticks).set(articleId, ticked)});
  };
  const tickByDigit = (number: number) => {
    const copy = group?.copies[number - 1];
    if (!group || !copy || isPair(group)) return;
    setTick(copy.article_id, !isTicked(copy, ticks));
    showCopy(copy.article_id);
  };

  /** For the panel's writes: one write at a time across the screen. */
  const startWrite = () => {
    if (sendingRef.current) return false;
    sendingRef.current = true;
    setProblem(null);
    return true;
  };
  const endWrite = () => {
    sendingRef.current = false;
  };

  useKeyboardShortcuts({
    enabled: true,
    bindings: [{type: 'chord', key: '?', shift: true, ignoreRepeat: true, handler: () => panel.show(KEYS_VIEW)}],
  });
  const setupOpen = panel.open && panel.view === SETUP_VIEW;
  // Nobody has the keys on a touch screen, so nothing is said of them there.
  const touch = useIsCoarsePointer();
  let waitsFor: string | null = null;
  if (setupOpen) waitsFor = t('navigation', 'setup');
  else if (panel.open && panel.view === KEYS_VIEW) waitsFor = t('duplicates', 'keysView');
  useScreenKeys(!busy && waitsFor === null && !(panel.open && narrow), {
    same: () => give('same'),
    different: () => give('different'),
    undo: takeBack,
    next: () => move(groups.next),
    previous: () => move(groups.previous),
    tick: tickByDigit,
  });

  const read = check.status?.check;
  // Before that nobody knows: the check's own line says where it is.
  const checked = read?.status === 'done' && !checkDue(read) && !check.requesting;
  const nothingToCompare = total === 0 && !check.stopped && (checked || read?.records === 0);

  let body: ReactNode = null;
  if (group) {
    body = (
      <>
        <p className="text-sm text-foreground">
          {t('duplicates', isPair(group) ? 'questionPair' : 'questionGroup')}
        </p>
        <DuplicateGroupTable
          key={group.version}
          group={{
            ...group,
            copies: group.copies.map((copy) => ({...copy, ingestion_source: sourceOf(copy.article_id, copy.ingestion_source)})),
          }}
          ticks={ticks}
          onTick={setTick}
          busy={busy}
          narrow={narrow}
          myName={myName}
        />
      </>
    );
  } else if (groups.isError) {
    const status = groups.error instanceof ApiError ? groups.error.status : null;
    const isGone = isChosen && status === 404;
    // One of the selected articles was removed or deleted since.
    const cannotCompare = isGone || (isChosen && status === 409);
    body = (
      <ErrorState
        title={t('duplicates', cannotCompare ? 'chosenCannotCompare' : 'loadError')}
        message={isGone ? t('duplicates', 'errArticleGone') : duplicatesErrorMessage(groups.error)}
        onRetry={cannotCompare || status === 403 ? undefined : () => void groups.refetch()}
      />
    );
  } else if (groups.isPending) {
    body = (
      <section aria-busy="true" aria-label={t('duplicates', 'loading')} className="flex flex-col gap-2">
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-48 w-full" />
      </section>
    );
  } else if (onBack) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t('duplicates', 'chosenSaved')}</p>
        <EnterButton label={t('duplicates', 'chosenBack')} onPress={onBack} />
      </div>
    );
  } else if (nothingToCompare) {
    const step = nextStep('duplicates', {...counts, duplicates: 0});
    body = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t('duplicates', 'nothingToCompare')}</p>
        {step && <NextStep view={step} toResolve={counts.second_look} />}
      </div>
    );
  }

  let heading = t('duplicates', isChosen ? 'chosenHeading' : 'tabDuplicates');
  if (group && index !== null && total !== undefined) {
    heading = t('duplicates', 'groupPlace')
      .replace('{{n}}', (index + 1).toLocaleString('en-US'))
      .replace('{{total}}', total.toLocaleString('en-US'));
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <SetupButton open={setupOpen} onToggle={() => (setupOpen ? panel.close() : panel.show(SETUP_VIEW))} />
      <DuplicateAnnouncer check={check} announcement={announcement} />
      <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex shrink-0 items-center gap-1">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="mr-auto rounded-md text-sm font-semibold text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {heading}
          </h2>
          {group && !isChosen && (
            <>
              <IconButton
                label={t('duplicates', 'previousGroup')}
                icon={<ChevronUp strokeWidth={1.5} />}
                shortcut={['K']}
                disabled={busy || !groups.hasPrevious}
                onClick={() => move(groups.previous)}
              />
              <IconButton
                label={t('duplicates', 'nextGroup')}
                icon={<ChevronDown strokeWidth={1.5} />}
                shortcut={['J']}
                disabled={busy || !groups.hasNext}
                onClick={() => move(groups.next)}
              />
            </>
          )}
        </div>
        {!isChosen && <DuplicateCheckLine check={read} request={check} />}
        {body}
      </div>
      {(group || result || problem) && (
        <DuplicateAnswerBar
          answers={
            group && {
              differentLabel: t('duplicates', isPair(group) ? 'different' : 'noneIsTheSame'),
              sameLabel: sameLabel(group, ticks, isChosen),
              sameParts: sameParts(group, ticks, isChosen),
              canSame,
              onDifferent: () => give('different'),
              onSame: () => give('same'),
            }
          }
          busy={busy}
          narrow={narrow}
          result={result?.text ?? null}
          onUndo={result?.undo ? takeBack : undefined}
          note={problem ?? (waitsFor && !touch ? t('screeningRead', 'keysWait').replace('{{view}}', waitsFor) : null)}
        />
      )}
      {confirm && (
        <DuplicateConfirmDialog
          open={confirm.open}
          needed={confirm.needed}
          keptId={confirm.body.kept_article_id}
          removes={confirm.body.same.length}
          sending={busy}
          onConfirm={() =>
            send({...confirm.body, confirmed: confirm.needed.copies.map((copy) => copy.article_id)})
          }
          onClose={() => setConfirm({...confirm, open: false})}
        />
      )}
      <SidePanel
        panel={panel}
        views={[
          {
            id: REMOVED_VIEW,
            label: t('duplicates', 'removedView'),
            icon: Trash2,
            content: (
              <RemovedView
                projectId={projectId}
                shown={panel.open && panel.view === REMOVED_VIEW}
                restore={restore}
                undo={unrestore}
                busy={busy}
                start={startWrite}
                done={endWrite}
                onNews={(text) => setAnnouncement({text})}
              />
            ),
          },
          {
            id: SETUP_VIEW,
            label: t('navigation', 'setup'),
            icon: SlidersHorizontal,
            content: <SetupView projectId={projectId} config={config} />,
          },
          {
            id: KEYS_VIEW,
            label: t('duplicates', 'keysView'),
            icon: Keyboard,
            shortcut: ['?'],
            content: <DuplicateKeysView />,
          },
        ]}
      />
    </div>
  );
}
