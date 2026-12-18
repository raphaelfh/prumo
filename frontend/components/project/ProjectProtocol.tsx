/**
 * Project protocol — dedicated top-level tab consolidating the scientific
 * review protocol: Review question (PICOTS + eligibility + study design via
 * one PUT /ai-context) and Review details (review type, prose fields, search
 * strategy, keywords via PATCH /details).
 *
 * Supersedes placing `review` and `review-question` inside Configuration
 * (spec 2026-09-13-configuration-as-views-design.md).
 */

import {useState} from 'react';
import {useSearchParams} from 'react-router';
import {FileText, MessageSquareText, Save} from 'lucide-react';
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
import {t} from '@/lib/copy';

import {ReviewQuestionSection} from './settings/ReviewQuestionSection';
import {ReviewDetailsSection} from './settings/ReviewDetailsSection';

type ProtocolSectionId = 'question' | 'details';

interface SectionConfig {
  id: ProtocolSectionId;
  label: string;
  icon: typeof FileText;
}

const SECTIONS: SectionConfig[] = [
  {id: 'question', label: t('project', 'tabReviewQuestion'), icon: MessageSquareText},
  {id: 'details', label: t('project', 'tabReview'), icon: FileText},
];

const SECTION_IDS = new Set<string>(SECTIONS.map((s) => s.id));

const STALE_FIELD_LABELS: Record<string, string> = {
  review_type: t('project', 'basicReviewTypeLabel'),
  review_title: t('project', 'reviewTitleLabel'),
  condition_studied: t('project', 'reviewConditionStudiedLabel'),
  review_rationale: t('project', 'reviewRationaleLabel'),
  search_strategy: t('project', 'reviewCardSearchTitle'),
  review_context: t('project', 'reviewContextLabel'),
  review_keywords: t('project', 'advancedCardKeywordsTitle'),
};

function parseSection(value: string | null): ProtocolSectionId {
  return value && SECTION_IDS.has(value) ? (value as ProtocolSectionId) : 'question';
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
  const {isManager} = useProjectMemberRole(projectId);
  const [reviewQuestionDirty, setReviewQuestionDirty] = useState(false);
  const [pendingSection, setPendingSection] = useState<ProtocolSectionId | null>(null);

  const requestSection = (id: ProtocolSectionId) => {
    if (id === activeSection) return;
    if (activeSection === 'question' && reviewQuestionDirty) {
      setPendingSection(id);
      return;
    }
    selectSection(id);
  };

  if (activeSection !== 'question' && reviewQuestionDirty) setReviewQuestionDirty(false);

  return (
    <div className="h-full flex flex-col bg-background">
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

      <div className="flex-1 flex overflow-hidden">
        <aside className="w-56 shrink-0 overflow-y-auto border-r border-border/40">
          <nav className="py-4 px-2 space-y-0.5">
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              const isActive = activeSection === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => requestSection(section.id)}
                  className={cn(
                    'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-[13px] font-medium transition-colors duration-75',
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

        <main className="flex-1 overflow-y-auto bg-background">
          <div className="w-full p-2">
            {activeSection === 'details' && staleFields.length > 0 && (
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
            {activeSection === 'question' && (
              <ReviewQuestionSection projectId={projectId} onDirtyChange={setReviewQuestionDirty} />
            )}
            {activeSection === 'details' && (
              <>
                {loading && !project ? (
                  <div className="flex items-center justify-center min-h-[300px]">
                    <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
                  </div>
                ) : project ? (
                  <ReviewDetailsSection project={project} onChange={updateProject} disabled={!isManager} />
                ) : null}
              </>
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
