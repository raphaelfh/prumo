/**
 * The project's Screening tab: `screeningPlace` reads the address, and this renders the view it
 * names. An old address is replaced by the new one, once, with no toast. Until the config has been
 * read the tab shows the loading or error state and leaves the address alone; a later read that
 * fails leaves the view on screen. Going to another view reads the config again: this tab stays
 * mounted, and records enter full text with no write from this browser.
 *
 * What outlives a view is held here: the live region of the record screens, and a
 * manager's watch on the project's duplicate check.
 *
 * A view has one right panel at most. The home and the lists share one (`PanelViews`), a record
 * screen and Duplicates hold their own. The old full-text screen and Calibration have none for Setup,
 * so their Setup button goes to the home with Setup open.
 */
import {FileText, Keyboard, SlidersHorizontal} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {SidePanel, type SidePanelView} from '@/components/layout/SidePanel';
import {ErrorState} from '@/components/patterns/ErrorState';
import {MethodsView} from '@/components/reporting/MethodsView';
import {Button} from '@/components/ui/button';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useDuplicateCheck, type DuplicateCheck} from '@/hooks/screening/useDuplicates';
import {useScreeningConfig} from '@/hooks/screening/useScreeningConfig';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import {PLACE_PARAMS, screeningPlace, type ScreeningPlace} from '@/lib/screening/place';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {CalibrationView} from './calibration/CalibrationView';
import {DuplicatesView} from './duplicates/DuplicatesView';
import {LoadingState, Notice} from './ScreeningParts';
import {ScreeningWorkspace} from './ScreeningWorkspace';
import {SetupButton} from './SetupButton';
import {AllRecords} from './title/AllRecords';
import {Announcer} from './title/Announcer';
import {KeysView} from './title/KeysView';
import {UnsavedLine} from './title/RecordRows';
import {SecondLook} from './title/SecondLook';
import {SetupView} from './title/SetupView';
import {TitleHome} from './title/TitleHome';
import {TitleRecord} from './title/TitleRecord';

const TAB_PARAM = 'screeningTab';
const SETUP_VIEW = 'setup';
const METHODS_VIEW = 'methods';
const KEYS_VIEW = 'keys';

/** Go to a view itself: the open record, the filter and the queue belong to the one it leaves. */
function useGoToView() {
  const [, setSearchParams] = useSearchParams();
  return (view: string, options?: {replace: boolean}) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set(TAB_PARAM, view);
      PLACE_PARAMS.forEach((name) => next.delete(name));
      return next;
    }, options);
}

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
  if (config) view = <CurrentView key={projectId} projectId={projectId} config={config} check={check} />;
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

/** The Setup button of a view with no panel to hold it. */
function GoToSetup() {
  const goTo = useGoToView();
  return <SetupButton open={false} onToggle={() => goTo('settings', {replace: true})} />;
}

interface ViewProps {
  projectId: string;
  config: ScreeningConfigRead;
  check: DuplicateCheck;
}

function CurrentView({projectId, config, check}: ViewProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const {state: historyState} = useLocation();
  const place = screeningPlace(searchParams, {
    canManage: config.can_manage,
    chosen: whoDecides(config).title_abstract !== null,
  });

  const isFullText = searchParams.get(TAB_PARAM) === 'full_text' || place.phase === 'full_text';
  // Full text has its own reading screen for the queue. Its home, lists and single records are still the
  // old screen, which reads its address itself; that also says why there is nothing to read.
  const isTextQueue =
    isFullText &&
    place.view === 'queue' &&
    place.record === null &&
    whoDecides(config).title_abstract !== null &&
    hasFullTextStep(config);
  const oldFullText = isFullText && !isTextQueue;
  const replaceWith = isFullText ? null : (place.replaceWith?.toString() ?? null);
  const replaceRef = useRef(() => {});
  useEffect(() => {
    replaceRef.current = () => {
      // What the entry says about a record that is gone stays with it.
      if (replaceWith !== null) setSearchParams(replaceWith, {replace: true, state: historyState});
    };
  });
  useEffect(() => {
    if (replaceWith !== null) replaceRef.current();
  }, [replaceWith]);

  let other;
  if (oldFullText) other = <FullText projectId={projectId} config={config} />;
  else if (place.view === 'duplicates') other = <DuplicatesView projectId={projectId} config={config} check={check} />;
  else if (place.view === 'calibration') other = <Calibration projectId={projectId} config={config} />;
  if (other) {
    return (
      // An answer given in Title & abstract may fail or be refused after the person came here.
      <div className="flex h-full flex-col">
        <UnsavedLine projectId={projectId} className="px-3 pt-2" />
        <div className="min-h-0 flex-1">{other}</div>
      </div>
    );
  }

  const views: SidePanelView[] = [
    {
      id: SETUP_VIEW,
      label: t('navigation', 'setup'),
      icon: SlidersHorizontal,
      content: <SetupView projectId={projectId} config={config} />,
    },
    {
      id: METHODS_VIEW,
      label: t('screeningHome', 'rowMethods'),
      icon: FileText,
      content: <MethodsView projectId={projectId} />,
    },
  ];
  if (place.view === 'queue' || place.record !== null) {
    return (
      <TitleRecord
        phase={place.phase}
        projectId={projectId}
        config={config}
        views={views}
        view={place.view}
        record={place.record}
      />
    );
  }
  return <PanelViews projectId={projectId} config={config} check={check} place={place} views={views} />;
}

