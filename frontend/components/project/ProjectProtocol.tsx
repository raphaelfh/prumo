/**
 * Project protocol — dedicated top-level tab mirroring the 6-group PROSPERO
 * 2025/2026 registration schema (`crd.york.ac.uk/PROSPERO`).
 *
 * - `eligibility` embeds `ReviewQuestionSection` (PICOTS + `eligibility_criteria`
 *   + `study_design` via one `PUT /ai-context`, the ONLY fields sent to AI per
 *   ADR 0023) plus human-only PROSPERO extras (`study_date_restrictions`,
 *   `additional_outcomes`).
 * - `overview`, `searches`, `methods`, `timeline`, and `admin` persist via
 *   `PATCH /details` (`useProjectSettings`, including `protocol_metadata` JSONB).
 * - Supersedes placing `review` and `review-question` inside Configuration
 *   (spec 2026-09-13-configuration-as-views-design.md).
 */

import {useState} from 'react';
import {useSearchParams} from 'react-router';
import {
  Calendar,
  Copy,
  Download,
  FileText,
  FlaskConical,
  ListChecks,
  Save,
  Search,
  Users,
} from 'lucide-react';
import {toast} from 'sonner';
import {Alert} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {cn} from '@/lib/utils';
import {PageHeader} from '@/components/patterns/PageHeader';
import {useProjectSettings} from '@/hooks/useProjectSettings';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {useAiContext} from '@/hooks/project/useAiContext';
import type {Json} from '@/integrations/supabase/types';
import {t} from '@/lib/copy';

import {ReviewQuestionSection} from './settings/ReviewQuestionSection';
import {
  ensureProtocolMetadata,
  formatProsperoMarkdown,
  protocolFilename,
  type ProtocolMetadata,
} from './protocol/protocolMetadata';
import {ProtocolOverviewSection} from './protocol/ProtocolOverviewSection';
import {ProtocolEligibilityExtras} from './protocol/ProtocolEligibilityExtras';
import {ProtocolSearchesSection} from './protocol/ProtocolSearchesSection';
import {ProtocolMethodsSection} from './protocol/ProtocolMethodsSection';
import {ProtocolTimelineSection} from './protocol/ProtocolTimelineSection';
import {ProtocolAdminSection} from './protocol/ProtocolAdminSection';

type ProtocolSectionId = 'overview' | 'eligibility' | 'searches' | 'methods' | 'timeline' | 'admin';

interface SectionConfig {
  id: ProtocolSectionId;
  label: string;
  icon: typeof FileText;
}

const SECTIONS: SectionConfig[] = [
  {id: 'overview', label: t('protocol', 'tabOverview'), icon: FileText},
  {id: 'eligibility', label: t('protocol', 'tabEligibility'), icon: ListChecks},
  {id: 'searches', label: t('protocol', 'tabSearches'), icon: Search},
  {id: 'methods', label: t('protocol', 'tabMethods'), icon: FlaskConical},
  {id: 'timeline', label: t('protocol', 'tabTimeline'), icon: Calendar},
  {id: 'admin', label: t('protocol', 'tabAdmin'), icon: Users},
];

const SECTION_IDS = new Set<string>(SECTIONS.map((s) => s.id));

const LEGACY_ALIASES: Record<string, ProtocolSectionId> = {
  question: 'eligibility',
  details: 'overview',
};

const STALE_FIELD_LABELS: Record<string, string> = {
  review_type: t('project', 'basicReviewTypeLabel'),
  review_title: t('project', 'reviewTitleLabel'),
  condition_studied: t('project', 'reviewConditionStudiedLabel'),
  review_rationale: t('project', 'reviewRationaleLabel'),
  search_strategy: t('project', 'reviewCardSearchTitle'),
  review_context: t('project', 'reviewContextLabel'),
  review_keywords: t('project', 'advancedCardKeywordsTitle'),
  protocol_metadata: t('protocol', 'staleMetadataLabel'),
};

function parseSection(value: string | null): ProtocolSectionId {
  if (!value) return 'overview';
  if (SECTION_IDS.has(value)) return value as ProtocolSectionId;
  return LEGACY_ALIASES[value] ?? 'overview';
}

interface ProjectProtocolProps {
  projectId: string;
}

