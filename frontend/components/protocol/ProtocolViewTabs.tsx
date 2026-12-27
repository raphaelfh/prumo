import {useEffect, useRef} from 'react';
import {useLocation, useNavigate, useSearchParams} from 'react-router';

import {PILL} from '@/components/ui/pill';
import {t} from '@/lib/copy';
import {VIEW_PARAM, viewOf} from '@/lib/protocol/view';

/**
 * The two ways to work on the research question: its fields in the document, or the criteria by PICO
 * element on the board. Each view draws its own, so the one that opens takes the focus.
 */
export function ProtocolViewTabs() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const active = useRef<HTMLButtonElement>(null);
  const switched = (location.state as {switchedView?: unknown} | null)?.switchedView === true;
  const board = viewOf(params) === 'board';
  useEffect(() => {
    if (!switched) return;
    active.current?.focus({preventScroll: true});
    // Taken once: a reload or Back does not move the focus here again.
    navigate(location, {replace: true, state: null});
    // Only a new switch: the rest are new values every render.
  }, [switched]);

  const show = (toBoard: boolean) => {
    if (toBoard === board) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('section');
        if (toBoard) next.set(VIEW_PARAM, 'board');
        else next.delete(VIEW_PARAM);
        return next;
      },
      {replace: true, state: {switchedView: true}},
    );
  };

  return (
    <div role="tablist" aria-label={t('protocolBoard', 'viewsLabel')} className="flex items-center gap-1">
      {([false, true] as const).map((toBoard) => (
        <button
          key={String(toBoard)}
          ref={toBoard === board ? active : undefined}
          type="button"
          role="tab"
          aria-selected={toBoard === board}
          onClick={() => show(toBoard)}
          className={PILL}
        >
          {t('protocolBoard', toBoard ? 'viewBoard' : 'viewDocument')}
        </button>
      ))}
    </div>
  );
}
