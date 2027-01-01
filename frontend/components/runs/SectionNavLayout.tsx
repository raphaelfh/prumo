/**
 * The run form's section navigation, shared by extraction and QA.
 *
 * Owns what the two screens must not re-implement:
 * - the rail's width — labels + counts, or a left-aligned strip of status
 *   dots — remembered in this browser, toggled by its button or ⌘\;
 *   Where the form is narrow (a phone, a split screen) the strip is the default
 *   and the open list lies over the form, so the questions keep their width;
 * - which sections are open (`SectionOpenContext`), so picking a section in the
 *   rail, going to a question inside a closed one, or revealing one from
 *   outside through `SectionNavHandle`, opens it;
 * - going to the next gap (`nextGap`, over every question of the form), bound to
 *   ⌘↵ from anywhere, including inside a field (a chord types nothing).
 *
 * Bindings go through `useKeyboardShortcuts`, so an open dialog or popover — the
 * review popover included — swallows them. `RUN_SHORTCUTS` documents them beside
 * the header's own.
 */
import { type ReactNode, type Ref, useImperativeHandle, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ListTree } from 'lucide-react';
import SectionNavRail from '@/components/extraction/SectionNavRail';
import { IconButton } from '@/components/patterns/IconButton';
import { useRunEditability } from '@/components/runs/RunEditabilityContext';
import { SectionOpenContext, type SectionOpenState } from '@/components/runs/SectionOpenContext';
import { useContainerNarrow } from '@/hooks/shared/useContainerNarrow';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { t } from '@/lib/copy';
import type { SectionNavItem } from '@/lib/extraction/sectionRegistry';
import type { Coord } from '@/lib/runs/coord';
import { nextGap, type FormQuestion } from '@/lib/runs/nextGap';
import { landOnQuestion, questionRowId } from '@/lib/runs/questionRow';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'prumo:run:section-nav:open';
const TOGGLE_KEYS = ['mod', '\\'];
/** Below this width the open list would squeeze the questions. */
const NARROW_PX = 600;

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeStoredOpen(open: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(open));
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

/** For a caller outside the layout: the header's Finish and "Review N pending suggestions". */
export interface SectionNavHandle {
  /** Opens a section and scrolls to it, exactly as picking it in the rail does. */
  revealSection: (id: string, focusQuestion?: boolean) => void;
  /** Brings one question on screen and focuses its row, or the control to type into. */
  revealQuestion: (question: FormQuestion, focus: 'row' | 'control') => void;
  /**
   * Goes to the next gap after the question last worked on and returns it, or
   * null when there is none. `isGap` looks for something other than a question
   * with no answer, e.g. what the AI did not find.
   */
  goToNextGap: (isGap?: (question: FormQuestion) => boolean) => FormQuestion | null;
  /** Goes to the first of these questions, in the order of the form. */
  goToFirst: (among: readonly Coord[]) => void;
}

export interface SectionNavLayoutProps {
  items: SectionNavItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  /** Shade a section now — used when a question is scrolled to, not the heading. */
  onActivate?: (id: string) => void;
  /** Every question of the form in its order, those of entries not on screen included. */
  questions: FormQuestion[];
  /** Before a question is scrolled to: put its entry on screen. */
  onShowQuestion?: (question: FormQuestion) => void;
  /** The form. */
  children: ReactNode;
  ref?: Ref<SectionNavHandle>;
  reviewRef?: Ref<SectionNavHandle>;
  guideOpen?: boolean;
  guideOverlay?: boolean;
  onGuideOpenChange?: (open: boolean) => void;
  toolbar?: ReactNode;
  onReviewSectionSelect?: (id: string) => void;
}

