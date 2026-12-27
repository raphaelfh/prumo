/**
 * Resizable side panel with drag handle, click-to-collapse, snap-collapse, and persistence.
 * UX:
 * - During drag the visible width clamps to [minWidth, maxWidth] — past minWidth the
 *   panel "sticks" while the cursor keeps moving. If the cursor travels far enough
 *   past the minimum (raw position below snapCollapseAt) the panel closes on release.
 * - 8px transparent hit area; a 1px neutral bar fades in on hover and stays visible
 *   while dragging.
 * - Symmetric width-led slide + coordinated content fade on BOTH expand and
 *   collapse (the same motion in reverse); content keeps a fixed width and is
 *   clipped so rows never squish during the slide.
 * - Drag handle exposes a shared Radix tooltip (hover + focus) instead of a
 *   native title; the caller supplies the (i18n) label and optional shortcut.
 * The options that default to off belong to the page's right panel
 * (`components/layout/SidePanel`); the sidebar uses none of them.
 * See docs/superpowers/design-system/sidebar-and-panels.md §1, §3.
 */
import React, {useEffect, useRef, useState} from 'react';
import {cn} from '@/lib/utils';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {KbdBadge, type KbdKey} from '@/components/ui/kbd-badge';
import {usePrefersReducedMotion} from '@/hooks/use-mobile';

export interface ResizablePanelProps {
  id: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  snapCollapseAt: number;
  side: 'left' | 'right';
  collapsed?: boolean;
  onCollapse?: () => void;
  className?: string;
  /** Tooltip shown on the drag handle (hover + focus). Caller routes it through copy. */
  tooltipLabel?: React.ReactNode;
  /** Optional shortcut chip rendered in the handle tooltip, e.g. ['mod', 'B']. */
  shortcut?: KbdKey[];
  /** Stay in the tree while collapsed (hidden), so content keeps its state. */
  keepMounted?: boolean;
  /** False: click, Enter, Space and a drag past the minimum never collapse. */
  collapsible?: boolean;
  /** On `side="left"`, ArrowLeft moves the handle left, so it grows the panel. */
  arrowsFollowSide?: boolean;
  /** Home and End jump to the minimum and the maximum. */
  homeEndKeys?: boolean;
  resetOnDoubleClick?: boolean;
  /** A 44px grip half way down the edge on a coarse pointer. */
  coarseTarget?: boolean;
  /** Fill what `className` places it over: no width of its own, no handle. */
  cover?: boolean;
  /** Accessible name of the handle. */
  handleLabel?: string;
  /** Accessible name of the panel. */
  ariaLabel?: string;
  children: React.ReactNode;
}

const DRAG_THRESHOLD_PX = 4;
const CLOSE_ANIMATION_MS = 200;

