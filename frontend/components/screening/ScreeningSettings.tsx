/**
 * The Settings sub-view: who decides in each phase (`WhoDecides`) and the
 * protocol's exclusion reasons, read from the config and edited in the protocol.
 */
import {Link} from 'react-router';

import {SettingsGroup, SettingsPage} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {WhoDecides} from './WhoDecides';

const PROTOCOL_HREF = '?tab=protocol&section=eligibility';

interface ScreeningSettingsProps {
  projectId: string;
  config: ScreeningConfigRead;
}

export function ScreeningSettings({projectId, config}: ScreeningSettingsProps) {
  const reasonsTitle = t('screening', 'settingsReasonsTitle');
  return (
    <div className="p-2">
      <SettingsPage>
        <WhoDecides projectId={projectId} />
        <SettingsGroup title={reasonsTitle}>
          {config.exclusion_reasons.length > 0 ? (
            <ul aria-label={reasonsTitle} className="flex flex-col gap-0.5 text-[13px] text-foreground">
              {config.exclusion_reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">{t('screening', 'settingsReasonsEmpty')}</p>
          )}
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to={PROTOCOL_HREF}>{t('screening', 'editInProtocol')}</Link>
          </Button>
        </SettingsGroup>
      </SettingsPage>
    </div>
  );
}
