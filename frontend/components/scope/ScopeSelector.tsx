import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';

interface ScopeSelectorProps {
  value: ListScope;
  onChange: (scope: ListScope) => void;
  /** Included needs screening to be set up; the reason is the note beside the control. */
  includedDisabled?: boolean;
  describedBy?: string;
}

/** Included reports · All articles. The third option, Externally selected, arrives with its own slice. */
export function ScopeSelector({value, onChange, includedDisabled = false, describedBy}: ScopeSelectorProps) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      aria-label={t('scope', 'groupAria')}
      aria-describedby={describedBy}
      onValueChange={(next) => {
        if (next === 'included' || next === 'all') onChange(next);
      }}
    >
      <ToggleGroupItem value="included" disabled={includedDisabled}>{t('scope', 'included')}</ToggleGroupItem>
      <ToggleGroupItem value="all">{t('scope', 'all')}</ToggleGroupItem>
    </ToggleGroup>
  );
}