function storageKey(id: string): string {
  return `prumo:${id}:width`;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function readStoredWidth(id: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(storageKey(id));
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredWidth(id: string, w: number): void {
  try {
    localStorage.setItem(storageKey(id), String(w));
  } catch {
    /* ignore */
  }
}


export const ResizablePanel: React.FC<ResizablePanelProps> = ({
  id,
  defaultWidth,
  minWidth,
  maxWidth,
  snapCollapseAt,
  side,
  collapsed,
  onCollapse,
  className,
  tooltipLabel,
  shortcut,
  keepMounted = false,
  collapsible = true,
  arrowsFollowSide = false,
  homeEndKeys = false,
  resetOnDoubleClick = false,
  coarseTarget = false,
  cover = false,
  handleLabel,
  ariaLabel,
  children,
}) => {
  // The maximum is applied where the width shows.
  const initialWidth = Math.max(minWidth, readStoredWidth(id, defaultWidth));
  const [width, setWidth] = useState<number>(initialWidth);
  /** Visual width including rubber-band overshoot; only differs from `width` while dragging. */
  const [visualWidth, setVisualWidth] = useState<number>(initialWidth);
  const [isDragging, setIsDragging] = useState(false);
  /** True while the close animation is playing; aside stays mounted but transitions to 0. */
  const [isClosing, setIsClosing] = useState(false);
  /** True for the first frame after expand so the width transition has a 0 "from". */
  const [isOpening, setIsOpening] = useState(false);
  const dragStartRef = useRef<{startX: number; startWidth: number; moved: boolean; rawFinal: number} | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<{visual: number; raw: number} | null>(null);
  // Holds the exact listener identities currently registered on `document`, so
  // pointer-up can detach both move and up handlers without the up handler
  // having to reference its own binding inside its initializer (which the React
  // Compiler's mutation-aliasing inference cannot model).
  const listenersRef = useRef<{move: EventListener; up: EventListener} | null>(null);

  const persist = (w: number) => {
    writeStoredWidth(id, w);
  };

  // `maxWidth` may follow the window: what shows stays within it, the chosen width is kept.
  const shownWidth = Math.min(width, maxWidth);

  const resizeTo = (next: number) => {
    const bounded = clamp(next, minWidth, maxWidth);
    setWidth(bounded);
    setVisualWidth(bounded);
    persist(bounded);
  };

  // The default is what is saved, also when `maxWidth` shows less of it now.
  const resetWidth = () => {
    setWidth(defaultWidth);
    setVisualWidth(defaultWidth);
    persist(defaultWidth);
  };

  const flushPending = () => {
    rafRef.current = null;
    if (pendingRef.current != null) {
      setVisualWidth(pendingRef.current.visual);
      pendingRef.current = null;
    }
  };

  const onPointerMove = (e: PointerEvent | MouseEvent | TouchEvent) => {
    const start = dragStartRef.current;
    if (!start) return;
    if ('preventDefault' in e) e.preventDefault();
    const clientX = 'touches' in e ? e.touches[0].clientX : (e as MouseEvent).clientX;
    const delta = clientX - start.startX;
    const dx = side === 'right' ? delta : -delta;
    if (Math.abs(dx) >= DRAG_THRESHOLD_PX) start.moved = true;
    const raw = start.startWidth + dx;
    start.rawFinal = raw;
    // Visible width sticks within [min, max]; raw is what we use to detect snap-close.
    const visual = clamp(raw, minWidth, maxWidth);
    pendingRef.current = {visual, raw};
    if (rafRef.current == null) {
      rafRef.current = requestAnimationFrame(flushPending);
    }
  };

  // Detaches whatever move/up listeners are currently registered. Reading the
  // identities back from a ref means the up handler never has to reference its
  // own binding (which the compiler cannot reason about). Both event-name pairs
  // are removed regardless of which input started the drag — matching the
  // original handler, which always cleaned up all four.
  const detachListeners = () => {
    const listeners = listenersRef.current;
    if (!listeners) return;
    document.removeEventListener('mousemove', listeners.move);
    document.removeEventListener('mouseup', listeners.up);
    document.removeEventListener('touchmove', listeners.move);
    document.removeEventListener('touchend', listeners.up);
    listenersRef.current = null;
  };

  const onPointerUp = () => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    detachListeners();
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingRef.current = null;
    setIsDragging(false);
    if (!start) return;

    if (!start.moved) {
      // Pure click → toggle collapse via parent (animated by the collapsed-prop effect below).
      if (collapsible) onCollapse?.();
      return;
    }

    const rawFinal = start.rawFinal;
    if (collapsible && rawFinal < snapCollapseAt) {
      // Snap-close: parent will set collapsed=true; the close animation plays via the prop effect.
      // Reset stored width so next expand starts at default.
      setWidth(defaultWidth);
      persist(defaultWidth);
      onCollapse?.();
      return;
    }
    resizeTo(rawFinal);
  };

  const attachListeners = (kind: 'mouse' | 'touch') => {
    const move = onPointerMove as EventListener;
    const up = onPointerUp as EventListener;
    listenersRef.current = {move, up};
    if (kind === 'mouse') {
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    } else {
      document.addEventListener('touchmove', move);
      document.addEventListener('touchend', up);
    }
  };

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragStartRef.current = {startX: e.clientX, startWidth: shownWidth, moved: false, rawFinal: shownWidth};
    setIsDragging(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    attachListeners('mouse');
  };

  const onTouchStart = (e: React.TouchEvent) => {
    dragStartRef.current = {startX: e.touches[0].clientX, startWidth: shownWidth, moved: false, rawFinal: shownWidth};
    setIsDragging(true);
    attachListeners('touch');
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (collapsible) onCollapse?.();
      return;
    }
    const step = arrowsFollowSide && side === 'left' ? -16 : 16;
    const targets: Record<string, number> = {
      ArrowLeft: shownWidth - step,
      ArrowRight: shownWidth + step,
      ...(homeEndKeys ? {Home: minWidth, End: maxWidth} : {}),
    };
    const next = targets[e.key];
    if (next === undefined) return;
    e.preventDefault();
    resizeTo(next);
  };

  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key !== storageKey(id) || e.newValue == null) return;
      const n = Number(e.newValue);
      if (Number.isFinite(n)) {
        setWidth(Math.max(minWidth, n));
        setVisualWidth(Math.max(minWidth, n));
      }
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [id, minWidth]);

  // Animate BOTH directions, driven by the external `collapsed` prop. State is
  // adjusted during render (not in an effect) so the same <aside> node stays
  // mounted across the flip and the width transition can actually play.
  // - collapse: keep the node mounted (isClosing) and transition width → 0.
  // - expand: render one frame at width 0 (isOpening) then widen on the next
  //   animation frame, so the transition has a "from" value instead of popping
  //   in. Reduced motion has no transition, so it skips that frame. An initial `collapsed=true` render stays unmounted (no entry
  //   animation); an initial `collapsed=false` mount renders full width at once.
  const reducedMotion = usePrefersReducedMotion();
  const [prevCollapsed, setPrevCollapsed] = useState(collapsed);
  if (collapsed !== prevCollapsed) {
    setPrevCollapsed(collapsed);
    setIsClosing(!!collapsed);
    setIsOpening(!collapsed && !reducedMotion);
  }
  useEffect(() => {
    if (!isClosing) return undefined;
    const t = setTimeout(() => setIsClosing(false), CLOSE_ANIMATION_MS);
    return () => clearTimeout(t);
  }, [isClosing]);
  useEffect(() => {
    if (!isOpening) return undefined;
    // rAF lets the width-0 "from" frame paint so the transition plays. The
    // timeout is a fallback: if rAF is starved (e.g. a background tab), the panel
    // still settles to the open width instead of sticking at 0.
    const raf = requestAnimationFrame(() => setIsOpening(false));
    const fallback = setTimeout(() => setIsOpening(false), 120);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(fallback);
    };
  }, [isOpening]);

  // Covering, nothing slides: it goes at once instead of blocking the page for the animation's time.
  const closed = !!collapsed && (cover || !isClosing);
  if (closed && !keepMounted) return null;

  // Width is the primary motion; the content fades on a slightly different curve
  // (trails the width on expand via a small delay, leads on collapse) so the
  // slide reads as a coordinated Linear/Arc-style motion rather than a flat snap.
  // The content keeps a fixed width (= the open width) and is clipped by the
  // aside's overflow-hidden, so rows slide/clip cleanly instead of squishing as
  // the panel narrows. See docs/superpowers/design-system/sidebar-and-panels.md §3.
  const showCollapsedDims = collapsed || isOpening;
  const contentWidth = Math.min(visualWidth, maxWidth);
  const renderedWidth = showCollapsedDims ? 0 : contentWidth;
  const contentOpacity = showCollapsedDims ? 0 : 1;

  const handle = (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a focusable separator with a value is an ARIA widget (keyboard-operable via onKeyDown); jsx-a11y models every separator as static
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={shownWidth}
      aria-label={handleLabel}
      aria-controls={id}
      tabIndex={0}
      onMouseDown={onMouseDown}
      onTouchStart={onTouchStart}
      onKeyDown={onKeyDown}
      onDoubleClick={resetOnDoubleClick ? resetWidth : undefined}
      className={cn(
        // Wider hit area (8px) for easier grabbing; visual bar centered inside.
        'absolute top-0 bottom-0 w-2 cursor-col-resize z-10 group/handle',
        side === 'right' ? '-right-1' : '-left-1',
        'focus-visible:outline-hidden',
        // Inside the panel's edge (it clips), and short, so it does not take the content's touches.
        coarseTarget && '[@media(pointer:coarse)]:left-0 [@media(pointer:coarse)]:top-1/2 [@media(pointer:coarse)]:bottom-auto [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:-translate-y-1/2 [@media(pointer:coarse)]:touch-none',
      )}
    >
      <div
        className={cn(
          // Single neutral 1px bar; opacity is the only thing that changes.
          // Linear/Notion-style: invisible at rest, subtle on hover, slightly stronger while dragging.
          'pointer-events-none absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-px bg-foreground/30 transition-opacity duration-150',
          isDragging ? 'opacity-100' : 'opacity-0 group-hover/handle:opacity-60 group-focus-visible/handle:opacity-100',
        )}
      />
    </div>
  );

  return (
    <aside
      id={id}
      hidden={closed || undefined}
      aria-label={ariaLabel}
      className={cn(
        'relative shrink-0 overflow-hidden',
        // Disable the smooth transition during active drag — the cursor drives width directly.
        isDragging ? '' : 'transition-[width] duration-200 ease-out motion-reduce:duration-0',
        className,
      )}
      style={cover ? undefined : {width: `${renderedWidth}px`}}
    >
      <div
        data-resizable-content
        className={cn(
          'h-full transition-opacity ease-out motion-reduce:duration-0',
          isClosing ? 'duration-100' : 'duration-150 delay-75',
        )}
        style={cover ? undefined : {width: `${contentWidth}px`, opacity: contentOpacity}}
      >
        {children}
      </div>
      {cover ? null : tooltipLabel ? (
        <Tooltip delayDuration={400}>
          <TooltipTrigger asChild>{handle}</TooltipTrigger>
          <TooltipContent side={side === 'right' ? 'right' : 'left'} className="flex items-center gap-2">
            <span>{tooltipLabel}</span>
            {shortcut ? <KbdBadge keys={shortcut} /> : null}
          </TooltipContent>
        </Tooltip>
      ) : (
        handle
      )}
    </aside>
  );
};

