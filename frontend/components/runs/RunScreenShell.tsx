/**
 * The run screen both kinds render (extraction, quality assessment): the
 * split workspace (form left, reader right), the run header with its ⌘K
 * palette and keyboard shortcuts, the published/revision banner, the
 * contexts the form reads (editability, what was published before), the
 * consensus resolve table, and the question before a step others feel.
 *
 * Everything lifecycle-shaped comes from `useRunLifecycleScreen`; a screen
 * supplies only what is its own — its title, progress, AI actions, form panel
 * and the template shape the consensus table resolves over.
 */

import { useRef, useState, type ReactNode } from 'react';
import { History } from 'lucide-react';

import { ConsensusResolutionPanel } from '@/components/runs/ConsensusResolutionPanel';
import { HITLPublishedBanner } from '@/components/runs/HITLStatusBadges';
import { NoFormNote } from '@/components/runs/NoFormNote';
import { PublishedBeforeProvider } from '@/components/runs/PublishedBefore';
import { RunEditabilityProvider } from '@/components/runs/RunEditabilityContext';
import { RunPdfContent } from '@/components/runs/RunPdfContent';
import { RunQuestionDialog } from '@/components/runs/RunQuestionDialog';
import type {
  ComparisonEntityType,
  ComparisonInstance,
  ConsensusTraceContext,
} from '@/components/runs/RunReviewerComparison';
import { UnsavedConsensusAnswers } from '@/components/runs/UnsavedConsensusAnswers';
import { RunSplitShell } from '@/components/runs/RunSplitShell';
import { RunHeader } from '@/components/runs/header';
// Imported directly (not via the RunHeader compound): Utility pulls in the
// app-wide NotificationCenter, which reaches the supabase client, and the
// shared compound must stay free of that.
import { Utility } from '@/components/runs/header/Utility';
import { useHeaderCompact } from '@/components/runs/header/useHeaderCompact';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSidebar } from '@/contexts/SidebarContext';
import type { RunLifecycleScreen, RunWorklist } from '@/hooks/runs/useRunLifecycleScreen';
import type { RunReader } from '@/hooks/runs/useRunReader';
import { useRunShortcuts } from '@/hooks/runs/useRunShortcuts';
import type { RunValues } from '@/hooks/runs/useRunValues';
import type { RunViewResponse } from '@/hooks/runs/types';
import type { ComparisonPermissions } from '@/hooks/shared/useComparisonPermissions';
import { t } from '@/lib/copy';
import { currentValuesToValuesMap } from '@/lib/extraction/publishedValues';
import { coordKey } from '@/lib/runs/coord';
import { answersWithheld, mayAnswer } from '@/lib/runs/editability';
import { sameAnswer } from '@/lib/runs/valueEquality';
import { runScreenSpec } from '@/lib/runs/runScreenKind';

interface RunScreenConsensus {
  entityTypes: ComparisonEntityType[];
  instances: ComparisonInstance[];
  /** The screen's AI trace; peer-identity gating is the shell's. */
  aiTrace: Omit<ConsensusTraceContext, 'showPeerIdentity' | 'currentUserId'>;
}

export interface RunScreenShellProps {
  lifecycle: RunLifecycleScreen;
  runDetail: RunViewResponse | undefined;
  permissions: ComparisonPermissions;
  currentUserId: string;
  worklist: RunWorklist;
  reader: RunReader;
  projectId: string;
  articleId: string;
  /** The breadcrumb identity, and any chips that follow it. */
  title: string;
  titleAdornment?: ReactNode;
  progress: { completed: number; total: number };
  /** The form's values: their save state, and what was published before a reopen. */
  values: Pick<RunValues, 'values' | 'saving' | 'conflicted' | 'resumeDraftAfterConflict' | 'saveState' | 'failing' | 'lastSavedAt' | 'saveNow' | 'publishedBefore' | 'unkept' | 'keepPublished'>;
  ai: {
    pendingCount: number;
    canExtract: boolean;
    extracting: boolean;
    onExtract: () => void;
    onOpenSuggestions: () => void;
  };
  formPanel: ReactNode;
  /** The consensus table's inputs; null while the screen cannot render it yet. */
  consensus: RunScreenConsensus | null;
}

