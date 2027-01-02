import { Children, useState, type ReactNode, type RefObject } from 'react';
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { NotificationCenter } from '@/components/navigation/NotificationCenter';
import { useIsCoarsePointer } from '@/hooks/use-mobile';
import { countUnreadJobs, useBackgroundJobs } from '@/stores/useBackgroundJobs';
import { t } from '@/lib/copy';
import { Menu, MenuItem } from './Menu';
import { HelpDialog } from './Help';
import { useHeaderCompact } from './useHeaderCompact';

interface UtilityProps {
  /** Business-gated overflow items (reopen, …), at the TOP of the kebab. */
  children?: ReactNode;
  /** Set when the bar has no pager to choose an article from. */
  onGoToArticle?: () => void;
  /** Narrow-bar fold of the source-panel toggle (the bar hides its own button there). */
  onTogglePanel?: () => void;
  /** The kebab: a dialog opened from one of its items gives the focus back here. */
  moreRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Shared right-side utility cluster for the run header.
 *
 * The full-screen run pages have no global Topbar, so notifications + help must
 * live here:
 *
 * - **Bell** is inline when wide and folds into the kebab when narrow, where a
 *   dot on the kebab keeps unread jobs glanceable. The fold is driven by a
 *   measured header width (`useHeaderCompact`) rather than a container query,
 *   because the kebab content is portaled out of the `@container/headerbar`.
 * - **Help** is a kebab item at every width, so the kebab is never empty.
 * - **Business items** (passed as children) always live in the kebab, a
 *   separator between them and the rest.
 *
 * Feedback is deliberately NOT here: the bug report has one home, the sidebar
 * footer next to the user name (`FeedbackButton`). On this screen that footer
 * starts unmounted — `RunWorkspaceShell` opens the shell `defaultCollapsed` —
 * so reaching it costs one ⌘B (or the header's own sidebar toggle) first. That
 * is the accepted price of a single entry point.
 */
export function Utility({ children, onGoToArticle, onTogglePanel, moreRef }: UtilityProps) {
  const { ref, compact } = useHeaderCompact();
  const touch = useIsCoarsePointer();
  const [helpOpen, setHelpOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const unread = useBackgroundJobs((s) => countUnreadJobs(s.jobs, s.lastReadAt));
  // Drops the `false` a closed gate leaves behind.
  const hasBusinessItems = Children.toArray(children).length > 0;

  return (
    <>
      {/* Zero-footprint sentinel — anchors the width measurement to the header. */}
      <span ref={ref} aria-hidden="true" className="hidden" />
      {/* Separator before the cluster — only when items sit inline. */}
      {!compact && <span className="mx-1 h-5 w-px bg-border/60" aria-hidden="true" />}
      {/* Wide: the bell is inline. Narrow: it folds into the kebab (a "Notifications" item with
          the unread count, a dot on the kebab) which frees the second row for the status label. */}
      <NotificationCenter folded={compact ? { open: bellOpen, onOpenChange: setBellOpen } : undefined} />
      <Menu attention={compact && unread > 0} triggerRef={moreRef}>
        {children}
        {hasBusinessItems && <DropdownMenuSeparator />}
        {onGoToArticle && <MenuItem onSelect={onGoToArticle}>{t('runs', 'commandGoToArticle')}</MenuItem>}
        {compact && (
          <MenuItem onSelect={() => setBellOpen(true)}>
            {t('navigation', 'notifications')}{unread > 0 ? ` (${unread})` : ''}
          </MenuItem>
        )}
        {compact && onTogglePanel && (
          <MenuItem onSelect={onTogglePanel}>{t('runs', 'togglePanel')}</MenuItem>
        )}
        <MenuItem onSelect={() => setHelpOpen(true)}>{t('runs', touch ? 'helpTitle' : 'helpButton')}</MenuItem>
      </Menu>
      <HelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          moreRef.current?.focus();
        }}
      />
    </>
  );
}
