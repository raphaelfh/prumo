/**
 * The project's Screening tab: `screeningPlace` reads the address, and this renders the view it
 * names. An old address is replaced by the new one, once, with no toast. Until the config has been
 * read the tab shows the loading or error state and leaves the address alone; a later read that
 * fails leaves the view on screen. Going to another view reads the config again: this tab stays
 * mounted, and records enter full text with no write from this browser.
 *
 * What outlives a view is held here: the live region of the record screens, a manager's watch on the
 * project's duplicate check, the step that follows an answer of the server (`useTakeSteps`), and what was
 * chosen in Setup and is not saved.
 *
 * Opened with no view named, it is a manager's duplicates while some wait, else Title & abstract (`Landing`).
 *
 * A view has one right panel at most. The lists share one (`PanelViews`), a record screen and
 * Duplicates hold their own; the result of the random check has none. Full text goes through the same views as Title & abstract.
 */
import {Keyboard, ListChecks, SlidersHorizontal, Underline} from 'lucide-react';
import {useQuery} from '@tanstack/react-query';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {SidePanel, type SidePanelView} from '@/components/layout/SidePanel';
import {ErrorState} from '@/components/patterns/ErrorState';
import {useDuplicateCheck, type DuplicateCheck} from '@/hooks/screening/useDuplicates';
import {useScreeningConfig} from '@/hooks/screening/useScreeningConfig';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {screeningRecordsQueryOptions} from '@/hooks/screening/useScreeningRecords';
import {useTakeSteps} from '@/hooks/screening/useStepAfterAnswer';
import {useHomePanel} from '@/hooks/screening/useTermPanel';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {useOwnRedirect} from '@/hooks/useOwnRedirect';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {hasFullTextStep, isAiMatchOn, whoDecides} from '@/lib/screening/home';
import {isLanding, screeningPlace, TO_HEADING, type ScreeningPlace} from '@/lib/screening/place';
import {isReadOnly} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningPhase} from '@/services/screeningService';

import {CheckResult} from './ai/CheckResult';
import {DuplicatesView} from './duplicates/DuplicatesView';
import {LoadingState} from './ScreeningParts';
import {SetupButton} from './SetupButton';
import {KeyTermsView} from './terms/KeyTermsView';
import {SuggestKeyTerms} from './terms/SuggestKeyTerms';
import {Announcer} from './title/Announcer';
import {CriteriaView} from './title/CriteriaView';
import {KeysView} from './title/KeysView';
import {forgetLists, listKey} from './title/listMemory';
import {UnsavedLine} from './title/RecordRows';
import {RecordsPage} from './title/RecordsPage';
import {SecondLook} from './title/SecondLook';
import {SETUP_VIEW, SetupPlaceContext, useSetupPanel} from './title/setupPlace';
import {SetupView} from './title/SetupView';
import {TitleRecord} from './title/TitleRecord';
import {useKeptChoice, WhoDecidesChoiceContext} from './whoDecidesChoice';

const TAB_PARAM = 'screeningTab';
const CRITERIA_VIEW = 'criteria';
const TERMS_VIEW = 'terms';
const KEYS_VIEW = 'keys';

/** How long the answer to where Screening opens is waited for. */
const LANDING_MS = 2000;

export function ScreeningTab({projectId}: {projectId: string}) {
  const query = useScreeningConfig(projectId);
  const {data: config, refetch: refetchConfig} = query;
  const check = useDuplicateCheck(projectId, config?.can_manage === true);
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get(TAB_PARAM);

  // Previous value in state: the render notes the tab change as a fresh
  // token, and the effect keyed on that token reads the config.
  const [seenTab, setSeenTab] = useState(tabParam);
  const [tabChange, setTabChange] = useState<object | null>(null);
  if (seenTab !== tabParam) {
    setSeenTab(tabParam);
    setTabChange({});
  }
  useEffect(() => {
    if (tabChange === null) return;
    // The new view reads its records again; the counts here must not stay older than them.
    void refetchConfig({cancelRefetch: false});
  }, [tabChange, refetchConfig]);

  let view;
  if (config) {
    view = (
      <KeepsChoice key={projectId}>
        <CurrentView projectId={projectId} config={config} check={check} />
      </KeepsChoice>
    );
  }
  else if (query.isError) {
    view = (
      <>
        <GoToSetup />
        <ErrorState
          title={t('screening', 'loadErrorTitle')}
          message={screeningErrorMessage(query.error)}
          onRetry={() => void refetchConfig()}
        />
      </>
    );
  } else {
    view = (
      <>
        <GoToSetup />
        <LoadingState />
      </>
    );
  }
  return (
    <>
      <Announcer projectId={projectId} />
      {view}
    </>
  );
}