/** The home, All records or Second look, with the one panel they share. */
function PanelViews({
  projectId,
  config,
  check,
  place,
  views,
}: ViewProps & {place: ScreeningPlace; views: SidePanelView[]}) {
  const panel = useSidePanel('screening');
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

  useKeyboardShortcuts({
    enabled: true,
    bindings: [{type: 'chord', key: '?', shift: true, ignoreRepeat: true, handler: () => toggleView(KEYS_VIEW)}],
  });

  return (
    <>
      <SetupButton open={isOpen(SETUP_VIEW)} onToggle={() => toggleView(SETUP_VIEW)} />
      {place.view === 'all_records' && (
        <>
          <BackToHome />
          <AllRecords projectId={projectId} config={config} />
        </>
      )}
      {place.view === 'second_look' && <SecondLook projectId={projectId} config={config} />}
      {place.view === 'home' && (
        <TitleHome
          projectId={projectId}
          config={config}
          check={check.status?.check}
          request={check}
          onSetup={() => panel.show(SETUP_VIEW)}
          onMethods={() => panel.show(METHODS_VIEW)}
        />
      )}
      <SidePanel
        panel={panel}
        views={[
          ...views,
          {id: KEYS_VIEW, label: t('screeningRead', 'keysView'), icon: Keyboard, shortcut: ['?'], content: <KeysView phase="title_abstract" />},
        ]}
      />
    </>
  );
}

/** All records and Calibration belong to Title & abstract, and are no header views. */
function BackToHome() {
  const goTo = useGoToView();
  useSetHeaderBack({label: t('navigation', 'tabTitleAbstract'), onBack: () => goTo('title_abstract')});
  return null;
}

function Calibration({projectId, config}: Omit<ViewProps, 'check'>) {
  return (
    <>
      <GoToSetup />
      <BackToHome />
      <CalibrationView projectId={projectId} enrolled={config.enrolled} />
    </>
  );
}

function FullText({projectId, config}: Omit<ViewProps, 'check'>) {
  const goTo = useGoToView();
  let body;
  if (whoDecides(config).title_abstract === null) {
    body = (
      <Notice title={t('screening', 'ftNotYetTitle')} body={t('screening', 'ftNotYetBody')}>
        <Button size="sm" onClick={() => goTo('title_abstract')}>
          {t('navigation', 'tabTitleAbstract')}
        </Button>
      </Notice>
    );
  } else if (!hasFullTextStep(config)) {
    body = config.can_manage ? (
      <Notice title={t('screening', 'ftNoStepTitle')}>
        <Button size="sm" onClick={() => goTo('settings', {replace: true})}>
          {t('screeningHome', 'openSetup')}
        </Button>
      </Notice>
    ) : (
      <Notice title={t('screening', 'ftNoStepTitle')} body={t('screening', 'ftNoStepMember')} />
    );
  }
  return (
    <>
      <GoToSetup />
      {body ? <div className="p-2">{body}</div> : <ScreeningWorkspace projectId={projectId} config={config} />}
    </>
  );
}
