/** The ways into a strategy when there is none: the only controls that start a document. */
import {QUIET_LINK} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

interface StrategyStartProps {
  /** A conflict waits for its answer: nothing can be started before it. */
  disabled: boolean;
  onBuild: () => void;
  onPaste: () => void;
  /** Writes it by hand, in the protocol's own field. Absent for who cannot edit the protocol. */
  onWrite?: () => void;
  /** The saved protocol has elements of the question: the strategy starts with them as its concepts. */
  fromQuestion: boolean;
  /** A review question is typed in the protocol and not saved: nothing can be built from it yet. */
  questionUnsaved: boolean;
}

export function StrategyStart({disabled, onBuild, onPaste, onWrite, fromQuestion, questionUnsaved}: StrategyStartProps) {
  return (
    <div className="max-w-[36em] py-6">
      <h2 className="font-medium text-foreground">{t('strategy', 'startTitle')}</h2>
      <p className="text-muted-foreground">{t('strategy', 'startBody')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" data-start-build disabled={disabled} onClick={onBuild}>
          {fromQuestion ? t('protocolSearch', 'buildFromQuestion') : t('strategy', 'build')}
        </Button>
        <Button variant="outline" size="sm" disabled={disabled} onClick={onPaste}>
          {t('search', 'pasteOpen')}
        </Button>
        {onWrite && (
          <Button
            variant="link"
            size="sm"
            // It wraps under the buttons: its words start where they start.
            className={cn(QUIET_LINK, '-ml-2.5 [@media(pointer:coarse)]:-ml-3.5')}
            onClick={onWrite}
          >
            {t('protocolSearch', 'write')}
          </Button>
        )}
      </div>
      {questionUnsaved && !fromQuestion && (
        <p className="mt-2 text-muted-foreground">{t('protocolSearch', 'saveToBuild')}</p>
      )}
    </div>
  );
}
