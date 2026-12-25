/**
 * The Search section's two views. Both stay mounted once seen, one hidden, so a
 * switch loses no typed text; the strategy draft is read here, above both.
 */
import {useEffect, useRef, useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {getSectionViews, viewFromUrl} from '@/components/layout/sectionViews';
import {SearchSection} from '@/components/search/SearchSection';
import {StrategyView} from '@/components/search/strategy/StrategyView';
import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';

export function SearchTab({projectId}: {projectId: string}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const {pathname} = useLocation();
  const guardedNavigate = useGuardedNavigate();
  const {value: view} = viewFromUrl(getSectionViews('search'), searchParams);
  const onStrategy = view === 'strategy';
  const [visited, setVisited] = useState(onStrategy);
  if (onStrategy && !visited) setVisited(true);
  const draft = useStrategyDraft(projectId, visited);

  const wasOnStrategy = useRef(onStrategy);
  useEffect(() => {
    if (wasOnStrategy.current === onStrategy) return;
    wasOnStrategy.current = onStrategy;
    if (!onStrategy) draft.flush();
  });

  const paramsWith = (changes: Record<string, string>) => {
    const next = new URLSearchParams(searchParams);
    for (const [name, value] of Object.entries(changes)) next.set(name, value);
    return next;
  };

  return (
    <>
      <SearchSection
        projectId={projectId}
        visible={!onStrategy}
        unsavedStrategy={draft.unsaved}
        strategySentOnLeave={draft.sentOnLeave}
        onAbandonStrategy={draft.abandon}
        onBuild={() => setSearchParams(paramsWith({searchTab: 'strategy'}), {replace: true})}
      />
      {visited && (
        <StrategyView
          projectId={projectId}
          draft={draft}
          visible={onStrategy}
          // Guarded: the panel it opens would take the place of one with unsaved text.
          onLogSearch={() => guardedNavigate(`${pathname}?${paramsWith({searchTab: 'sources', searchPanel: 'log'})}`)}
        />
      )}
    </>
  );
}
