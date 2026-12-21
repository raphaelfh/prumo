import {PILL} from '@/components/ui/pill';
import {cn} from '@/lib/utils';

export function ArticleViewButton({
  active,
  onClick,
  label,
  disabled,
  title,
  describedById,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  disabled?: boolean;
  title?: string;
  describedById?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      aria-disabled={disabled}
      aria-describedby={describedById}
      className={cn(PILL, disabled && 'opacity-50')}
    >
      {label}
    </button>
  );
}
