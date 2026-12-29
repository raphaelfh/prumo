import { Columns2 } from 'lucide-react';
import { IconButton } from '@/components/patterns/IconButton';
import { Button } from '@/components/ui/button';
import { useHeaderCompact } from './useHeaderCompact';

interface CompareToggleProps {
  /** True when the comparison view is currently active. */
  active: boolean;
  onToggle: () => void;
  label: string;
}

/**
 * Visible top-level toggle for the run's core review action — switching into the
 * side-by-side reviewer comparison. Promoted out of the kebab because, for a HITL
 * tool, reconciling reviewers is the reason the screen exists; it should never be
 * a hidden menu item. A labelled button that folds to an icon with a tooltip
 * below 64rem; the name and `aria-pressed` are the same in both. The fold is
 * measured, not a container query: the tooltip belongs to the icon only, and
 * its portaled content is out of the container's reach.
 */
export function CompareToggle({ active, onToggle, label }: CompareToggleProps) {
  const { ref, compact } = useHeaderCompact(1024);
  const variant = active ? 'secondary' : 'ghost';
  const icon = <Columns2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />;
  return (
    <>
      {/* Zero-footprint sentinel — anchors the width measurement to the header. */}
      <span ref={ref} aria-hidden="true" className="hidden" />
      {compact ? (
        <IconButton label={label} icon={icon} variant={variant} onClick={onToggle} aria-pressed={active} />
      ) : (
        <Button
          size="sm"
          variant={variant}
          onClick={onToggle}
          aria-pressed={active}
          className="shrink-0 gap-1.5 whitespace-nowrap"
        >
          {icon}
          {label}
        </Button>
      )}
    </>
  );
}
