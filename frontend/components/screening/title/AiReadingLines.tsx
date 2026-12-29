/**
 * That the line of the AI moved, and how far it is, over the list: only while it reads or has stopped. What nobody has
 * to act on is news, of which `ListFrame` shows one at a time. On its own, so that
 * its poll does not draw the list again.
 */
import {Button} from '@/components/ui/button';
import {useLineMoved} from '@/hooks/screening/useLineMoved';
import {useAiReading} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {readingLine} from '@/lib/screening/aiView';

interface AiReadingLinesProps {
  projectId: string;
  /** Setup at the AI match, for who can do something about it. */
  onOpen?: () => void;
}

export function AiReadingLines({projectId, onOpen}: AiReadingLinesProps) {
  const {data: reading} = useAiReading(projectId, true);
  const moved = useLineMoved(projectId, reading?.line, true);
  const text = reading ? readingLine(reading) : null;
  const needsSomebody = onOpen !== undefined && reading?.state === 'stopped';
  return (
    <>
      {moved && <p data-news="">{moved}</p>}
      {text && (
        <div data-news={needsSomebody ? undefined : ''} className="flex flex-wrap items-center gap-2">
          <p>{text}</p>
          {needsSomebody && (
            <Button type="button" variant="outline" size="xs" onClick={onOpen}>
              {t('screeningHome', 'openSetup')}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
