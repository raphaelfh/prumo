/**
 * What the list of a phase and To resolve share around their rows: the top line, what is worth saying under it, and
 * the heading, which takes the focus that would else fall to the body: when the list opens from something that is
 * gone, and when what had the focus leaves it. `RecordRows` takes it over for the row one comes back to.
 *
 * Lines come and go by themselves. While somebody is in the rows, with the pointer or the focus, the rows stay where they
 * are: a line that comes scrolls them by its height, and one that goes leaves its room until the person is out.
 */
import {useEffect, useRef, type ReactNode} from 'react';
import {useLocation} from 'react-router';

import type {ScreeningPhase} from '@/services/screeningService';

import {RecordGoneLine} from './RecordGone';
import {UnsavedLine} from './RecordRows';

interface ListFrameProps {
  projectId: string;
  title: string;
  /** On the line of the heading. */
  beside?: ReactNode;
  /** Quiet lines, each only while it is true. */
  lines?: ReactNode;
  /** The phase whose answers that are not saved are said here; left out, both. */
  unsavedOf?: ScreeningPhase;
  children: ReactNode;
}

export function ListFrame({projectId, title, beside, lines, unsavedOf, children}: ListFrameProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** What has the focus in here. One that leaves the page keeps its place: React tells no blur then. */
  const holder = useRef<Element | null>(null);

  useEffect(() => {
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, []);
  // After every render: any of them may take the holder away.
  useEffect(() => {
    if (!holder.current || holder.current.isConnected) return;
    holder.current = null;
    if (document.activeElement === document.body) headingRef.current?.focus();
  });

  // Something in Setup led here, and what was pressed is gone.
  const {state, key} = useLocation();
  const isLed = (state as {toHeading?: true} | null)?.toHeading === true;
  useEffect(() => {
    // After a covering panel has given the page back.
    if (isLed) headingRef.current?.focus();
  }, [isLed, key]);

  const roomRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const room = roomRef.current;
    const said = linesRef.current;
    const frame = room?.parentElement;
    return room && said && frame ? keepRowsStill(frame, room, said) : undefined;
  }, []);

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- it hears the focus move inside it, and is no control
    <div
      data-list-frame=""
      onFocus={(event) => {
        holder.current = event.target;
      }}
      onBlur={() => {
        holder.current = null;
      }}
      className="@container/frame flex h-full min-h-0 flex-col"
    >
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="mr-auto text-base font-semibold tabular-nums text-foreground outline-hidden @[30rem]/frame:mr-0"
        >
          {title}
        </h2>
        {beside}
      </div>
      <div ref={roomRef} className="shrink-0">
        <div
          ref={linesRef}
          className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 pb-2 text-[13px] text-muted-foreground empty:hidden [&>[data-news]~[data-news]]:hidden"
        >
          <RecordGoneLine className="text-foreground" />
          <UnsavedLine projectId={projectId} only={unsavedOf} />
          {lines}
        </div>
      </div>
      {children}
    </div>
  );
}

/** `room` holds the lines, `said`, over the rows of `frame`. Returns what ends it. */
function keepRowsStill(frame: HTMLElement, room: HTMLElement, said: HTMLElement): () => void {
  const rows = () => frame.querySelector<HTMLElement>('[data-record-scroller]');
  const isUsed = (list: HTMLElement) => list.matches(':hover') || list.contains(document.activeElement);
  /** The height the rows stand under. */
  let height = said.offsetHeight;
  const fit = () => {
    const now = said.offsetHeight;
    const list = rows();
    if (list && isUsed(list)) {
      if (now < height) {
        room.style.minHeight = `${height}px`;
        return;
      }
      if (now > height) list.scrollTop += now - height;
    }
    room.style.minHeight = '';
    height = now;
  };
  let frameId = 0;
  // The focus is between two elements while it moves.
  const later = () => {
    cancelAnimationFrame(frameId);
    frameId = requestAnimationFrame(fit);
  };
  const observer = new ResizeObserver(fit);
  observer.observe(said);
  frame.addEventListener('focusout', later);
  frame.addEventListener('pointerout', later);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frameId);
    frame.removeEventListener('focusout', later);
    frame.removeEventListener('pointerout', later);
  };
}
