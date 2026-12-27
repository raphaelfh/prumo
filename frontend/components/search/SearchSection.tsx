/** The Sources view: every search of the project, with what it brought in, and the panels that add one. */
import {zodResolver} from '@hookform/resolvers/zod';
import {ClipboardPaste, NotebookPen} from 'lucide-react';
import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {useForm, useFormState} from 'react-hook-form';
import {useSearchParams} from 'react-router';

import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {ErrorState} from '@/components/patterns/ErrorState';
import {CorrectSearchDialog} from '@/components/search/CorrectSearchDialog';
import {LogSearchPanel} from '@/components/search/LogSearchPanel';
import {PastePubmedPanel} from '@/components/search/PastePubmedPanel';
import {RegisterPanel} from '@/components/search/RegisterPanel';
import {RunEndedAlert} from '@/components/search/RunEndedAlert';
import {SearchListSkeleton} from '@/components/search/SearchListSkeleton';
import {SourceList} from '@/components/search/SourceList';
import {WithdrawSearchDialog} from '@/components/search/WithdrawSearchDialog';
import {Button} from '@/components/ui/button';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {useViewActive} from '@/contexts/ViewActiveContext';
import {useSourcesQuery} from '@/hooks/protocol/useProtocolQuery';
import {forgetRun} from '@/hooks/search/useHeldRun';
import {usePanelGuard} from '@/hooks/search/usePanelGuard';
import {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useRunRegister} from '@/hooks/search/useRegisterSearch';
import {useSearches} from '@/hooks/search/useSearches';
import {useStrategyRead} from '@/hooks/search/useStrategyRead';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import {focusableUntilBlur, returnFocus} from '@/lib/dialogOpener';
import {searchViewLink} from '@/lib/protocol/view';
import {importUnderWay} from '@/lib/search/rowStatus';
import {registerErrorMessage, runEndedMessage, searchErrorMessage} from '@/lib/search/searchErrors';
import {emptyLogValues, logSearchSchema, logValuesOf, type LogSearchForm} from '@/lib/search/searchForm';
import {sourceGroups} from '@/lib/search/sourceGroups';
import {searchSourceLabel, type ImportSearch, type SearchSource} from '@/lib/search/sources';
import type {SearchStarted, SearchRow} from '@/services/searchService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

/** What is in the paste box. `seed` is the text *Run again* put there; `load` remounts the panel. */
const EMPTY_BOX = {text: '', seed: '', load: 0};

/** The log panel besides its form. `session` remounts it; `saved` is the search its first file made. */
const EMPTY_LOG = {session: 0, saved: null as LoggedSearch | null, lostAt: null as number | null};

type LoggedSearch = {id: string; source: NonNullable<ImportSearch['source']>; name: string; searchedOn: string};

/**
 * The file dialog and the search it brings files to. `key` changes with the
 * search, so a file that stopped goes on wherever it is opened from. A search
 * not made yet also gets a new one after a lost answer: the panel reopens its
 * dialog only once the list has been read, so nothing stays locked in it.
 */
interface Files {
  open: boolean;
  key: string;
  searchId: string | null;
  forSearch: {search: ImportSearch; name: string; searchedOn: string};
  fromPanel: boolean;
  /** The button that opened it: the dialog has no trigger of its own to give the focus back to. */
  opener: HTMLElement | null;
}

/** A row being corrected or withdrawn, as it was when asked. `load` remounts the dialogs. */
interface Change {
  row: SearchRow;
  dialog: 'correct' | 'withdraw' | null;
  load: number;
}

