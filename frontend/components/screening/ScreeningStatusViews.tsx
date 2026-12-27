/**
 * The status views as a segmented tablist (`SectionViewSwitcher`'s classes):
 * each tab reads "Label N"; a view at 0 stays, muted, except Second look,
 * which only stays at 0 while it is the active view.
 */
import {t} from '@/lib/copy';
import {visibleStatusViews, type StatusView} from '@/lib/screening/records';
import {cn} from '@/lib/utils';

import {RECORD_STATUS_LABEL} from './RecordStatusChip';
import {PILL} from '@/components/ui/pill';

interface ScreeningStatusViewsProps {
  counts: Record<StatusView, number>;
  status: StatusView;
  onStatusChange: (status: StatusView) => void;
}

function viewLabel(view: StatusView): string {
  return view === 'all' ? t('screening', 'statusAll') : t('screening', RECORD_STATUS_LABEL[view]);
}

export function ScreeningStatusViews({counts, status, onStatusChange}: ScreeningStatusViewsProps) {
  return (
    <div
      role="tablist"
      aria-label={t('screening', 'statusViewsLabel')}
      className="flex max-w-full items-center gap-1 overflow-x-auto py-1"
    >
      {visibleStatusViews(counts, status).map((view) => {
        const active = view === status;
        const empty = counts[view] === 0;
        return (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onStatusChange(view)}
            className={cn(PILL, !active && empty && 'text-muted-foreground/60')}
          >
            <span>{viewLabel(view)}</span> <span className="tabular-nums opacity-70">{counts[view]}</span>
          </button>
        );
      })}
    </div>
  );
}
