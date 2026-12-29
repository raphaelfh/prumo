/**
 * How far the AI is, over the list: only while it reads or has stopped, and that its line moved. On its own, so that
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
  return (
    <>
      {text && (
        <div className="flex flex-wrap items-center gap-2">
          <p>{text}</p>
          {onOpen && reading?.state === 'stopped' && (
            <Button type="button" variant="outline" size="xs" onClick={onOpen}>
              {t('screeningHome', 'openSetup')}
            </Button>
          )}
        </div>
      )}
      {moved && <p>{moved}</p>}
    </>
  );
}
