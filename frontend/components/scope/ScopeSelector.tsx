import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';

interface ScopeSelectorProps {
  value: ListScope;
  onChange: (scope: ListScope) => void;
  /** Included needs screening to be set up; the reason is the note beside the control. */
  includedDisabled?: boolean;
  /** Externally selected is offered only when the project has at least one selection. */
  externalAvailable?: boolean;
  describedBy?: string;
}

/** Included reports · All articles · Externally selected (only when the project has a selection). */
export function ScopeSelector({value, onChange, includedDisabled = false, externalAvailable = false, describedBy}: ScopeSelectorProps) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      aria-label={t('scope', 'groupAria')}
      aria-describedby={describedBy}
      onValueChange={(next) => {
        if (next === 'included' || next === 'all' || next === 'external') onChange(next);
      }}
    >
      <ToggleGroupItem value="included" disabled={includedDisabled}>{t('scope', 'included')}</ToggleGroupItem>
      <ToggleGroupItem value="all">{t('scope', 'all')}</ToggleGroupItem>
      {externalAvailable && <ToggleGroupItem value="external">{t('scope', 'external')}</ToggleGroupItem>}
    </ToggleGroup>
  );
}