export function RunScreenShell(props: RunScreenShellProps) {
  const { lifecycle, runDetail, permissions, worklist, reader, values } = props;
  const { kind, stage, compare, reopen, reveal, consensus } = lifecycle;
  const spec = runScreenSpec(kind);
  // App navigation sidebar (provided by RunWorkspaceShell): SidebarToggle + ⌘B
  // collapse it on lg+, MobileNav opens the drawer below lg.
  const { sidebarCollapsed, toggleSidebar, toggleMobile } = useSidebar();

  // ⌘K palette + the status popover its "View run status" action opens.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // What opened it last: ⌘K shows everything, a control the articles alone.
  // Apart from the open flag, so the content stays put while the palette closes.
  const [paletteOpener, setPaletteOpener] = useState<'keys' | 'counter' | 'more'>('keys');
  const counterRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const openPalette = (opener: typeof paletteOpener) => {
    setPaletteOpener(opener);
    setPaletteOpen(true);
  };
  const [statusOpen, setStatusOpen] = useState(false);
  const { ref: headerRef, compact: tightTitle } = useHeaderCompact(1024);
  const withheld = answersWithheld(runDetail, permissions.userRole);

  // Every run-screen binding ([ / ], ⌘K, Escape) lives in the one shared hook,
  // which owns the not-while-typing / no-modifier / end-of-list guards. ⌘B is
  // the workspace shell's, ⇧⌘B the panel toggle's.
  useRunShortcuts({
    articles: worklist.articles,
    currentArticleId: worklist.currentId,
    onNavigateToArticle: worklist.goToArticle,
    onTogglePalette: () => (paletteOpen ? setPaletteOpen(false) : openPalette('keys')),
    onClosePalette: () => setPaletteOpen(false),
  });

  // Each palette entry mirrors a control reachable in the current stage and role.
  const paletteActions: { id: string; label: string; run: () => void }[] = [];
  if (compare.available) {
    paletteActions.push({ id: 'compare', label: t('runs', 'compareToggleLabel'), run: compare.toggle });
  }
  if (lifecycle.startConsensus) {
    paletteActions.push({
      id: 'start-consensus',
      label: t('extraction', 'runHeaderStartConsensus'),
      run: lifecycle.startConsensus,
    });
  }
  if (spec.paletteOffersReopen && reopen.canReopen) {
    paletteActions.push({
      id: 'reopen',
      label: t('runs', 'reopenForRevision'),
      run: reopen.reopenRevision,
    });
  }
  if (spec.paletteOffersReopen && reopen.canReopenToExtract) {
    paletteActions.push({
      id: 'reopen-extraction',
      label: spec.reopenToExtract,
      run: reopen.reopenToExtract,
    });
  }
  paletteActions.push({ id: 'panel', label: t('runs', 'togglePanel'), run: reader.pdf.toggle });
  if (reveal.canReveal) {
    paletteActions.push({ id: 'reveal', label: t('runs', 'reveal'), run: reveal.onReveal });
  }
  if (stage != null) {
    paletteActions.push({ id: 'status', label: t('runs', 'viewRunStatus'), run: () => setStatusOpen(true) });
  }
  const pageable = worklist.articles.length > 1;
  // The pager is absent for an open article outside the list (`Worklist`).
  const paged = pageable && worklist.articles.some((a) => a.id === worklist.currentId);
  const articlesOnly = paletteOpener !== 'keys';

  const save = (
    <RunHeader.Save
      state={values.saveState}
      failing={values.failing}
      lastSavedAt={values.lastSavedAt}
      // A refused retry is told by the slot itself. Past the answering stage the server takes no answer.
      onRetry={stage !== 'extract' ? undefined : () => void (values.conflicted ? values.resumeDraftAfterConflict() : values.saveNow().catch(() => undefined))}
      hidden={stage === null || lifecycle.finalized || runDetail?.removed_duplicate?.takes_answers === false}
    />
  );
  // Below 64rem a failed save stands with its button among the controls, which are never cut, until
  // a save works: each next try leaves it there. What comes and goes at every other save stays by
  // the title, so that it moves no control.
  const failedInControls = tightTitle && values.failing;

  // HeaderShell (inside RunHeader) owns the @container/headerbar. The palette
  // is a SIBLING of the header, not a child: it renders above it.
  const header = (
    <>
      <RunHeader
        value={{
          kind,
          stage,
          isRevision: !!lifecycle.parentRunId,
          // Until a read succeeds the hook reports `reviewer`, which is a guess.
          role: permissions.roleKnown ? permissions.userRole : undefined,
          alone: lifecycle.alone,
          isBlind: !lifecycle.showPeerIdentity,
          canReveal: reveal.canReveal,
          onReveal: reveal.onReveal,
          progress: withheld ? { completed: 0, total: 0 } : props.progress,
          reviewers: lifecycle.reviewers.header,
          transition: lifecycle.transition,
          submitting: lifecycle.submitting,
          onJumpToDivergence: compare.jumpToDivergence,
        }}
      >
        <RunHeader.Left>
          <RunHeader.MobileNav onOpen={toggleMobile} />
          <RunHeader.SidebarToggle pressed={!sidebarCollapsed} onToggle={toggleSidebar} />
          <RunHeader.Breadcrumb onBack={worklist.exit} title={props.title} />
          {props.titleAdornment}
          {runDetail?.review_question_drift && (
            <ReviewQuestionDriftChip
              pinned={runDetail.review_question_revision}
              current={runDetail.project_protocol_revision}
            />
          )}
          {!failedInControls && save}
        </RunHeader.Left>

        <RunHeader.Center>
          {/* Self-guards: renders null below two articles or on an unknown id. */}
          <RunHeader.Worklist
            articles={worklist.articles}
            currentId={worklist.currentId}
            onNavigate={worklist.goToArticle}
            onChoose={() => openPalette('counter')}
            counterRef={counterRef}
          />
        </RunHeader.Center>

        <RunHeader.Right>
          <span ref={headerRef} aria-hidden="true" className="hidden" />
          {failedInControls && save}
          {stage != null && <RunHeader.RunStatus open={statusOpen} onOpenChange={setStatusOpen} />}
          {compare.available && (
            <RunHeader.CompareToggle
              active={compare.active}
              onToggle={compare.toggle}
              label={t('runs', 'compareToggleLabel')}
            />
          )}
          <RunHeader.AIActions
            pendingCount={props.ai.pendingCount}
            canExtract={props.ai.canExtract}
            extracting={props.ai.extracting}
            onExtract={props.ai.onExtract}
            onOpenSuggestions={props.ai.onOpenSuggestions}
          />
          <RunHeader.PrimaryAction />
          <Utility
            onGoToArticle={pageable && !paged ? () => openPalette('more') : undefined}
            // A phone has the switch at the bottom (RunSplitShell).
            onTogglePanel={reader.pdf.compact ? undefined : reader.pdf.toggle}
            moreRef={moreRef}
          >
            {lifecycle.startConsensus && (
              <RunHeader.MenuItem onSelect={lifecycle.startConsensus}>
                {t('extraction', 'runHeaderStartConsensus')}
              </RunHeader.MenuItem>
            )}
            {reopen.canReopen && (
              <RunHeader.MenuItem onSelect={reopen.reopenRevision}>
                {t('runs', reopen.reopening ? 'reopening' : 'reopenForRevision')}
              </RunHeader.MenuItem>
            )}
            {reopen.canReopenToExtract && (
              <RunHeader.MenuItem onSelect={reopen.reopenToExtract}>
                {spec.reopenToExtract}
              </RunHeader.MenuItem>
            )}
          </Utility>
          <RunHeader.PanelToggle pressed={reader.pdf.isOpen} onToggle={reader.pdf.toggle} />
        </RunHeader.Right>
      </RunHeader>

      <RunHeader.CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={articlesOnly ? [] : paletteActions}
        placeholder={articlesOnly ? t('runs', 'searchArticles') : undefined}
        articles={pageable ? worklist.articles : undefined}
        onNavigate={pageable ? worklist.goToArticle : undefined}
        onCloseAutoFocus={(event) => {
          if (!articlesOnly) return;
          event.preventDefault();
          (paletteOpener === 'counter' ? counterRef : moreRef).current?.focus();
        }}
      />
      <RunQuestionDialog question={lifecycle.question} onClose={lifecycle.dismissQuestion} />
    </>
  );

  // The consensus stage has one surface: the resolve table (D6).
  const consensusInputs = lifecycle.inConsensusStage && runDetail ? props.consensus : null;
  // The locked table shows what is stored. An answer the server refused stands beside it, as not saved.
  const stored = currentValuesToValuesMap(consensusInputs ? runDetail?.current_values ?? [] : []);
  const refused = Object.fromEntries(
    Object.entries(consensusInputs ? values.values : {}).filter(([key, value]) => !sameAnswer(stored[key], value)),
  );
  const placed = new Set(
    permissions.canResolveConflicts
      ? consensusInputs?.instances.flatMap((entry) =>
          (consensusInputs.entityTypes.find((section) => section.id === entry.entity_type_id)?.fields ?? [])
            .map((field) => coordKey(entry.id, field.id)))
      : [],
  );
  const formPanel = withheld ? <NoFormNote reason="not-published" />
    : runDetail && consensusInputs ? (
      <div className="h-full min-h-0 overflow-y-auto" data-testid={`${kind}-consensus-area`}>
        <ConsensusResolutionPanel
          summary={lifecycle.reviewers.summary}
          entityTypes={consensusInputs.entityTypes}
          instances={consensusInputs.instances}
          formValues={stored}
          refused={refused}
          consensus={consensus}
          peersRevealed={!!runDetail.peers_revealed}
          reviewerLabelById={lifecycle.reviewers.profiles.labelById}
          reviewerAvatarById={lifecycle.reviewers.profiles.avatarById}
          // Resolving is an arbitrator action (ADR-0018); the backend 403s the rest.
          canResolve={permissions.canResolveConflicts}
          // Consensus AI trace (D2): a top-level channel; peer cross-marks
          // collapse to self in blind review (the server strips peer rows too).
          aiTrace={{
            ...consensusInputs.aiTrace,
            showPeerIdentity: lifecycle.showPeerIdentity,
            currentUserId: props.currentUserId || null,
          }}
        />
      </div>
    ) : (
      props.formPanel
    );

  // Both the banner's "Keep all" and every question's "Published before" read these.
  return (
    <RunEditabilityProvider
      stage={stage}
      // Gates "Run by {name}".
      showPeerIdentity={lifecycle.showPeerIdentity}
      forceReadOnly={!mayAnswer(runDetail, permissions.userRole)}
    >
    <PublishedBeforeProvider
      value={{ before: values.publishedBefore, unkept: values.unkept, values: values.values, keep: values.keepPublished, busy: values.saving }}
    >
    <RunSplitShell
      pdfState={reader.pdf}
      viewerStore={reader.viewerStore}
      header={header}
      subHeader={
        // Published/revision banner between header and panels (spec 2026-07-02 D4).
        <>
        <UnsavedConsensusAnswers drafts={consensus.drafts} placed={placed} />
        <HITLPublishedBanner
          kind={kind}
          finalized={reopen.published}
          canReopen={reopen.canReopen}
          parentRunId={lifecycle.parentRunId}
          onReopen={reopen.reopenRevision}
          reopening={reopen.reopening}
          lockedByConsensus={lifecycle.lockedByConsensus}
          removed={runDetail?.removed_duplicate}
          onGoToArticle={worklist.goToArticle}
        />
        </>
      }
      formPanel={formPanel}
      pdfPanel={
        <RunPdfContent
          articleId={props.articleId}
          projectId={props.projectId}
          store={reader.viewerStore}
          expanded={reader.pdf.isExpanded}
          onToggleExpand={reader.pdf.compact ? undefined : reader.pdf.toggleExpanded}
        />
      }
    />
    </PublishedBeforeProvider>
    </RunEditabilityProvider>
  );
}

/** Quiet, non-blocking note: the protocol moved since this run pinned its
 * review question. The run keeps its pin; new runs use the current one. */
function ReviewQuestionDriftChip({ pinned, current }: { pinned: number | null; current: number | null }) {
  const tooltip = t('runs', 'reviewQuestionChangedTooltip')
    .replace('{{pinned}}', String(pinned ?? ''))
    .replace('{{current}}', String(current ?? ''));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Folds to its glyph on a narrow header bar, like the save slot. */}
        <span
          tabIndex={0}
          data-testid="review-question-drift-chip"
          className="flex shrink-0 items-center gap-1 rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <History className="h-3 w-3" strokeWidth={1.5} aria-hidden="true" />
          <span className="whitespace-nowrap sr-only @[48rem]/headerbar:not-sr-only">
            {t('runs', 'reviewQuestionChanged')}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
