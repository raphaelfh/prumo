import type {Ref} from 'react';

import {PILL} from '@/components/ui/pill';
import {cn} from '@/lib/utils';

export function ArticleViewButton({
  active,
  onClick,
  label,
  disabled,
  title,
  describedById,
  ref,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  disabled?: boolean;
  title?: string;
  describedById?: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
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
