/**
 * Project settings (Configuration) — administrative sections in a rail layout.
 * Protocol sections (`review`, `review-question`) live in `ProjectProtocol`
 * (`?tab=protocol`); legacy bookmarks redirect there.
 */

import {useEffect} from 'react';
import {useSearchParams} from 'react-router';
import {Bot, Info, Save, Settings as SettingsIcon, ShieldCheck, Users} from 'lucide-react';
import {Alert} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {PageHeader} from '@/components/patterns/PageHeader';
import {useProjectSettings} from '@/hooks/useProjectSettings';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';

import {BasicInfoSection} from './settings/BasicInfoSection';
import {AiEngineSection} from './settings/AiEngineSection';
import {TeamMembersSection} from './settings/TeamMembersSection';
import {AdvancedSettingsSection} from './settings/AdvancedSettingsSection';
import {ReviewConsensusSection} from './settings/ReviewConsensusSection';
import {t} from '@/lib/copy';

export type SectionId = 'basic' | 'ai-engine' | 'team' | 'consensus' | 'advanced';

interface SectionConfig {
  id: SectionId;
  label: string;
  icon: typeof Info;
}

const SECTIONS: SectionConfig[] = [
  {id: 'basic', label: t('project', 'tabBasic'), icon: Info},
  {id: 'ai-engine', label: t('project', 'tabAiEngine'), icon: Bot},
  {id: 'team', label: t('project', 'tabTeam'), icon: Users},
  {id: 'consensus', label: t('consensus', 'tabConsensus'), icon: ShieldCheck},
  {id: 'advanced', label: t('project', 'tabAdvanced'), icon: SettingsIcon},
];

const SECTION_IDS = new Set<string>(SECTIONS.map((s) => s.id));

const LEGACY_PROTOCOL_SECTIONS: Record<string, 'eligibility' | 'overview'> = {
  'review-question': 'eligibility',
  review: 'overview',
};

/** Banner labels for the keys a 409 STALE_VALUE can name on this surface. */
const STALE_FIELD_LABELS: Record<string, string> = {
  name: t('project', 'basicProjectNameLabel'),
  description: t('project', 'basicDescriptionLabel'),
  review_keywords: t('project', 'advancedCardKeywordsTitle'),
};

/** The URL owns the section: read every render, never mirrored into state. */
function parseSection(value: string | null): SectionId {
  return value && SECTION_IDS.has(value) ? (value as SectionId) : 'basic';
}

interface ProjectSettingsProps {
  projectId: string;
}

export function ProjectSettings({projectId}: ProjectSettingsProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawSection = searchParams.get('section');
  const legacyProtocolTarget = rawSection ? LEGACY_PROTOCOL_SECTIONS[rawSection] : undefined;

  useEffect(() => {
    if (!legacyProtocolTarget) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', 'protocol');
        next.set('section', legacyProtocolTarget);
        return next;
      },
      {replace: true},
    );
  }, [legacyProtocolTarget, setSearchParams]);

  const activeSection = parseSection(rawSection);
  const selectSection = (id: SectionId) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('section', id);
        return next;
      },
      {replace: true},
    );
  const {project, loading, hasUnsavedChanges, updateProject, saveProject, staleFields, loadLatest, keepMine} =
    useProjectSettings(projectId);
  const {isManager} = useProjectMemberRole(projectId);

  if (legacyProtocolTarget) return null;

  if (loading && !project) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent mx-auto mb-4" />
          <p className="text-[13px] text-muted-foreground">{t('project', 'settingsLoading')}</p>
        </div>
      </div>
    );
  }

  if (!project) return null;

  return (
    <div className="@container/view h-full flex flex-col bg-background">
      {/* Always mounted, like UserSettings: the row is reserved from the first paint, so the
          first edit only fills the actions slot instead of pushing the page down. */}
      <PageHeader
        className="px-4 lg:px-6"
        actions={
          isManager &&
          hasUnsavedChanges && (
            <Button onClick={saveProject} disabled={loading} size="sm" className="text-[13px]">
              <Save className="mr-2 h-4 w-4" strokeWidth={1.5} />
              {loading ? t('project', 'settingsSaving') : t('project', 'settingsSaveChanges')}
            </Button>
          )
        }
      />

      <div className="flex-1 flex flex-col overflow-hidden @[42rem]/view:flex-row">
        <aside className="shrink-0 overflow-x-auto border-b border-border/40 @[42rem]/view:w-56 @[42rem]/view:overflow-y-auto @[42rem]/view:border-b-0 @[42rem]/view:border-r">
          <nav className="flex gap-1 px-4 py-2 @[42rem]/view:block @[42rem]/view:space-y-0.5 @[42rem]/view:px-2 @[42rem]/view:py-4">
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              const isActive = activeSection === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => {
                    if (section.id !== activeSection) selectSection(section.id);
                  }}
                  className={cn(
                    'flex shrink-0 items-center gap-2 whitespace-nowrap px-2 py-1.5 rounded-md text-left text-[13px] font-medium transition-colors duration-75 @[42rem]/view:w-full',
                    'hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/20 focus-visible:ring-offset-1',
                    isActive ? 'bg-muted text-foreground' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  {section.label}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto bg-background">
          <div className="w-full p-2">
            {staleFields.length > 0 && (
              <Alert
                data-testid="project-settings-stale-banner"
                className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 text-[13px]"
              >
                <p className="min-w-0 flex-1 basis-56">
                  {t('project', 'staleBannerMessage')}{' '}
                  <strong>{staleFields.map((key) => STALE_FIELD_LABELS[key] ?? key).join(', ')}</strong>
                </p>
                <Button size="sm" variant="ghost" onClick={() => void loadLatest()}>
                  {t('project', 'staleLoadLatest')}
                </Button>
                <Button size="sm" onClick={() => void keepMine()}>
                  {t('project', 'staleKeepMine')}
                </Button>
              </Alert>
            )}
            {activeSection === 'basic' && (
              <BasicInfoSection project={project} onChange={updateProject} disabled={!isManager} />
            )}
            {activeSection === 'ai-engine' && <AiEngineSection projectId={projectId} />}
            {activeSection === 'team' && <TeamMembersSection projectId={projectId} />}
            {activeSection === 'consensus' && <ReviewConsensusSection projectId={projectId} />}
            {activeSection === 'advanced' && (
              <AdvancedSettingsSection project={project} projectId={projectId} isManager={isManager} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
