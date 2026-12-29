/**
 * RunHeader.Worklist — the centered article pager.
 *
 * Two arrow buttons with the position between them. The position is a button:
 * the owner opens the ⌘K palette narrowed to the articles from it
 * (`onChoose`), so choosing an article does not take knowing ⌘K.
 *
 * The arrows are `aria-disabled` (not the native `disabled` attribute) at
 * the ends rather than hidden: hiding one changes the block's width and
 * would displace the header's centre by half an arrow; using `aria-disabled`
 * instead of `disabled` keeps the end arrow focusable — clicking the arrow
 * that lands on the first/last article no longer strands keyboard focus on
 * `<body>`. The click handlers are guarded to no-op in that state.
 */

import type { RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/patterns/IconButton';
import { t } from '@/lib/copy';
import { ARTICLE_NEXT_KEY, ARTICLE_PREV_KEY } from '@/lib/runs/shortcuts';

// =================== TYPES ===================

export interface WorklistProps {
  articles: { id: string; title: string }[];
  currentId: string;
  onNavigate: (id: string) => void;
  /** Open the list of articles. */
  onChoose: () => void;
  /** The position button, for whoever must give the focus back to it. */
  counterRef?: RefObject<HTMLButtonElement | null>;
}

// =================== COMPONENT ===================

export function Worklist({ articles, currentId, onNavigate, onChoose, counterRef }: WorklistProps) {
  const idx = articles.findIndex((a) => a.id === currentId);
  // Self-guarding: callers used to wrap this in `articles.length > 1 &&`, and
  // only one of the two run screens remembered to.
  if (articles.length < 2 || idx < 0) return null;

  const hasPrev = idx > 0;
  const hasNext = idx < articles.length - 1;

  const total = String(articles.length);
  // Pad with FIGURE SPACE (U+2007), which is exactly one digit wide. With
  // `tabular-nums` this keeps "9 of 12" and "10 of 12" the same width, so the
  // pager cannot shift the header's centre as you page through. Written as an
  // escape on purpose — a literal U+2007 in source is invisible to the next
  // reader.
  const current = String(idx + 1).padStart(total.length, '\u2007');

  const position = (copy: string, n: string) => copy.replace('{{n}}', n).replace('{{m}}', total);
  const positionLabel = position(t('runs', 'worklistPositionLabel'), String(idx + 1));

  return (
    // `relative` anchors the sr-only live region below to this nav (no
    // offsets, so it does not move or resize the nav itself): without a
    // positioned ancestor an absolutely-positioned sr-only node's static
    // position can resolve outside this bounded header bar and stretch the
    // page's scroll area (the documented phantom-scroll trap — see
    // TemplateGridFieldRow.tsx for the same fix on a checkbox input).
    <nav className="relative flex shrink-0 items-center gap-0.5" aria-label={positionLabel}>
      <IconButton
        label={t('runs', 'articlePrevious')}
        shortcut={[ARTICLE_PREV_KEY]}
        aria-disabled={!hasPrev || undefined}
        className={!hasPrev ? 'pointer-events-none opacity-50' : undefined}
        onClick={() => hasPrev && onNavigate(articles[idx - 1].id)}
        icon={<ChevronLeft strokeWidth={1.5} aria-hidden="true" />}
      />

      <Button
        ref={counterRef}
        type="button"
        variant="ghost"
        size="xs"
        aria-label={position(t('runs', 'worklistChoose'), String(idx + 1))}
        aria-haspopup="dialog"
        className="font-normal tabular-nums text-muted-foreground"
        onClick={onChoose}
      >
        {position(t('runs', 'worklistCounter'), current)}
      </Button>

      {/* Visually-hidden live region mirroring the counter: a route-param
          article change moves no focus, so without this a screen-reader
          user never hears that [ / ] (or the arrows) actually navigated. `role="status"` is
          implicitly `aria-live="polite"`; kept explicit to match the
          project's other live regions (e.g. TemplateConfigGridPanel's
          moveAnnouncement). Always mounted so the announcement fires on
          every position change, not just the first. */}
      <span role="status" aria-live="polite" className="sr-only">
        {positionLabel}
      </span>

      <IconButton
        label={t('runs', 'articleNext')}
        shortcut={[ARTICLE_NEXT_KEY]}
        aria-disabled={!hasNext || undefined}
        className={!hasNext ? 'pointer-events-none opacity-50' : undefined}
        onClick={() => hasNext && onNavigate(articles[idx + 1].id)}
        icon={<ChevronRight strokeWidth={1.5} aria-hidden="true" />}
      />
    </nav>
  );
}
