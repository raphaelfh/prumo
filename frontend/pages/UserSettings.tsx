/**
 * User settings.
 *
 * Renders inside AppShell, so it owns neither chrome nor a back affordance —
 * the breadcrumb names the page and the sidebar is the way back. The 224px
 * rail is page sub-navigation, not a second sidebar: no panel background, no
 * panel border, and below 42rem of room it becomes a horizontal scrolling tab
 * strip (`SectionLayout`, shared with Protocol and Configuration).
 */

import {useState} from 'react';
import {useSearchParams} from 'react-router';
import {PageHeader} from '@/components/patterns/PageHeader';
import {Plug, Shield, User, type LucideIcon} from 'lucide-react';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {ProfileSection} from '@/components/user/ProfileSection';
import {SecuritySection} from '@/components/user/SecuritySection';
import {IntegrationsSection} from '@/components/user/IntegrationsSection';
import {t} from '@/lib/copy';

type TabId = 'profile' | 'security' | 'integrations';

interface Tab {
  id: TabId;
  label: string;
  icon: LucideIcon;
  description: string;
}

const TABS: Tab[] = [
  {id: 'profile', label: t('user', 'tabProfile'), icon: User, description: t('user', 'tabProfileDesc')},
  {id: 'security', label: t('user', 'tabSecurity'), icon: Shield, description: t('user', 'tabSecurityDesc')},
  {id: 'integrations', label: t('user', 'tabIntegrations'), icon: Plug, description: t('user', 'tabIntegrationsDesc')},
];

const VALID_TAB_IDS: TabId[] = ['profile', 'security', 'integrations'];

export default function UserSettings() {
    const [searchParams, setSearchParams] = useSearchParams();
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

    const handleTabChange = (tabId: TabId) => {
        setActiveTab(tabId);
        setSearchParams({tab: tabId}, {replace: true});
    };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'profile':
        return <ProfileSection />;
      case 'security':
        return <SecuritySection />;
      case 'integrations':
        return <IntegrationsSection />;
    }
  };

  const activeTabMeta = TABS.find((tab) => tab.id === activeTab)!;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
        <PageHeader description={activeTabMeta.description} className="px-4 lg:px-6" />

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