export function SectionNavLayout({ items, activeId, onSelect, onActivate, questions, onShowQuestion, children, ref, reviewRef, guideOpen, guideOverlay, onGuideOpenChange, toolbar, onReviewSectionSelect }: SectionNavLayoutProps) {
  const [storedRailOpen, setRailOpen] = useState(readStoredOpen);
  const review = guideOpen !== undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = useContainerNarrow(rootRef, NARROW_PX) && !review;
  // Apart from the remembered choice: opening the list on a phone is for one pick.
  const [narrowRailOpen, setNarrowRailOpen] = useState(false);
  const railOpen = guideOpen ?? (narrow ? narrowRailOpen : storedRailOpen);
  const toggleRail = () => {
    if (review) {onGuideOpenChange?.(!railOpen); return;}
    if (narrow) {setNarrowRailOpen(!railOpen); return;}
    writeStoredOpen(!railOpen);
    setRailOpen(!railOpen);
  };

  const [openById, setOpenById] = useState<Record<string, boolean>>({});
  const sectionOpen: SectionOpenState = {
    isOpen: (id, byDefault) => openById[id] ?? byDefault,
    setOpen: (id, open) => setOpenById((prev) => ({ ...prev, [id]: open })),
  };
  const revealSection = (id: string, focusQuestion = true) => {
    setNarrowRailOpen(false);
    onActivate?.(id);
    sectionOpen.setOpen(id, true);
    onSelect(id);
    if (focusQuestion) onReviewSectionSelect?.(id);
  };

  const { readOnly } = useRunEditability();
  // The question last worked on. Kept, not read from the focus: by the time
  // Finish is clicked the button has it.
  const lastRowId = useRef<string | null>(null);
  const revealQuestion = (question: FormQuestion, focus: 'row' | 'control') => {
    // Commit its entry and its section now, so the row to land on exists.
    flushSync(() => {
      onShowQuestion?.(question);
      onActivate?.(question.sectionId);
      sectionOpen.setOpen(question.sectionId, true);
      setNarrowRailOpen(false);
    });
    lastRowId.current = questionRowId(question);
    // The rail stays on this section through the second scroll too.
    landOnQuestion(question, focus, () => onActivate?.(question.sectionId));
  };
  const goToNextGap = (isGap?: (question: FormQuestion) => boolean) => {
    const last = questions.find((question) => questionRowId(question) === lastRowId.current) ?? null;
    const gap = nextGap(questions, last, isGap);
    if (gap) revealQuestion(gap, 'control');
    return gap;
  };
  const goToFirst = (among: readonly Coord[]) => {
    const wanted = new Set(among.map(questionRowId));
    const first = questions.find((question) => wanted.has(questionRowId(question)));
    if (first) revealQuestion(first, 'control');
  };
  const canJump = !readOnly && nextGap(questions, null) !== null;
  const handle: SectionNavHandle = { revealSection, revealQuestion, goToNextGap, goToFirst };
  useImperativeHandle(ref, () => handle);
  useImperativeHandle(reviewRef, () => handle);

  useKeyboardShortcuts({
    bindings: [
      { type: 'chord', key: '\\', mod: true, handler: toggleRail },
      {
        type: 'chord',
        key: 'Enter',
        mod: true,
        handler: () => {
          if (canJump) goToNextGap();
        },
      },
    ],
    enabled: true,
  });

  const toggleLabel = t('runs', railOpen ? 'sectionNavHide' : 'sectionNavShow');

  // The list lies over the form; narrow, its closed strip keeps 32px beside it.
  const overlay = guideOverlay || narrow;

  const rail = (!review || railOpen) && (
    <div
      className={cn(
        'flex flex-col self-start border-r border-border/40',
        review && 'shrink-0',
        overlay
          ? cn('absolute left-0 top-0 max-h-[70vh] overflow-y-auto bg-background', railOpen && 'shadow-elev-header')
          // The toolbar, when there is one, owns the first 40px of the scrollport.
          : review ? 'sticky top-10' : 'sticky top-0',
        railOpen ? (review ? 'w-[160px] py-2' : cn('w-[184px] py-2', !narrow && 'bg-muted/30')) : 'w-8 items-center py-1',
      )}
    >
      {!review && <div className={cn(railOpen ? 'px-1.5 pb-1' : 'pb-0.5')}>
        <IconButton
          label={toggleLabel}
          shortcut={TOGGLE_KEYS}
          side="right"
          onClick={toggleRail}
          aria-expanded={railOpen}
          className={cn(railOpen && 'text-foreground')}
          icon={<ListTree strokeWidth={1.5} />}
        />
      </div>}
      <SectionNavRail
        presentation={review ? 'review-table' : 'default'}
        compact={!railOpen}
        items={items}
        activeId={activeId}
        onSelect={id => revealSection(id)}
        onJumpToNextPending={canJump ? () => goToNextGap() : undefined}
      />
    </div>
  );

  return (
    <SectionOpenContext.Provider value={sectionOpen}>
      {/* The toolbar spans the full width above the rail, so its first control —
          the rail toggle — keeps the same left edge whether the rail is open or
          shut. It is sticky, so the overlay rail below hangs off a sticky
          zero-size anchor rather than the top of the (very tall) form. */}
      <div ref={rootRef} className="relative min-w-0">
        {toolbar}
        <div className={cn('flex min-w-0', railOpen && !overlay ? (review ? 'gap-2' : 'gap-4') : review ? 'gap-0' : 'gap-1.5')}>
          {/* One toggle element in both states, so keyboard focus survives the switch. */}
          {overlay && rail
            ? <div className={cn('sticky z-30 h-0', narrow ? 'top-0 w-8 shrink-0' : 'top-10 w-0')}>{rail}</div>
            : rail}
          <div
            className="min-w-0 flex-1"
            onPointerDownCapture={narrowRailOpen ? () => setNarrowRailOpen(false) : undefined}
            onFocusCapture={(event) => {
              const row = event.target.closest('[data-field-row]');
              if (row?.id) lastRowId.current = row.id;
            }}
          >
            {children}
          </div>
        </div>
      </div>
    </SectionOpenContext.Provider>
  );
}
