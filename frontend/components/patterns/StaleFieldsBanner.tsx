import {Alert} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

interface StaleFieldsBannerProps {
  /** The names of the fields that somebody else saved while they were changed here. */
  fields: string[];
  onLoadLatest: () => void;
  onKeepMine: () => void;
}

const LOAD_LATEST_ID = 'stale-fields-load-latest';

/** Takes the person to the question, after a save that had to ask it. */
export const focusStaleFields = (): void => document.getElementById(LOAD_LATEST_ID)?.focus();

/** Asks whose value stays. Nothing was saved yet. */
export function StaleFieldsBanner({fields, onLoadLatest, onKeepMine}: StaleFieldsBannerProps) {
  return (
    <Alert
      data-testid="stale-fields-banner"
      className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 text-[13px]"
    >
      <p className="min-w-0 flex-1 basis-56">
        {t('common', 'staleFieldsMessage')} <strong>{fields.join(', ')}</strong>
      </p>
      <Button id={LOAD_LATEST_ID} size="sm" variant="ghost" onClick={onLoadLatest}>
        {t('common', 'staleFieldsLoadLatest')}
      </Button>
      <Button size="sm" onClick={onKeepMine}>
        {t('common', 'staleFieldsKeepMine')}
      </Button>
    </Alert>
  );
}