export function SearchSection({projectId}: {projectId: string}) {
  const {data, isError, dataUpdatedAt, refetch} = useSearches(projectId);
  const [searchParams] = useSearchParams();
  // False while Articles is shown: this view is kept under it.
  const active = useViewActive();
  const panel = searchParams.get('searchPanel');
  // The strategy: the register panel searches its concepts, and one gives PubMed a row.
  const reading = useStrategyRead(projectId, true);
  // The databases of the protocol. The searches never wait for them: their rows join when it answers.
  const sources = useSourcesQuery(projectId, true);
  const pubmedReady = reading.document !== null || (sources.read !== null && sources.read.origin !== 'none');
  const groups = sourceGroups(data?.searches ?? [], sources.read?.databases ?? [], pubmedReady);
  // The two registers always have a row, so they alone are nothing.
  const nothingYet =
    data?.searches.length === 0 && groups.databases.length === 0 && !groups.registers.some((group) => group.planned);
  // Until both reads answer, the empty state keeps its place unseen: rows can still take it.
  const settled =
    (reading.page !== undefined || reading.loadError !== null) && (sources.answered || sources.error !== null);
  // The last search run here: said when its import did not start.
  const [saved, setSaved] = useState<(SearchStarted & {from: 'paste' | 'register'}) | null>(null);
  // The search whose row takes the focus, once it is in the list. `away`: it was saved while Articles was shown.
  const [toFocus, setToFocus] = useState<{id: string; away: boolean} | null>(null);
  const guardedNavigate = useGuardedNavigate();
  // Opens the Search view of the protocol; it starts nothing.
  const onBuild = () => guardedNavigate(searchViewLink(projectId));
  const [box, setBox] = useState(EMPTY_BOX);
  const [log, setLog] = useState(EMPTY_LOG);
  const [files, setFiles] = useState<Files | null>(null);
  // Held here: a correction can move its row to the other group, which remounts it.
  const [change, setChange] = useState<Change | null>(null);
  const form = useForm<LogSearchForm>({
    resolver: zodResolver(logSearchSchema),
    defaultValues: emptyLogValues(),
    // The panel focuses the first refused field in the order of the screen.
    shouldFocusError: false,
  });
  const {isDirty} = useFormState({control: form.control});
  const root = useRef<HTMLDivElement>(null);
  const refusedQuery = usePubmedImportRuns((state) => state.refusedQueries[projectId]);
  const keepRefusedQuery = usePubmedImportRuns((state) => state.keepRefusedQuery);
  const dropRefusedQuery = usePubmedImportRuns((state) => state.dropRefusedQuery);
  // Held here: a run must not go with its panel, or how it ended would be told to nobody.
  const pasteRun = useRunPubmedQuery(projectId, {onRefused: (_error, {query}) => keepRefusedQuery(projectId, query)});
  const registerRun = useRunRegister(projectId);

  // The text of a run under way was sent: closing its panel loses nothing.
  const sentQuery = pasteRun.isPending ? pasteRun.variables.query : null;
  const pasteUnsaved = box.text.trim() !== '' && box.text !== box.seed && box.text !== sentQuery;
  // Once a file made the search, nothing typed is left to lose.
  const logUnsaved = isDirty && log.saved === null;
  const unsaved = pasteUnsaved || logUnsaved;
  const guard = usePanelGuard({
    panel,
    unsaved,
    // Always there for a person who may write.
    fallbackFocus: () => root.current?.querySelector<HTMLElement>('[data-offer-register]') ?? null,
    discard: () => {
      setBox(({load}) => ({...EMPTY_BOX, load}));
      form.reset(emptyLogValues());
      setLog(({session}) => ({...EMPTY_LOG, session: session + 1}));
    },
  });
  // Unsaved text keeps its panel while the URL is away from it.
  const shown = logUnsaved ? 'log' : pasteUnsaved ? 'paste' : guard.panel;

  // As the paste panel opens, whatever opened it, or as the refusal arrives while it is open,
  // its empty box gets back the text of a run under way or refused.
  const [seen, setSeen] = useState<{shown: string | null; refusedQuery?: string}>({shown: null});
  if (shown !== seen.shown || refusedQuery !== seen.refusedQuery) {
    setSeen({shown, refusedQuery});
    const queryBack = sentQuery ?? refusedQuery;
    if (shown === 'paste' && box.text === '' && queryBack) setBox((current) => ({...current, text: queryBack}));
  }
  // From then on the text is the box's own. Not before the refusal shows: until then nothing asks about it.
  const boxHasIt = shown === 'paste' && sentQuery === null && refusedQuery !== undefined && box.text === refusedQuery;
  useEffect(() => {
    if (boxHasIt) dropRefusedQuery(projectId);
  }, [boxHasIt, dropRefusedQuery, projectId]);

  // A run's answer outlives the render that sent it, and may outlive its panel: it goes to the
  // latest handler, which does not close a panel opened since.
  const runSaved = (from: 'paste' | 'register', run: SearchStarted) => {
    setSaved({...run, from});
    // A later query was saved: an earlier refused one is not offered again.
    if (from === 'paste') dropRefusedQuery(projectId);
    setToFocus(shown === from ? {id: run.search_id, away: !active} : null);
    if (shown === from) guard.done();
  };
  const latestRunSaved = useRef(runSaved);
  useEffect(() => {
    latestRunSaved.current = runSaved;
  });
  // The words of a refused strategy are named by place: of another version there is nothing to name.
  const sameStrategy = !reading.unsaved && registerRun.variables?.strategy_version === reading.saved?.row_version;
  // Each run with the panel that says how it ended while open.
  const heldRuns = [
    {
      panel: 'paste',
      run: pasteRun,
      source: 'pubmed',
      why: (error: Error) => searchErrorMessage(error),
    },
    {
      panel: 'register',
      run: registerRun,
      source: 'clinicaltrials',
      why: (error: Error) => registerErrorMessage(error, sameStrategy ? reading : {document: null}, 'run'),
    },
  ] as const;
  // Another search is started or saved: what was told of an earlier run is over.
  const forgetEndedRuns = () => {
    for (const held of heldRuns) {
      if (held.panel !== shown) forgetRun(held.run);
    }
  };
  // As a run's answer, that of a logged search goes to the latest handler: Articles may be shown by then.
  const searchLogged = (id: string) => {
    forgetEndedRuns();
    setToFocus({id, away: !active});
    guard.done();
  };
  const latestSearchLogged = useRef(searchLogged);
  useEffect(() => {
    latestSearchLogged.current = searchLogged;
  });
  // A save from either panel.
  const forgetOnSave = useEffectEvent(forgetEndedRuns);
  useEffect(() => {
    if (saved) forgetOnSave();
  }, [saved]);

  // Once the list shows that import under way, "did not start" is over for good.
  const savedRow = data?.searches.find((row) => row.id === saved?.search_id);
  const [startedId, setStartedId] = useState<string | null>(null);
  if (savedRow && savedRow.id !== startedId && importUnderWay(savedRow)) setStartedId(savedRow.id);

  // A toast already said that its import did not start: over for good too.
  const [toldId, setToldId] = useState<string | null>(null);
  const savedRun = saved?.from === 'paste' ? pasteRun : registerRun;
  if (saved && savedRun.told && savedRun.data?.search_id === saved.search_id && saved.search_id !== toldId) {
    setToldId(saved.search_id);
  }

  const canReview = data?.can_review ?? false;
  const openPaste = () => {
    setSaved(null);
    forgetEndedRuns();
    guard.open('paste');
  };
  const runAgain = (query: string) => {
    setSaved(null);
    forgetEndedRuns();
    guard.open('paste', () => setBox(({load}) => ({text: query, seed: query, load: load + 1})));
  };

  const openRegister = () => {
    setSaved(null);
    forgetEndedRuns();
    guard.open('register');
  };

  const openLogPanel = (prepare?: () => void) => {
    forgetEndedRuns();
    guard.open('log', prepare);
  };
  // A saved panel has nothing to keep: opening again starts a new one.
  const openLog = () => openLogPanel(log.saved ? () => {} : undefined);
  const logAgain = (row: SearchRow) => openLogPanel(() => form.reset(logValuesOf(row)));

  /** *Log a search* on the row of a source. */
  const logSource = (source: SearchSource, label: string | null) =>
    openLogPanel(() =>
      form.reset({
        ...emptyLogValues(),
        source,
        name: label ?? '',
        kind: source === 'ictrp' ? 'register' : 'database',
      }),
    );

  /** Opens the dialog for a search: the one of this log panel, or a row's. */
  const openFiles = (
    forSearch: Files['forSearch'],
    searchId: string | null,
    fromPanel: boolean,
    opener: HTMLElement | null,
  ) =>
    setFiles((current) => ({
      open: true,
      key:
        current && current.searchId === searchId && searchId
          ? current.key
          : (searchId ?? `new-${log.session}-${log.lostAt ?? 0}`),
      searchId,
      forSearch,
      fromPanel,
      opener,
    }));
  const addFile = (row: SearchRow, opener: HTMLElement) =>
    openFiles(
      {
        search: {id: row.id, source: row.source},
        name: searchSourceLabel(row.source, row.source_label),
        searchedOn: row.searched_on,
      },
      row.id,
      false,
      opener,
    );

  const openChange = (row: SearchRow, dialog: Change['dialog']) =>
    setChange((current) => ({row, dialog, load: (current?.load ?? 0) + 1}));
  const closeChange = () => setChange((current) => current && {...current, dialog: null});

  /** A dialog of a row closes onto the row's menu, or onto the row once a withdrawal removed it. */
  const focusChanged = (event: Event) => {
    event.preventDefault();
    // *Withdraw*, offered by the correction, took over.
    if (!change || document.querySelector('[role="alertdialog"]')) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-search-id="${change.row.id}"]`);
    (row?.querySelector<HTMLElement>('[data-row-menu]') ?? row)?.focus();
    // Over: the fold that opened for it does not open again when its row moves later.
    setChange((current) => (current?.dialog ? current : null));
  };

  useSetHeaderActions(
    // With no search yet the page itself offers both, in words.
    canReview && !nothingYet ? (
      <>
        <Button variant="outline" size="sm" className="shrink-0" title={t('search', 'pasteOpen')} onClick={openPaste}>
          <ClipboardPaste className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
          <span className="sr-only @[46.25rem]/headerbar:not-sr-only">{t('search', 'pasteOpen')}</span>
        </Button>
        <Button variant="outline" size="sm" className="shrink-0" title={t('search', 'logOpen')} onClick={openLog}>
          <NotebookPen className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
          <span className="sr-only @[46.25rem]/headerbar:not-sr-only">{t('search', 'logOpen')}</span>
        </Button>
      </>
    ) : null,
  );

  useEffect(() => {
    if (!toFocus || !active) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-search-id="${toFocus.id}"]`);
    if (!row) return;
    // On return to this view, the control that brought the person here keeps the focus.
    if (!toFocus.away || document.activeElement === document.body) row.focus();
    setToFocus(null);
  }, [toFocus, data, active]);

  return (
    <div ref={root} className="space-y-3 p-2 text-[13px]">
      {canReview && shown === 'paste' && (
        <PastePubmedPanel
          key={box.load}
          projectId={projectId}
          text={box.text}
          onTextChange={(text) => setBox((current) => ({...current, text}))}
          run={pasteRun}
          onSaved={(run) => latestRunSaved.current('paste', run)}
          onClose={guard.close}
        />
      )}
      {canReview && shown === 'register' && (
        <RegisterPanel
          projectId={projectId}
          reading={reading}
          onBuild={onBuild}
          onLogIctrp={() => logSource('ictrp', null)}
          run={registerRun}
          onStarted={(run) => latestRunSaved.current('register', run)}
          onClose={guard.close}
        />
      )}
      {canReview && shown === 'log' && (
        <LogSearchPanel
          key={log.session}
          projectId={projectId}
          form={form}
          saved={log.saved}
          savedRow={data?.searches.find((row) => row.id === log.saved?.id)}
          // Until the list is read again the search of a lost answer is unknown.
          lost={log.lostAt === null ? null : dataUpdatedAt < log.lostAt ? 'reading' : 'read'}
          onLogged={(id) => latestSearchLogged.current(id)}
          onAddFile={(forSearch, opener) => openFiles(forSearch, log.saved?.id ?? null, true, opener)}
          onPaste={openPaste}
          onSearchRegister={openRegister}
          onClose={() => {
            if (!log.saved) return guard.close();
            setToFocus({id: log.saved.id, away: false});
            guard.done();
          }}
        />
      )}
      {files && canReview && (
        <RISImportDialog
          key={files.key}
          open={files.open}
          onOpenChange={(open) => setFiles((current) => current && {...current, open})}
          projectId={projectId}
          forSearch={files.forSearch}
          onCloseAutoFocus={(event) => {
            const {opener, fromPanel, searchId} = files;
            // A saved search replaces the panel's Add file, a lost answer disables it, a withdrawal removes a row's.
            const fallback = fromPanel ? '[data-log-heading]' : `[data-search-id="${searchId}"]`;
            returnFocus(event, opener, () => root.current?.querySelector<HTMLElement>(fallback));
          }}
          onSearch={(search) => {
            if (!files.fromPanel) return;
            forgetEndedRuns();
            const named = {
              id: search.id,
              source: search.source,
              name: searchSourceLabel(search.source, search.source_label),
              searchedOn: search.searched_on,
            };
            setLog((current) => ({...current, saved: named, lostAt: null}));
            setFiles(
              (current) =>
                current && {
                  ...current,
                  searchId: named.id,
                  forSearch: {search: {id: named.id, source: named.source}, name: named.name, searchedOn: named.searchedOn},
                },
            );
          }}
          onAnswerLost={() => {
            if (files.fromPanel) setLog((current) => ({...current, lostAt: Date.now()}));
          }}
        />
      )}
      {change && (
        <>
          <CorrectSearchDialog
            key={`correct-${change.load}`}
            projectId={projectId}
            row={change.row}
            open={change.dialog === 'correct'}
            onClose={closeChange}
            onCloseAutoFocus={focusChanged}
            onWithdraw={() => openChange(change.row, 'withdraw')}
          />
          <WithdrawSearchDialog
            key={`withdraw-${change.load}`}
            projectId={projectId}
            searchId={change.row.id}
            open={change.dialog === 'withdraw'}
            onClose={closeChange}
            onCloseAutoFocus={focusChanged}
          />
        </>
      )}
      {heldRuns.map(
        ({panel: from, run, source, why}) =>
          run.error &&
          shown !== from && (
            <RunEndedAlert
              key={from}
              message={runEndedMessage(source, why(run.error))}
              onClose={() => {
                // The button goes: the section takes the focus it held.
                focusableUntilBlur(root.current)?.focus();
                forgetRun(run);
              }}
            />
          ),
      )}
      {saved?.import_status === 'failed' && saved.search_id !== startedId && saved.search_id !== toldId && (
        <p role="status" className="max-w-[36em] text-foreground">
          {t('search', 'savedNotStarted')}
        </p>
      )}
      {data ? (
        <>
          {/* The rows on screen are the last good read: say that the latest one failed. */}
          {isError && (
            <div role="alert" className="flex flex-wrap items-center gap-x-2 text-destructive">
              <p>{t('search', 'loadErrorTitle')}</p>
              <Button variant="ghost" size="xs" onClick={() => void refetch()}>
                {t('search', 'retry')}
              </Button>
            </div>
          )}
          {!data.can_review && <p className="max-w-[36em] text-muted-foreground">{t('search', 'readOnly')}</p>}
          {nothingYet && (
            <div className={cn('max-w-[36em] py-6', !settled && 'invisible')}>
              <h2 className="font-medium text-foreground">{t('search', 'emptyTitle')}</h2>
              <p className="text-muted-foreground">{t('search', 'emptyBody')}</p>
              {data.can_review && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={onBuild}>
                    {t('strategy', 'build')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={openPaste}>
                    {t('search', 'pasteOpen')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={openLog}>
                    {t('search', 'logOpen')}
                  </Button>
                </div>
              )}
            </div>
          )}
          <SourceList
            databases={groups.databases}
            registers={groups.registers}
            comparedWith={data.compared_with}
            // A dialog gives the focus back to its row; a search just saved takes it.
            focusId={change?.row.id ?? (files?.open ? files.searchId : null) ?? toFocus?.id ?? null}
            canReview={data.can_review}
            onPaste={openPaste}
            onSearchRegister={openRegister}
            onLog={logSource}
            actions={{
              projectId,
              onRunAgain: data.can_review ? runAgain : undefined,
              onAddFile: data.can_review ? addFile : undefined,
              onLogAgain: data.can_review ? logAgain : undefined,
              onCorrect: (row) => openChange(row, 'correct'),
              onWithdraw: (row) => openChange(row, 'withdraw'),
              onRetry: () => setSaved(null),
            }}
          />
        </>
      ) : isError ? (
        <ErrorState
          title={t('search', 'loadErrorTitle')}
          message={t('search', 'loadErrorMessage')}
          onRetry={() => void refetch()}
        />
      ) : (
        <SearchListSkeleton />
      )}
    </div>
  );
}