function KeepsChoice({children}: {children: ReactNode}) {
  return <WhoDecidesChoiceContext value={useKeptChoice()}>{children}</WhoDecidesChoiceContext>;
}

/** The Setup button while there is no view, so no panel to hold it. */
function GoToSetup() {
  const go = useScreeningGo();
  return <SetupButton open={false} onToggle={() => go('settings', {}, {replace: true})} />;
}

interface ViewProps {
  projectId: string;
  config: ScreeningConfigRead;
  check: DuplicateCheck;
}

function CurrentView({projectId, config, check}: ViewProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const {state: historyState} = useLocation();
  const place = screeningPlace(searchParams, {canManage: config.can_manage});

  // Without the step nothing of full text can be read, whatever the address names: its page says why.
  // A viewer has no queue: the list has their counts.
  const isList =
    (place.phase === 'full_text' && (whoDecides(config).title_abstract === null || !hasFullTextStep(config))) ||
    (place.view === 'queue' && place.record === null && isReadOnly(config));
  const replaceWith = place.replaceWith?.toString() ?? null;
  useOwnRedirect(replaceWith, () => {
    // What the entry says about a record that is gone stays with it.
    if (replaceWith !== null) setSearchParams(replaceWith, {replace: true, state: historyState});
  });

  useTakeSteps();

  // A list comes back as it was left only from a record of its own.
  let list: string | null = null;
  if (place.view === 'second_look') list = listKey(projectId, 'second_look');
  else if (place.view !== 'duplicates') list = listKey(projectId, place.phase);
  useEffect(() => forgetLists(list), [list]);
  useEffect(() => () => forgetLists(null), []);

  // Only a manager compares duplicates: nobody else waits for anything.
  if (config.can_manage && isLanding(searchParams)) return <Landing check={check} />;

  if (place.view === 'duplicates') {
    return (
      // An answer given in Title & abstract may fail or be refused after the person came here.
      <div className="flex h-full flex-col">
        <UnsavedLine projectId={projectId} className="px-3 pt-2" />
        <div className="min-h-0 flex-1">
          <DuplicatesView projectId={projectId} config={config} check={check} />
        </div>
      </div>
    );
  }

  if (place.view === 'ai_check') {
    return (
      <>
        <GoToSetup />
        <CheckResult projectId={projectId} config={config} />
      </>
    );
  }

  if (!isList && (place.view === 'queue' || place.record !== null)) {
    return (
      <TitleRecord
        phase={place.phase}
        projectId={projectId}
        config={config}
        views={[
          {
            id: SETUP_VIEW,
            label: t('navigation', 'setup'),
            icon: SlidersHorizontal,
            content: <SetupView projectId={projectId} config={config} />,
          },
        ]}
        view={place.view}
        record={place.record}
        show={place.show}
      />
    );
  }
  return (
    <PanelViews projectId={projectId} config={config} check={check} place={isList ? {...place, view: 'list'} : place} />
  );
}

/**
 * Where Screening opens for a manager: the possible duplicates while some wait, else Title & abstract, also when
 * nobody can say in time. It takes the place of the address that named no view, once, so a later read moves nobody.
 */
function Landing({check}: {check: DuplicateCheck}) {
  const go = useScreeningGo();
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), LANDING_MS);
    return () => clearTimeout(timer);
  }, []);
  let view: string | null = null;
  if (check.isFresh) view = check.status && check.status.groups > 0 ? 'duplicates' : 'title_abstract';
  else if (check.stopped || isLate) view = 'title_abstract';

  useOwnRedirect(view, () => {
    if (view !== null) go(view, {}, {replace: true, state: TO_HEADING});
  });
  return (
    <>
      <GoToSetup />
      <LoadingState />
    </>
  );
}

