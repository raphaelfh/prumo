/**
 * User settings.
 *
 * Renders inside AppShell, so it owns no chrome: the breadcrumb names the page
 * and the sidebar leads away. Only a person sent here from a project, for a key
 * or an account, gets a way back in the top bar (`useShowWayBack`). The 224px
 * rail is page sub-navigation, not a second sidebar: no panel background, no
 * panel border, and below 42rem of room it becomes a horizontal scrolling tab
 * strip (`SectionLayout`, shared with Protocol and Configuration). Each section
 * renders its own description as the intro line of its body (`SettingsPage`).
 */

import {useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';
import {Info, Plug, Shield, User, type LucideIcon} from 'lucide-react';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {ProfileSection} from '@/components/user/ProfileSection';
import {SecuritySection} from '@/components/user/SecuritySection';
import {IntegrationsSection} from '@/components/user/IntegrationsSection';
import {AboutSection} from '@/components/user/AboutSection';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useShowWayBack} from '@/hooks/useWayBack';
import {t} from '@/lib/copy';

type TabId = 'profile' | 'security' | 'integrations' | 'about';

interface Tab {
  id: TabId;
  label: string;
  icon: LucideIcon;
}

const TABS: Tab[] = [
  {id: 'profile', label: t('user', 'tabProfile'), icon: User},
  {id: 'security', label: t('user', 'tabSecurity'), icon: Shield},
  {id: 'integrations', label: t('user', 'tabIntegrations'), icon: Plug},
  {id: 'about', label: t('user', 'tabAbout'), icon: Info},
];

const VALID_TAB_IDS: TabId[] = ['profile', 'security', 'integrations', 'about'];

export default function UserSettings() {
    const [searchParams] = useSearchParams();
    const {state} = useLocation();
    useShowWayBack();
    const tabFromUrl = searchParams.get('tab');
    const initialTab: TabId =
        tabFromUrl && VALID_TAB_IDS.includes(tabFromUrl as TabId)
            ? (tabFromUrl as TabId)
            : 'profile';
    const [activeTab, setActiveTab] = useState<TabId>(initialTab);

    // Sync tab when URL changes (e.g. direct link to ?tab=integrations) —
    // adjusted during render instead of via effect to avoid a cascading render.
    const [prevSearchParams, setPrevSearchParams] = useState(searchParams);
    if (searchParams !== prevSearchParams) {
        setPrevSearchParams(searchParams);
        const tab = searchParams.get('tab');
        if (tab && VALID_TAB_IDS.includes(tab as TabId) && tab !== activeTab) {
            setActiveTab(tab as TabId);
        }
    }

    // The address says which tab is open; a tab that holds unsaved text asks before it goes.
    const go = useGuardedNavigate();
    // The state holds the way back.
    const handleTabChange = (tabId: TabId) => go(`/settings?tab=${tabId}`, {replace: true, state});

  const renderTabContent = () => {
    switch (activeTab) {
      case 'profile':
        return <ProfileSection />;
      case 'security':
        return <SecuritySection />;
      case 'integrations':
        return <IntegrationsSection />;
      case 'about':
        return <AboutSection />;
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
        <SectionLayout
            items={TABS}
            activeId={activeTab}
            onSelect={handleTabChange}
            ariaLabel={t('user', 'settingsAriaSections')}
            tabs
        >
            <div className="p-2">{renderTabContent()}</div>
        </SectionLayout>
    </div>
  );
}
