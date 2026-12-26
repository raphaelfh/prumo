/**
 * The Search section's two views. Both stay mounted once seen, one hidden, so a
 * switch loses no typed text; the strategy draft is read here, above both, and so
 * is the search just started, which either view may start and Sources shows.
 */
import {useCallback, useEffect, useRef, useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {getSectionViews, viewFromUrl} from '@/components/layout/sectionViews';
import {SearchSection} from '@/components/search/SearchSection';
import {StrategyView} from '@/components/search/strategy/StrategyView';
import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import type {SearchStarted} from '@/services/searchService';

export function SearchTab({projectId}: {projectId: string}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const {pathname} = useLocation();
  const guardedNavigate = useGuardedNavigate();
  const {value: view} = viewFromUrl(getSectionViews('search'), searchParams);
  const onStrategy = view === 'strategy';
  const [visited, setVisited] = useState(onStrategy);
  if (onStrategy && !visited) setVisited(true);
  // The register panel reads the strategy too, without the view having been opened.
  const registerOpen = searchParams.get('searchPanel') === 'register';
  const draft = useStrategyDraft(projectId, visited || registerOpen, onStrategy);
  // How many of its boxes hold a text that cannot be saved yet: only leaving the section asks about them.
  const [unfinished, setUnfinished] = useState(0);
  const onUnfinished = useCallback((change: 1 | -1) => setUnfinished((count) => count + change), []);
  // The last search run here: said when its import did not start, and focused.
  const [saved, setSaved] = useState<SearchStarted | null>(null);
  const [toFocus, setToFocus] = useState<string | null>(null);
  const onStarted = (started: SearchStarted | null) => {
    setSaved(started);
    if (started) setToFocus(started.search_id);
  };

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
        draft={draft}
        visible={!onStrategy}
        saved={saved}
        toFocus={toFocus}
        onStarted={onStarted}
        onFocus={setToFocus}
        unsavedStrategy={draft.unsaved || unfinished > 0}
        strategySentOnLeave={draft.sentOnLeave && unfinished === 0}
        onAbandonStrategy={draft.abandon}
        onBuild={() => setSearchParams(paramsWith({searchTab: 'strategy'}), {replace: true})}
      />
      {visited && (
        <StrategyView
          projectId={projectId}
          draft={draft}
          visible={onStrategy}
          onUnfinished={onUnfinished}
          onStarted={(started) => {
            onStarted(started);
            setSearchParams(paramsWith({searchTab: 'sources'}), {replace: true});
          }}
          // Guarded: the panel it opens would take the place of one with unsaved text.
          onLogSearch={() => guardedNavigate(`${pathname}?${paramsWith({searchTab: 'sources', searchPanel: 'log'})}`)}
        />
      )}
    </>
  );
}
