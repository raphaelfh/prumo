/**
 * The registers a person who may write searches from here, under their rows:
 * ClinicalTrials.gov runs in prumo, WHO ICTRP is searched on its site and logged.
 */
import type {ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

function Offer({name, help, children}: {name: string; help: string; children: ReactNode}) {
  const isNarrow = useIsNarrow();
  return (
    <li
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1',
        isNarrow ? 'rounded-lg border border-border/40 p-3' : 'py-2',
      )}
    >
      <span className={cn('font-medium', !isNarrow && 'w-40')}>{name}</span>
      <span className={cn('min-w-0 text-muted-foreground', isNarrow ? 'basis-full' : 'flex-1')}>{help}</span>
      {children}
    </li>
  );
}

interface RegisterOffersProps {
  /** The project has no live search of ICTRP yet. */
  showIctrp: boolean;
  onSearch: () => void;
  onLogIctrp: () => void;
}

export function RegisterOffers({showIctrp, onSearch, onLogIctrp}: RegisterOffersProps) {
  const isNarrow = useIsNarrow();
  return (
    <ul className={isNarrow ? 'space-y-2' : 'divide-y divide-border/40 border-t border-border/40'}>
      <Offer name={t('search', 'sourceClinicaltrials')} help={t('register', 'offerRegister')}>
        {/* Takes the focus when the panel that opened the closed one is gone. */}
        <Button variant="outline" size="sm" data-offer-register onClick={onSearch}>
          {t('register', 'title')}
        </Button>
      </Offer>
      {showIctrp && (
        <Offer name={t('register', 'ictrpName')} help={t('register', 'offerIctrp')}>
          <Button variant="outline" size="sm" onClick={onLogIctrp}>
            {t('register', 'offerLog')}
          </Button>
        </Offer>
      )}
    </ul>
  );
}
