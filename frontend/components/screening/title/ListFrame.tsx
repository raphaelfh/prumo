/**
 * What All records and Second look share around their rows: what is worth saying, and the heading,
 * which takes the focus that would else fall to the body: when the list opens from something that is
 * gone, and when what had the focus leaves it. `RecordRows` takes it over for the row one comes back to.
 */
import {useEffect, useRef, type ReactNode} from 'react';

import {RecordGoneLine} from './RecordGone';
import {UnsavedLine} from './RecordRows';

interface ListFrameProps {
  projectId: string;
  title: string;
  /** At the right of the heading. */
  beside?: ReactNode;
  children: ReactNode;
}

export function ListFrame({projectId, title, beside, children}: ListFrameProps) {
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

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- it hears the focus move inside it, and is no control
    <div
      onFocus={(event) => {
        holder.current = event.target;
      }}
      onBlur={() => {
        holder.current = null;
      }}
      className="flex h-full min-h-0 flex-col gap-2 p-2"
    >
      <RecordGoneLine className="shrink-0 text-[13px]" />
      <UnsavedLine projectId={projectId} />
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="rounded-md text-base font-semibold text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
        </h2>
        {beside}
      </div>
      {children}
    </div>
  );
}
