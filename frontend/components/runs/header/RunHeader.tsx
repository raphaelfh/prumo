import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { HeaderShell } from '@/components/layout/HeaderShell';
import { RunHeaderProvider, type RunHeaderValue } from './RunHeaderContext';
import { RunStatus } from './RunStatus';
import { PrimaryAction } from './PrimaryAction';
import { PanelToggle } from './PanelToggle';
import { SidebarToggle } from './SidebarToggle';
import { MobileNav } from './MobileNav';
import { SaveSlot } from './SaveSlot';
import { AIActions } from './AIActions';
import { Breadcrumb } from './Breadcrumb';
import { CompareToggle } from './CompareToggle';
import { Menu, MenuItem } from './Menu';
import { Worklist } from './Worklist';
import { CommandPalette } from './CommandPalette';

/**
 * LAYOUT — Identity | Navigation | Controls & Status.
 *
 * Centring is a free-space split: `Left` and `Right` are both
 * `flex: 1 1 0%`, so the space either side of the `shrink-0` `Center` track is
 * even and the article pager lands on the geometric centre. `Right` has no
 * `min-w-0`, so it floors at min-content: when the control cluster genuinely
 * outgrows its half it pushes, and the pager slides left. Nothing here is
 * absolutely positioned, so overlap is impossible by construction.
 *
 * RESPONSIVE CASCADE, by header container width:
 *
 *   >= 80rem  everything visible; pager on the exact centre.
 *   64-80rem  The reviewer dots inside the stage chip drop (RunStatus.tsx).
 *   48-64rem  The stage chip folds to its dot, stage word and figure with it.
 *             It NEVER drops — it is the status anchor. Compare folds to its
 *             icon (CompareToggle.tsx). A failed save stands among the controls,
 *             whole beside its button (RunScreenShell.tsx, SaveSlot.tsx).
 *   40-42rem  Breadcrumb back arrow drops (Breadcrumb.tsx).
 *   < 42rem   The pager stays INTACT — it is the highest-priority navigation.
 *             The article title truncates; it is the designated flex cushion.
 *   < 40rem   The controls take a second row, where the chip has room for the
 *             stage word and a reviewer's own figure again, and the back arrow
 *             returns. The name of the tool is only read out. Finish says only
 *             that (PrimaryAction.tsx). The bell and the source-panel toggle move into "More
 *             options" (Utility.tsx); on a phone the Form / Article switch at the
 *             bottom (RunSplitShell) replaces the toggle.
 *
 *   Single-article worklist: Worklist renders null and the centre is empty.
 */
function Left({ children }: { children: ReactNode }) {
  // Identity track. Grows from a 0 basis with weight 1 (see Center), and keeps
  // `overflow-hidden` ONLY as an anti-overlap backstop: its leaves are
  // `whitespace-nowrap`, so without it a shrunk track would paint its text on
  // top of the next slot. The article title is the flex cushion — it truncates
  // and never drops.
  return <div className={cn('flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden @[48rem]/headerbar:gap-3')}>{children}</div>;
}
function Center({ children }: { children: ReactNode }) {
  // Navigation track (the article pager). `shrink-0` so it is never clipped.
  // Left and Right both have `flex-basis: 0` and `flex-grow: 1`, so the free
  // space either side of this track is split evenly — that is what centres it.
  return <div data-testid="run-header-center" className={cn('flex shrink-0 items-center gap-2')}>{children}</div>;
}
function Right({ children }: { children: ReactNode }) {
  // Controls + status track. Grows symmetrically with Left, `justify-end` to
  // pin its content right. Deliberately WITHOUT `min-w-0`: the automatic
  // `min-width: auto` floors it at min-content, which is what guarantees
  // PrimaryAction is never clipped. When the cluster genuinely outgrows its
  // half, it pushes and the pager slides left rather than overlapping.
  // Below 40rem the header stacks (HeaderShell `stack`): this track takes the
  // whole second row, right-aligned. What does not fit there wraps, so neither
  // the status nor a control is ever cut.
  return <div className={cn('flex w-full basis-full flex-wrap items-center justify-end gap-x-1 @[40rem]/headerbar:w-auto @[40rem]/headerbar:flex-nowrap @[40rem]/headerbar:flex-1 @[40rem]/headerbar:basis-0 @[48rem]/headerbar:gap-2')}>{children}</div>;
}

function RunHeaderRoot({
  value,
  children,
}: {
  value: RunHeaderValue;
  children: ReactNode;
}) {
  return (
    <RunHeaderProvider value={value}>
        {/* relative (not sticky): run pages don't scroll the header out — the
            body is a fixed-height panel split. Shadow stays off (border-only).
            HeaderShell owns the `@container/headerbar` + frosted chrome, so the
            consumer no longer wraps RunHeader in its own container div. */}
        <HeaderShell position="relative" stack>
          {children}
        </HeaderShell>
    </RunHeaderProvider>
  );
}

export const RunHeader = Object.assign(RunHeaderRoot, { Left, Center, Right, RunStatus, PrimaryAction, PanelToggle, SidebarToggle, MobileNav, Save: SaveSlot, AIActions, Breadcrumb, CompareToggle, Menu, MenuItem, Worklist, CommandPalette });
