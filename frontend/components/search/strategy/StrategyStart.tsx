/** The ways into a strategy when there is none: the only controls that start a document. */
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

interface StrategyStartProps {
  onBuild: () => void;
  onPaste: () => void;
  onLogSearch: () => void;
}

export function StrategyStart({onBuild, onPaste, onLogSearch}: StrategyStartProps) {
  return (
    <div className="max-w-[36em] py-6">
      <h2 className="font-medium text-foreground">{t('strategy', 'startTitle')}</h2>
      <p className="text-muted-foreground">{t('strategy', 'startBody')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" data-start-build onClick={onBuild}>
          {t('strategy', 'build')}
        </Button>
        <Button variant="outline" size="sm" onClick={onPaste}>
          {t('search', 'pasteOpen')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onLogSearch}>
          {t('search', 'logOpen')}
        </Button>
      </div>
    </div>
  );
}
