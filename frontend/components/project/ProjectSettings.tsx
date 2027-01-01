/**
 * Project settings (Configuration) — administrative sections in a rail layout.
 * Protocol sections (`review`, `review-question`) live on the protocol page
 * (`?tab=protocol`); legacy bookmarks redirect there.
 */

import {useEffect} from 'react';
import {useLocation, useSearchParams} from 'react-router';
import {Bot, Info, Save, Settings as SettingsIcon, ShieldCheck, Users} from 'lucide-react';
import {Alert} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {useProjectSettings} from '@/hooks/useProjectSettings';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';

import {BasicInfoSection} from './settings/BasicInfoSection';
import {AiEngineSection} from './settings/AiEngineSection';
import {TeamMembersSection} from './settings/TeamMembersSection';
import {AdvancedSettingsSection} from './settings/AdvancedSettingsSection';
import {ReviewConsensusSection} from './settings/ReviewConsensusSection';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {t} from '@/lib/copy';
import {staysInSection} from '@/lib/projectSection';
import type {SaveOutcome} from '@/stores/leaveGuard';
import {RunFormSkeleton} from '@/components/runs/RunScreenSkeleton';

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

/** A viewer starts no AI run, so the engine and its keys are no business of theirs. */
const VIEWER_SECTIONS = SECTIONS.filter((s) => s.id !== 'ai-engine');

const LEGACY_PROTOCOL_SECTIONS: Record<string, 'eligibility' | 'overview'> = {
  'review-question': 'eligibility',
  review: 'overview',
};

/** Banner labels for the keys a 409 STALE_VALUE can name on this surface. */
const STALE_FIELD_LABELS: Record<string, string> = {
  name: t('project', 'basicProjectNameLabel'),
  description: t('project', 'basicDescriptionLabel'),
};

const LOAD_LATEST_ID = 'project-settings-load-latest';

/** The URL owns the section: read every render, never mirrored into state. */
function parseSection(value: string | null, sections: readonly SectionConfig[]): SectionId {
  return sections.find((s) => s.id === value)?.id ?? 'basic';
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

  const {role, isManager} = useProjectMemberRole(projectId);
  const sections = role === 'viewer' ? VIEWER_SECTIONS : SECTIONS;
  const activeSection = parseSection(rawSection, sections);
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

  const {pathname} = useLocation();
  const save = async (): Promise<SaveOutcome> => {
    const outcome = await saveProject();
    return outcome === 'stale' ? {goTo: () => document.getElementById(LOAD_LATEST_ID)?.focus()} : outcome;
  };
  // The name and the description are kept while another section of Configuration is open. While the
  // banner asks which value stays, the answer is the person's.
  useLeaveGuard(hasUnsavedChanges, (to) => staysInSection(to, pathname, 'settings'), {
    save: staleFields.length > 0 || loading ? undefined : save,
  });

  // The top bar's slot: no reserved page bar, and the first edit moves nothing below it.
  useSetHeaderActions(
    project && isManager && hasUnsavedChanges ? (
      <Button
        onClick={() => void saveProject()}
        disabled={loading}
        size="sm"
        className="shrink-0"
        title={t('project', 'settingsSaveChanges')}
      >
        <Save className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} />
        <span className="sr-only @[46.25rem]/headerbar:not-sr-only">
          {loading ? t('project', 'settingsSaving') : t('project', 'settingsSaveChanges')}
        </span>
      </Button>
    ) : null,
  );

  if (legacyProtocolTarget) return null;

  if (loading && !project) {
    return (
      <div className="p-2">
        <RunFormSkeleton label={t('project', 'settingsLoading')} />
      </div>
    );
  }

  if (!project) return null;

  return (
    <div className="@container/view h-full flex flex-col bg-background">
      <SectionLayout
        items={sections}
        activeId={activeSection}
        onSelect={(id) => { if (id !== activeSection) selectSection(id); }}
        ariaLabel={t('project', 'settingsSectionsAria')}
      >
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
                <Button id={LOAD_LATEST_ID} size="sm" variant="ghost" onClick={() => void loadLatest()}>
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
      </SectionLayout>
    </div>
  );
}
