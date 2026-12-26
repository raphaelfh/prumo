/**
 * The project's Screening tab (spec §4, §4.6): the config read gates every
 * sub-view. While it is pending or errored the tab shows the loading / error
 * state and never touches the URL. Once it has succeeded:
 * - `?screeningTab=settings`, `duplicates` or `calibration` without `can_manage`
 *   is redirected to `title_abstract` (replace, no toast);
 * - a manager with no `?screeningTab` and no config lands on Settings (first
 *   run, replace).
 * Title/abstract without a config shows "not set up", or "no records" when the
 * project has none; full text while it is off (no full-text reviewer count)
 * shows "Full-text screening is off" and reads no records.
 * Otherwise the workspace of the phase. `?assignment=` is stripped by the workspace.
 * Duplicates does not read the screening config, so it renders before the
 * not-set-up gate. Calibration (the AI pre-screen) renders after it: a project
 * with no screening set up has nothing to pre-screen. A manager's tab also watches
 * the project's duplicate check (`useDuplicateCheck`). Changing sub-view reads the config again: this
 * tab stays mounted, and records enter full text with no write from this browser. Going to another
 * sub-view from here drops `article`, `status` and `read`, as the header's switch does; a link may name them.
 */
import {useEffect, useState} from 'react';
import {type SetURLSearchParams, useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {useDuplicateCheck} from '@/hooks/screening/useDuplicates';
import {useScreeningConfig} from '@/hooks/screening/useScreeningConfig';
import {t} from '@/lib/copy';
import {isReadOnly} from '@/lib/screening/records';
import {screeningErrorMessage} from '@/lib/screening/errors';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {CalibrationView} from './calibration/CalibrationView';
import {DuplicatesView} from './duplicates/DuplicatesView';
import {LoadingState, NoRecords, Notice} from './ScreeningParts';
import {ScreeningSettings} from './ScreeningSettings';
import {ScreeningWorkspace} from './ScreeningWorkspace';
import {SetupButton} from './SetupButton';

const TAB_PARAM = 'screeningTab';

/** Go to a sub-view itself: the open record and the filter belong to the one it leaves. */
function goToTab(setSearchParams: SetURLSearchParams, value: string) {
  setSearchParams(
    (prev) => {
      const next = new URLSearchParams(prev);
      next.set(TAB_PARAM, value);
      ['article', 'status', 'read'].forEach((name) => next.delete(name));
      return next;
    },
    {replace: true},
  );
}

/** The URL change the loaded config demands, or null. */
function requiredTab(config: ScreeningConfigRead, tab: string | null): string | null {
  if ((tab === 'settings' || tab === 'duplicates' || tab === 'calibration') && !config.can_manage) return 'title_abstract';
  if (tab === null && config.reviewer_count === null && config.can_manage) return 'settings';
  return null;
}

function FullTextOff({config, onOpenSettings}: {config: ScreeningConfigRead; onOpenSettings: () => void}) {
  return (
    <div className="p-2">
      {config.can_manage ? (
        <Notice title={t('screening', 'ftOffTitle')} body={t('screening', 'ftOffManager')}>
          <Button size="sm" onClick={onOpenSettings}>
            {t('screening', 'openSettings')}
          </Button>
        </Notice>
      ) : (
        <Notice title={t('screening', 'ftOffTitle')} body={t('screening', 'ftOffMember')} />
      )}
    </div>
  );
}

function NotSetUp({config, onOpenSettings}: {config: ScreeningConfigRead; onOpenSettings: () => void}) {
  if (config.enrolled === 0) return <NoRecords canImport={!isReadOnly(config)} />;
  return (
    <div className="p-2">
      {config.can_manage ? (
        <Notice title={t('screening', 'notConfiguredManagerTitle')} body={t('screening', 'configureDescription')}>
          <Button size="sm" onClick={onOpenSettings}>
            {t('screening', 'openSettings')}
          </Button>
        </Notice>
      ) : (
        <Notice title={t('screening', 'notConfiguredTitle')} body={t('screening', 'notConfiguredMember')} />
      )}
    </div>
  );
}

export function ScreeningTab({projectId}: {projectId: string}) {
  const query = useScreeningConfig(projectId);
  const {refetch: refetchConfig} = query;
  // Here, not in the Duplicates view: a check moves the queue whatever the sub-view.
  const checkRequest = useDuplicateCheck(projectId, query.data?.can_manage === true);
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get(TAB_PARAM);
  const redirectTo = query.isSuccess ? requiredTab(query.data, tabParam) : null;

  const setTab = (value: string) => goToTab(setSearchParams, value);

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
    // The new sub-view reads its records again; the counts here must not stay older than them.
    void refetchConfig({cancelRefetch: false});
  }, [tabChange, refetchConfig]);

  useEffect(() => {
    if (redirectTo !== null) goToTab(setSearchParams, redirectTo);
  }, [redirectTo, setSearchParams]);

  // Everybody has it, whatever the view shows. Today's `settings` view is what it opens.
  const inSetup = tabParam === 'settings';
  return (
    <>
      <SetupButton open={inSetup} onToggle={() => setTab(inSetup ? 'title_abstract' : 'settings')} />
      <CurrentView
        projectId={projectId}
        query={query}
        tab={redirectTo ?? tabParam}
        checkRequest={checkRequest}
        setTab={setTab}
      />
    </>
  );
}

interface CurrentViewProps {
  projectId: string;
  query: ReturnType<typeof useScreeningConfig>;
  tab: string | null;
  checkRequest: ReturnType<typeof useDuplicateCheck>;
  setTab: (value: string) => void;
}

function CurrentView({projectId, query, tab, checkRequest, setTab}: CurrentViewProps) {
  if (query.isPending) return <LoadingState />;
  if (query.isError) {
    return (
      <ErrorState
        title={t('screening', 'loadErrorTitle')}
        message={screeningErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const config = query.data;

  if (tab === 'settings' && config.can_manage) {
    return <ScreeningSettings projectId={projectId} config={config} />;
  }
  if (tab === 'duplicates') {
    return <DuplicatesView key={projectId} projectId={projectId} check={checkRequest} />;
  }
  if (config.reviewer_count === null) {
    return <NotSetUp config={config} onOpenSettings={() => setTab('settings')} />;
  }
  if (tab === 'calibration' && config.can_manage) {
    return <CalibrationView projectId={projectId} enrolled={config.enrolled} />;
  }
  if (tab === 'full_text') {
    if (config.full_text_reviewer_count === null) {
      return <FullTextOff config={config} onOpenSettings={() => setTab('settings')} />;
    }
    // Keyed by phase: switching sub-view starts a fresh workspace (selection, view, panel).
    return <ScreeningWorkspace key="full_text" projectId={projectId} config={config} phase="full_text" />;
  }
  return <ScreeningWorkspace key="title_abstract" projectId={projectId} config={config} phase="title_abstract" />;
}
