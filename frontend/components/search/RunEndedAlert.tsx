/** How a run ended after its panel closed, until the person closes it. */
import {X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {t} from '@/lib/copy';

interface RunEndedAlertProps {
  message: string;
  onClose: () => void;
}

export function RunEndedAlert({message, onClose}: RunEndedAlertProps) {
  return (
    <div role="alert" className="flex max-w-[36em] items-start justify-between gap-2 text-destructive">
      <p className="min-w-0 wrap-anywhere">{message}</p>
      <IconButton label={t('common', 'close')} size="icon-xs" icon={<X strokeWidth={1.5} />} onClick={onClose} />
    </div>
  );
}