/** The list of a phase or To resolve, with the one panel they share. */
function PanelViews({projectId, config, check, place}: ViewProps & {place: ScreeningPlace}) {
  const panel = useSidePanel('screening');
  const setup = useSetupPanel(panel);
  const isPhase = place.view === 'list';
  const hasLine = place.phase === 'title_abstract' && isAiMatchOn(config);
  const isOpen = (view: string) => panel.open && panel.view === view;
  const toggleView = (view: string) => (isOpen(view) ? panel.close() : panel.show(view));

  // The address asked for Setup, and is replaced in the same step.
  const showSetup = useRef(() => {});
  useEffect(() => {
    showSetup.current = () => panel.show(SETUP_VIEW);
  });
  useEffect(() => {
    if (place.setup) showSetup.current();
  }, [place.setup]);

  const terms = useHomePanel(projectId, isOpen(SETUP_VIEW) || isOpen(TERMS_VIEW));

  useKeyboardShortcuts({
    enabled: true,
    bindings: [
      {type: 'chord', key: '?', shift: true, ignoreRepeat: true, handler: () => toggleView(KEYS_VIEW)},
      {type: 'chord', key: 'w', ignoreRepeat: true, handler: () => toggleView(TERMS_VIEW)},
      ...(hasLine
        ? [{type: 'chord' as const, key: 'l', ignoreRepeat: true, handler: setup.openAtLine}]
        : []),
    ],
  });

  const views: SidePanelView[] = [
    {
      id: TERMS_VIEW,
      label: t('keyTerms', 'view'),
      icon: Underline,
      shortcut: ['W'],
      content: (
        <KeyTermsView terms={terms} panelId={panel.id}>
          {/* A closed view stays mounted: these ask the server, so they go with it. */}
          {isOpen(TERMS_VIEW) && <SuggestKeyTerms terms={terms} />}
        </KeyTermsView>
      ),
    },
    {
      id: SETUP_VIEW,
      label: t('navigation', 'setup'),
      icon: SlidersHorizontal,
      content: (
        <SetupView
          projectId={projectId}
          config={config}
          terms={{count: terms.read?.terms.length, onOpen: () => panel.show(TERMS_VIEW)}}
        />
      ),
    },
    {
      id: KEYS_VIEW,
      label: t('screeningRead', 'keysView'),
      icon: Keyboard,
      shortcut: ['?'],
      content: <KeysView phase={place.phase} hasLine={hasLine} />,
    },
  ];
  if (isPhase) {
    views.unshift({
      id: CRITERIA_VIEW,
      label: t('screeningRead', 'criteria'),
      icon: ListChecks,
      content: <ListCriteria projectId={projectId} phase={place.phase} config={config} />,
    });
  }

  return (
    <>
      <SetupButton open={isOpen(SETUP_VIEW)} onToggle={() => toggleView(SETUP_VIEW)} />
      {isPhase ? (
        <RecordsPage
          key={place.phase}
          phase={place.phase}
          projectId={projectId}
          config={config}
          show={place.show}
          check={check.status?.check}
          request={check}
          onSetup={() => panel.show(SETUP_VIEW)}
          onAiMatch={setup.openAtLine}
        />
      ) : (
        <SecondLook projectId={projectId} config={config} />
      )}
      <SetupPlaceContext value={setup.place}>
        <SidePanel panel={panel} views={views} />
      </SetupPlaceContext>
    </>
  );
}

/** The criteria as the list's own read has them: the page asks for the records, and this only looks. */
function ListCriteria({projectId, phase, config}: {projectId: string; phase: ScreeningPhase; config: ScreeningConfigRead}) {
  const {data} = useQuery({...screeningRecordsQueryOptions(projectId, phase), enabled: false});
  return (
    <div className="p-3">
      {data && <CriteriaView criteria={{inclusion: data.inclusion_criteria, exclusion: config.exclusion_reasons}} />}
    </div>
  );
}