export function ProjectProtocol({projectId}: ProjectProtocolProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSection = parseSection(searchParams.get('section'));
  const selectSection = (id: ProtocolSectionId) =>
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
  const {data: aiContext} = useAiContext(projectId);
  const {isManager} = useProjectMemberRole(projectId);
  const [reviewQuestionDirty, setReviewQuestionDirty] = useState(false);
  const [pendingSection, setPendingSection] = useState<ProtocolSectionId | null>(null);

  const requestSection = (id: ProtocolSectionId) => {
    if (id === activeSection) return;
    if (activeSection === 'eligibility' && reviewQuestionDirty) {
      setPendingSection(id);
      return;
    }
    selectSection(id);
  };

  if (activeSection !== 'eligibility' && reviewQuestionDirty) setReviewQuestionDirty(false);

  const meta = ensureProtocolMetadata(project?.protocol_metadata);
  const updateMeta = (updates: Partial<ProtocolMetadata>) => {
    const raw =
      project?.protocol_metadata &&
      typeof project.protocol_metadata === 'object' &&
      !Array.isArray(project.protocol_metadata)
        ? (project.protocol_metadata as Record<string, unknown>)
        : {};
    updateProject({protocol_metadata: {...raw, ...updates} as unknown as Json});
  };

  const handleCopyProspero = async () => {
    if (!project) return;
    try {
      await navigator.clipboard.writeText(formatProsperoMarkdown(project, aiContext));
      toast.success(t('protocol', 'copiedSuccess'));
    } catch {
      toast.error(t('protocol', 'copiedError'));
    }
  };

  const handleExportProspero = () => {
    if (!project) return;
    const blob = new Blob([formatProsperoMarkdown(project, aiContext)], {type: 'text/markdown;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = protocolFilename(project);
    a.click();
    URL.revokeObjectURL(url);
    toast.success(t('protocol', 'exportedSuccess'));
  };

  return (
    <div className="@container/view h-full flex flex-col bg-background">
      <PageHeader
        className="px-4 lg:px-6"
        actions={
          <div className="flex items-center gap-1.5">
            {project && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleCopyProspero()}
                  title={t('protocol', 'copyProspero')}
                  className="text-[13px]"
                >
                  <Copy className="h-3.5 w-3.5 @[40rem]/pageheader:mr-1.5" strokeWidth={1.5} />
                  <span className="sr-only @[40rem]/pageheader:not-sr-only">{t('protocol', 'copyProspero')}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleExportProspero}
                  title={t('protocol', 'exportProspero')}
                  className="text-[13px]"
                >
                  <Download className="h-3.5 w-3.5 @[40rem]/pageheader:mr-1.5" strokeWidth={1.5} />
                  <span className="sr-only @[40rem]/pageheader:not-sr-only">{t('protocol', 'exportProspero')}</span>
                </Button>
              </>
            )}
            {isManager && hasUnsavedChanges && (
              <Button onClick={saveProject} disabled={loading} size="sm" className="shrink-0 text-[13px]">
                <Save className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />
                {loading ? t('project', 'settingsSaving') : t('project', 'settingsSaveChanges')}
              </Button>
            )}
          </div>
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
                  onClick={() => requestSection(section.id)}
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
                data-testid="project-protocol-stale-banner"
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

            {activeSection === 'eligibility' ? (
              <>
                <ReviewQuestionSection projectId={projectId} onDirtyChange={setReviewQuestionDirty} />
                {project && (
                  <ProtocolEligibilityExtras meta={meta} onChangeMeta={updateMeta} disabled={!isManager} />
                )}
              </>
            ) : loading && !project ? (
              <div className="flex items-center justify-center min-h-[300px]">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
              </div>
            ) : !project ? null : activeSection === 'overview' ? (
              <ProtocolOverviewSection
                project={project}
                meta={meta}
                onChangeProject={updateProject}
                onChangeMeta={updateMeta}
                disabled={!isManager}
              />
            ) : activeSection === 'searches' ? (
              <ProtocolSearchesSection
                project={project}
                meta={meta}
                onChangeProject={updateProject}
                onChangeMeta={updateMeta}
                disabled={!isManager}
              />
            ) : activeSection === 'methods' ? (
              <ProtocolMethodsSection meta={meta} onChangeMeta={updateMeta} disabled={!isManager} />
            ) : activeSection === 'timeline' ? (
              <ProtocolTimelineSection meta={meta} onChangeMeta={updateMeta} disabled={!isManager} />
            ) : (
              <ProtocolAdminSection meta={meta} onChangeMeta={updateMeta} disabled={!isManager} />
            )}
          </div>
        </main>
      </div>

      <AlertDialog open={pendingSection !== null} onOpenChange={(open) => !open && setPendingSection(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('project', 'settingsDiscardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('project', 'settingsDiscardBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('project', 'settingsDiscardCancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const next = pendingSection;
                setPendingSection(null);
                setReviewQuestionDirty(false);
                if (next) selectSection(next);
              }}
            >
              {t('project', 'settingsDiscardConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
