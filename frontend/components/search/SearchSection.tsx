/** The Sources view: every search of the project, with what it brought in, and the panels that add one. */
import {zodResolver} from '@hookform/resolvers/zod';
import {useEffect, useEffectEvent, useId, useRef, useState} from 'react';
import {useForm, useFormState} from 'react-hook-form';
import {useLocation, useNavigationType, useSearchParams} from 'react-router';

import {FileImportDialogs, type FileImportMethod} from '@/components/articles/FileImportDialogs';
import {LINE_LINK} from '@/components/protocol/draftCopy';
import {ErrorState} from '@/components/patterns/ErrorState';
import {AddSearchMenu} from '@/components/search/AddSearchMenu';
import {CorrectSearchDialog} from '@/components/search/CorrectSearchDialog';
import {LogSearchPanel} from '@/components/search/LogSearchPanel';
import {MayGo} from '@/components/search/MayGo';
import {PastePubmedPanel, type BoxTitle, type UpdateHold} from '@/components/search/PastePubmedPanel';
import {RegisterPanel} from '@/components/search/RegisterPanel';
import {RunEndedAlert} from '@/components/search/RunEndedAlert';
import {SearchListSkeleton} from '@/components/search/SearchListSkeleton';
import {SourceList} from '@/components/search/SourceList';
import {UnnamedImports} from '@/components/search/UnnamedImports';
import {WithdrawSearchDialog} from '@/components/search/WithdrawSearchDialog';
import {Button} from '@/components/ui/button';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {useViewActive} from '@/contexts/ViewActiveContext';
import {useProtocolRead} from '@/hooks/protocol/useProtocolDocument';
import {useFreshSources} from '@/hooks/search/useFreshSources';
import {forgetRun} from '@/hooks/search/useHeldRun';
import {usePanelGuard} from '@/hooks/search/usePanelGuard';
import {useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {useRunRegister} from '@/hooks/search/useRegisterSearch';
import {useStrategyRead} from '@/hooks/search/useStrategyRead';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import {focusableUntilBlur, returnFocus} from '@/lib/dialogOpener';
import {sameQuery, searchState} from '@/lib/protocol/searchState';
import {searchViewLink, type FOCUS_SOURCES} from '@/lib/protocol/view';
import {isLivePubmed, queryOnOffer, type QueryOnOffer} from '@/lib/search/queryOnOffer';
import {registerReading} from '@/lib/search/registerReading';
import {importUnderWay} from '@/lib/search/rowStatus';
import {
  plannedRunMessage,
  registerErrorMessage,
  runEndedMessage,
  runErrorMessage,
  RunNotSent,
  sourcesUnreadMessage,
  strategyReadMessage,
} from '@/lib/search/searchErrors';
import {emptyLogValues, logSearchSchema, logValuesOf, type LogSearchForm} from '@/lib/search/searchForm';
import {sourceGroups} from '@/lib/search/sourceGroups';
import {localToday, searchSourceLabel, type GivenSearch, type ImportSearch, type SearchSource} from '@/lib/search/sources';
import {updateNotes} from '@/lib/search/updateNotes';
import type {SearchStarted, SearchRow} from '@/services/searchService';
import {usePubmedImportRuns, type RunFrom} from '@/stores/pubmedImportRuns';

/**
 * What is in the paste box. `seed` is the text a row put there, `notes` its lines on why, for who may save to
 * the protocol as it is known by then; `load` remounts the panel. `version`: the seed is the query on offer,
 * and runs as such for as long as it is not edited. `filled`: something was put in it, also when it is empty by now.
 */
interface Box {
  text: string;
  seed: string;
  load: number;
  filled: boolean;
  title: BoxTitle;
  notes: (canSave: boolean | null) => string[];
  version: number | null;
  /** The PubMed runs known as an update was opened: one more since then stops it once. `null`: those shown. */
  seen: string[] | null;
}
const EMPTY_BOX: Box = {text: '', seed: '', load: 0, filled: false, title: 'pasteOpen', notes: () => [], version: null, seen: null};

/**
 * The paste box in the address, when a row put the text in it. That text is not in the address: after a reload
 * there is none, and the box is not opened without it.
 */
const FILLED_BOX = 'filled';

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
  /** The dialog that is open: one for PubMed's own files, one for every RIS file. */
  method: FileImportMethod | null;
  key: string;
  searchId: string | null;
  /** `null`: *Import files*, which asks for the source. */
  forSearch: GivenSearch | null;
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
  // The databases and the query of the protocol, and the searches. These never wait for the protocol:
  // its rows join when it answers.
  const {sources, searches, state, ask} = useFreshSources(projectId);
  const {data, isError, dataUpdatedAt} = searches;
  const [searchParams] = useSearchParams();
  // False while Articles is shown: this view is kept under it.
  const active = useViewActive();
  // A link that leads here asks for the focus once; a reload and Back keep its state, and do not.
  const location = useLocation();
  const isNewVisit = useNavigationType() !== 'POP';
  const arrivedBy =
    isNewVisit && (location.state as Partial<typeof FOCUS_SOURCES> | null)?.focusSources ? location.key : null;
  const panel = searchParams.get('searchPanel');
  // The strategy in Search: one gives PubMed a row, and the register panel its concepts when the protocol holds none.
  const reading = useStrategyRead(projectId, true);
  const register = registerReading(sources, state, reading, ask);
  // After *Start over* there is none, though the server still holds one.
  const working = reading.document ? reading.saved : null;
  // Until the protocol was read nobody knows whether it holds a query of its own.
  const offer = sources.read ? queryOnOffer(sources.read, working) : null;
  // Who may save to the protocol, as Search decides it: asked only when a line depends on it, `null` until answered.
  const asksWho = data?.can_review === true && offer?.from === 'working';
  const canSave = useProtocolRead(projectId, asksWho).data?.can_edit ?? null;
  const differs = working !== null && sources.read !== null && searchState(sources.read, working.query_text) === 'different';
  const pubmedReady = reading.document !== null || (sources.read !== null && sources.read.origin !== 'none');
  const groups = sourceGroups(data?.searches ?? [], sources.read?.databases ?? [], pubmedReady);
  const pubmedRow = groups.databases.find(({source}) => source === 'pubmed');
  const strategyFailed = reading.page === undefined && reading.loadError !== null;
  // The two registers always have a row, so they alone are nothing. A strategy not read may be one.
  const nothingYet =
    !strategyFailed &&
    data?.searches.length === 0 && groups.databases.length === 0 && !groups.registers.some((group) => group.planned);
  // Until both reads answer, the empty state keeps its place unseen: rows can still take it.
  const settled = reading.page !== undefined && (sources.read !== null || sources.error !== null);
  // The last search run here: said when its import did not start.
  const [saved, setSaved] = useState<(SearchStarted & {from: RunFrom}) | null>(null);
  // The search whose row takes the focus, once it is in the list. `away`: it was saved while Articles was shown.
  const [toFocus, setToFocus] = useState<{id: string; away: boolean} | null>(null);
  const guardedNavigate = useGuardedNavigate();
  // Opens the Search view of the protocol; it starts nothing.
  const onSearch = () => guardedNavigate(searchViewLink(projectId));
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
  const pasteRun = useRunPubmedQuery(projectId, {
    // Of a run that had a version the text is not the person's own: *Update search* has it.
    onRefused: (_error, {query, strategyVersion}) => {
      if (strategyVersion === undefined) keepRefusedQuery(projectId, query);
    },
  });
  const registerRun = useRunRegister(projectId);
  // The run of PubMed's row. A refused one keeps no text for the box: the protocol has it.
  const planRun = useRunPubmedQuery(projectId, {
    why: (error, sent) => plannedRunMessage(error, sent.from),
    from: 'plan',
  });
  // One sent before the person left and came back: a toast tells how it ended, and what was read may be old.
  const isElsewhere = pasteRun.isElsewhere || registerRun.isElsewhere || planRun.isElsewhere;
  const wasElsewhere = useRef(isElsewhere);
  const askNow = useEffectEvent(ask);
  useEffect(() => {
    if (wasElsewhere.current && !isElsewhere) askNow();
    wasElsewhere.current = isElsewhere;
  }, [isElsewhere]);

  // The text of a run under way was sent: closing its panel loses nothing.
  const sent = pasteRun.isPending ? pasteRun.variables : null;
  const sentQuery = sent?.query ?? null;
  const pasteUnsaved = box.text.trim() !== '' && box.text !== box.seed && box.text !== sentQuery;
  // Once a file made the search, nothing typed is left to lose.
  const logUnsaved = isDirty && log.saved === null;
  const unsaved = pasteUnsaved || logUnsaved;
  const queryBack = sentQuery ?? refusedQuery;
  const guard = usePanelGuard({
    panel,
    isLost: panel === FILLED_BOX && !box.filled && !queryBack,
    unsaved,
    // In the header, always there for a person who may write.
    fallbackFocus: () => document.querySelector<HTMLElement>('[data-add-search]'),
    discard: () => {
      setBox(({load}) => ({...EMPTY_BOX, load}));
      form.reset(emptyLogValues());
      setLog(({session}) => ({...EMPTY_LOG, session: session + 1}));
    },
  });
  // Unsaved text keeps its panel while the URL is away from it.
  const shown = logUnsaved ? 'log' : pasteUnsaved || guard.panel === FILLED_BOX ? 'paste' : guard.panel;

  // As the paste panel opens, whatever opened it, or as the refusal arrives while it is open,
  // its empty box gets back the text of a run under way or refused.
  const [seen, setSeen] = useState<{shown: string | null; refusedQuery?: string}>({shown: null});
  if (shown !== seen.shown || refusedQuery !== seen.refusedQuery) {
    setSeen({shown, refusedQuery});
    if (shown === 'paste' && box.text === '' && queryBack) {
      // The query of an update stays one: unedited, it is not the person's own text.
      const version = sent?.strategyVersion ?? null;
      const seed = version === null ? box.seed : queryBack;
      const title = version === null ? 'pasteOpen' : 'updateSearch';
      setBox((current) => ({...current, text: queryBack, filled: true, title, seed, version, seen: sent?.checked?.seen ?? null}));
    }
  }
  // From then on the text is the box's own. Not before the refusal shows: until then nothing asks about it.
  const boxHasIt = shown === 'paste' && sentQuery === null && refusedQuery !== undefined && box.text === refusedQuery;
  useEffect(() => {
    if (boxHasIt) dropRefusedQuery(projectId);
  }, [boxHasIt, dropRefusedQuery, projectId]);

  // A run's answer outlives the render that sent it, and may outlive its panel: it goes to the
  // latest handler, which does not close a panel opened since.
  const runSaved = (from: RunFrom, run: SearchStarted) => {
    setSaved({...run, from});
    // A later query was saved: an earlier refused one is not offered again.
    if (from === 'paste') dropRefusedQuery(projectId);
    // A run of the row has no panel: a panel open by now keeps the focus.
    const stillThere = from === 'plan' ? shown === null : shown === from;
    setToFocus(stillThere ? {id: run.search_id, away: !active} : null);
    if (shown === from) guard.done();
  };
  const latestRunSaved = useRef(runSaved);
  useEffect(() => {
    latestRunSaved.current = runSaved;
  });
  // The words of a refused strategy are named by place: of another version there is nothing to name.
  const sameStrategy =
    !register.reading.unsaved &&
    registerRun.variables?.strategy_version === register.reading.saved?.row_version;
  // Each run with the panel that says how it ended while open.
  const heldRuns = [
    {
      panel: 'paste',
      run: pasteRun,
      source: 'pubmed',
      why: runErrorMessage,
    },
    {
      panel: 'register',
      run: registerRun,
      source: 'clinicaltrials',
      why: (error: Error) => registerErrorMessage(error, sameStrategy ? register.reading : {document: null}, 'run'),
    },
    // No panel: PubMed's row says it, for as long as there is one.
    {panel: 'plan', run: planRun, source: 'pubmed', why: (error: Error) => plannedRunMessage(error, planRun.variables?.from)},
  ] as const;
  // Another search is started or saved: what was told of an earlier run is over. Opening a panel is
  // neither for PubMed's row: what its press said stands until the next press or the next saved search.
  const forgetEndedRuns = (but?: RunFrom) => {
    for (const held of heldRuns) {
      if (held.panel !== shown && held.panel !== but) forgetRun(held.run);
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
  // A save from a panel, or from PubMed's row.
  const forgetOnSave = useEffectEvent(forgetEndedRuns);
  useEffect(() => {
    if (saved) forgetOnSave(saved.from);
  }, [saved]);

  // Once the list shows that import under way, "did not start" is over for good.
  const savedRow = data?.searches.find((row) => row.id === saved?.search_id);
  const [startedId, setStartedId] = useState<string | null>(null);
  if (savedRow && savedRow.id !== startedId && importUnderWay(savedRow)) setStartedId(savedRow.id);

  // A toast already said that its import did not start: over for good too.
  const [toldId, setToldId] = useState<string | null>(null);
  const savedRun = {paste: pasteRun, register: registerRun, plan: planRun}[saved?.from ?? 'paste'];
  if (saved && savedRun.told && savedRun.data?.search_id === saved.search_id && saved.search_id !== toldId) {
    setToldId(saved.search_id);
  }

  const canReview = data?.can_review ?? false;
  const openPaste = () => {
    setSaved(null);
    forgetEndedRuns('plan');
    if (shown !== 'paste') guard.open('paste');
  };
  const openBox = (text: string, title: BoxTitle, why: Partial<Pick<Box, 'notes' | 'version' | 'seen'>> = {}) => {
    setSaved(null);
    forgetEndedRuns('plan');
    guard.open(FILLED_BOX, () =>
      setBox(({load}) => ({...EMPTY_BOX, text, seed: text, load: load + 1, filled: true, title, ...why})),
    );
  };

  /** What a run of the query on offer stands on: its press reads both again before it sends. */
  const shownRuns = () => (data?.searches ?? []).filter(isLivePubmed).map((row) => row.id);
  // An unedited update is the query on offer, not a text of the person's own.
  const updateVersion = box.version !== null && box.text === box.seed ? box.version : null;
  const updateHold = ((): UpdateHold | null => {
    if (updateVersion === null) return null;
    if (sources.read && !(offer && sameQuery(offer.query, box.seed))) return 'stale';
    return state === 'fresh' ? null : state === 'failed' ? 'unread' : 'asking';
  })();

  // One failure is said in one place, with one Try again: what is open and needs it, else PubMed's row, else here.
  const unreadId = useId();
  const sourcesUnread = sourcesUnreadMessage(sources.error === null ? 'searches' : isError ? 'both' : 'protocol');
  const needsStrategy = sources.read !== null && sources.read.origin !== 'saved';
  const failure = state === 'failed' ? 'sources' : strategyFailed && needsStrategy ? 'strategy' : null;
  const unread = failure && {
    id: unreadId,
    text:
      failure === 'sources'
        ? sourcesUnread
        : `${t('strategy', 'loadErrorTitle')}. ${strategyReadMessage(reading.loadError)}`,
    onRetry: () => {
      // First: it asks for the list too, and the last to ask is the one waited for.
      if (reading.loadError) void reading.reload();
      ask();
    },
  };
  const saysUnread = ((): 'panel' | 'row' | 'section' => {
    if (!canReview) return 'section';
    if (shown === 'register' || (shown === 'paste' && updateHold === 'unread' && !pasteRun.isBusy)) return 'panel';
    return pubmedRow?.state === 'planned' ? 'row' : 'section';
  })();
  /** For a button here that goes: the section takes the focus it held. */
  const focusSection = () => focusableUntilBlur(root.current)?.focus();

  const runBox = (query: string) => {
    const checked = {seen: box.seen ?? shownRuns(), working};
    pasteRun.mutate(updateVersion === null ? {query} : {query, strategyVersion: updateVersion, checked}, {
      onSuccess: (started) => latestRunSaved.current('paste', started),
      onError: (error) => {
        // As after a run of the row.
        if (!(error instanceof RunNotSent)) ask();
        // Said once: a person who read it may still want the run.
        else if (error.reason === 'ran') setBox((current) => ({...current, seen: null}));
      },
    });
  };

  /** The press of PubMed's row. */
  const runOffer = ({from, query, version}: QueryOnOffer) => {
    const taken = planRun.mutate(
      {query, strategyVersion: version, checked: {seen: shownRuns(), working}, from},
      {
        onSuccess: (run) => latestRunSaved.current('plan', run),
        onError: (error) => {
          // Refused or lost: what was read may be old. The strategy is read again with every ended run.
          if (!(error instanceof RunNotSent)) ask();
        },
      },
    );
    // A second press before the first is on screen says nothing new, and must not drop the first.
    if (!taken) return;
    setSaved(null);
    forgetEndedRuns('plan');
  };

  const openRegister = () => {
    setSaved(null);
    forgetEndedRuns('plan');
    guard.open('register');
  };

  const updateSearch = (row: SearchRow) => {
    if (row.source === 'clinicaltrials') return openRegister();
    if (!offer) return;
    const strategy = offer.from === 'protocol' ? sources.read?.document : working?.document;
    const today = localToday();
    const {unsaved: notStored} = reading;
    const notes: Box['notes'] = (maySave) =>
      updateNotes(offer, strategy ?? null, row, today, {unsaved: notStored, canSave: maySave});
    openBox(offer.query, 'updateSearch', {notes, version: offer.version, seen: shownRuns()});
  };

  const openLogPanel = (prepare?: () => void) => {
    forgetEndedRuns('plan');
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
      method: 'ris',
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

  /** One key: a file that stopped goes on when the dialog is opened again. */
  const importFiles = (opener: HTMLElement) =>
    setFiles({method: 'ris', key: 'import', searchId: null, forSearch: null, fromPanel: false, opener});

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
    canReview ? (
      <AddSearchMenu onImport={importFiles} onPaste={openPaste} onLog={openLog} onRegister={openRegister} />
    ) : null,
  );

  useEffect(() => {
    if (!toFocus || !active) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-search-id="${toFocus.id}"]`);
    if (!row) return;
    // On return to this view, the control that brought the person here keeps the focus.
    if (!toFocus.away || arrivedBy !== null || document.activeElement === document.body) row.focus();
    setToFocus(null);
  }, [toFocus, data, active, arrivedBy]);
  // A row that takes the focus, or a panel with a field of its own, goes first.
  const focusArrival = useEffectEvent(() => {
    if (!toFocus && !root.current?.contains(document.activeElement)) focusSection();
  });
  useEffect(() => {
    if (arrivedBy !== null && active) focusArrival();
  }, [arrivedBy, active]);

  return (
    <div
      ref={root}
      // On a phone the room under the last card keeps it clear of a toast.
      className="space-y-3 p-2 text-[13px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-sm:pb-24"
    >
      {canReview && shown === 'paste' && (
        <PastePubmedPanel
          key={box.load}
          projectId={projectId}
          text={box.text}
          title={box.title}
          notes={box.notes(canSave)}
          update={box.version === null ? null : {hold: updateHold}}
          unread={unread}
          rowBusy={planRun.isBusy}
          onTextChange={(text) => setBox((current) => ({...current, text}))}
          run={pasteRun}
          onRun={runBox}
          onClose={guard.close}
        />
      )}
      {canReview && shown === 'register' && (
        <RegisterPanel
          projectId={projectId}
          {...register}
          unread={unread}
          onBuild={onSearch}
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
        <FileImportDialogs
          key={files.key}
          method={files.method}
          onMethodChange={(method) => setFiles((current) => current && {...current, method})}
          projectId={projectId}
          forSearch={files.forSearch ?? undefined}
          onCloseAutoFocus={(event) => {
            const {opener, fromPanel, searchId} = files;
            // A saved search replaces the panel's Add file, a lost answer disables it, a withdrawal removes a row's.
            const row = searchId ? `[data-search-id="${searchId}"]` : '[data-add-search]';
            returnFocus(
              event,
              opener,
              () =>
                (fromPanel && document.querySelector<HTMLElement>('[data-log-heading]')) ||
                document.querySelector<HTMLElement>(row),
            );
          }}
          onSearch={(search) => {
            if (files.forSearch && !files.fromPanel) return;
            forgetEndedRuns();
            if (!files.fromPanel) return;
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
          // One PubMed file holds the whole search, so the panel is done: its row shows the import.
          onPubmedStarted={() => {
            forgetEndedRuns();
            ask();
            if (files.fromPanel) guard.done();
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
          // That the two could not be read is said for as long as it is true, and only there.
          !(run.error instanceof RunNotSent && run.error.unread) &&
          shown !== from &&
          !(from === 'plan' && pubmedRow) && (
            <RunEndedAlert
              key={from}
              message={runEndedMessage(source, why(run.error))}
              onClose={() => {
                focusSection();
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
          {!data.can_review && <p className="max-w-[36em] text-muted-foreground">{t('search', 'readOnly')}</p>}
          {nothingYet && (
            <div className={cn('max-w-[36em] py-6', !settled && 'invisible')}>
              <h2 className="font-medium text-foreground">{t('search', 'emptyTitle')}</h2>
              <p className="text-muted-foreground">{t('search', 'emptyBody')}</p>
              {data.can_review && (
                <div className="mt-3">
                  <Button variant="outline" size="sm" onClick={onSearch}>
                    {t('strategy', 'build')}
                  </Button>
                </div>
              )}
            </div>
          )}
          {/* The rows on screen are the last good read: say that the latest one failed. */}
          {unread && saysUnread === 'section' && (
            <div role="alert" className="flex flex-wrap items-center gap-x-2 text-destructive">
              <p id={unread.id}>{unread.text}</p>
              <MayGo onGone={focusSection}>
                <Button variant="ghost" size="xs" onClick={unread.onRetry}>
                  {t('search', 'retry')}
                </Button>
              </MayGo>
            </div>
          )}
          {differs && (
            <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
              <p>{t('search', 'strategyDiffers')}</p>
              <Button variant="link" size="xs" className={LINE_LINK} onClick={onSearch}>
                {t('protocolSearch', 'openSearch')}
              </Button>
            </div>
          )}
          <SourceList
            databases={groups.databases}
            registers={groups.registers}
            comparedWith={data.compared_with}
            // A dialog gives the focus back to its row; a search just saved takes it.
            focusId={change?.row.id ?? (files?.method ? files.searchId : null) ?? toFocus?.id ?? null}
            canReview={data.can_review}
            pubmed={{
              projectId,
              sources,
              state,
              unread,
              saysUnread: saysUnread === 'row',
              reading,
              offer,
              canSave,
              run: planRun,
              pasteBusy: pasteRun.isBusy,
              panel: shown === 'paste' || shown === 'register' || shown === 'log' ? shown : null,
              onRun: runOffer,
              onSearch,
              onOpenBox: (text, title) =>
                openBox(text, title, title === 'splitAndRun' ? {notes: () => [t('search', 'tooManySplit')]} : {}),
            }}
            onSearchRegister={openRegister}
            onLog={logSource}
            actions={{
              projectId,
              onUpdate: data.can_review ? updateSearch : undefined,
              onRunAgain: data.can_review ? (query) => openBox(query, 'repeatExact') : undefined,
              onAddFile: data.can_review ? addFile : undefined,
              onLogAgain: data.can_review ? logAgain : undefined,
              onCorrect: (row) => openChange(row, 'correct'),
              onWithdraw: (row) => openChange(row, 'withdraw'),
              onRetry: () => setSaved(null),
            }}
          />
          <UnnamedImports list={data} onImport={importFiles} />
        </>
      ) : isError ? (
        <div role="alert">
          <MayGo onGone={focusSection} className="block">
            <ErrorState
              title={sourcesUnread}
              message={t('search', 'loadErrorMessage')}
              onRetry={ask}
            />
          </MayGo>
        </div>
      ) : (
        <SearchListSkeleton />
      )}
    </div>
  );
}
