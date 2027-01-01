import {useRef, useState, type ReactNode} from "react";
import {useAuth} from "@/contexts/AuthContext";
import {Button} from "@/components/ui/button";
import {Skeleton} from "@/components/ui/skeleton";
import {BookOpen, Plus, Search} from "lucide-react";
import {toast} from "sonner";
import {AddProjectDialog} from "@/components/project/AddProjectDialog";
import {MyInvitations} from "@/components/project/MyInvitations";
import {ProjectRow} from "@/components/project/ProjectRow";
import {ErrorState} from "@/components/patterns/ErrorState";
import {ApiError} from "@/integrations/api/client";
import {EmptyListState, ListDisplaySortPopover, ListToolbarSearch} from "@/components/shared/list";
import {useMyInvitations} from "@/hooks/project/useMyInvitations";
import {useProjectsQuery} from "@/hooks/useProjectsQuery";
import {useCreateProject} from "@/hooks/useCreateProject";
import {useArchiveProject} from "@/hooks/useArchiveProject";
import type {ProjectListItem} from "@/types/project";
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {cn} from "@/lib/utils";
import {PILL} from '@/components/ui/pill';

type StatusFilter = 'active' | 'archived';
type SortField = 'name' | 'created_at' | 'updated_at';
type SortDirection = 'asc' | 'desc';

/** Page gutter, per frontend-ux §6. Never wider. */
const GUTTER = "px-4 lg:px-6";

function matchesSearch(project: ProjectListItem, term: string): boolean {
  if (term === '') return true;
  const haystack = `${project.name} ${project.description ?? ''} ${project.review_title ?? ''}`;
  return haystack.toLowerCase().includes(term);
}

function compare(a: ProjectListItem, b: ProjectListItem, field: SortField): number {
  if (field === 'name') return a.name.localeCompare(b.name);
  return Date.parse(a[field]) - Date.parse(b[field]);
}

export default function Dashboard() {
  const {user} = useAuth();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [status, setStatus] = useState<StatusFilter>('active');
  const [sortField, setSortField] = useState<SortField>('updated_at');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const newProjectButton = useRef<HTMLButtonElement>(null);
  const {create, isCreating} = useCreateProject(() => setAddDialogOpen(false));

  const {data: projects = [], isLoading, isError, refetch} = useProjectsQuery();
  const {data: invitations} = useMyInvitations();
  const archive = useArchiveProject();

  const term = searchTerm.trim().toLowerCase();
  const inStatus = projects.filter((p) => (status === 'active' ? p.is_active : !p.is_active));
  const visible = inStatus
    .filter((p) => matchesSearch(p, term))
    .slice()
    .sort((a, b) => (sortDirection === 'asc' ? compare(a, b, sortField) : -compare(a, b, sortField)));

  const handleArchivedChange = (projectId: string, archived: boolean) => {
    archive.mutate(
      {projectId, archived},
      {
        onSuccess: () => toast.success(t('pages', archived ? 'dashboardArchived' : 'dashboardRestored')),
        // 403 is the one failure the caller can act on: the route is
        // manager-gated (`require_project_manager`, Task 9) and a non-manager
        // can still be holding a stale affordance. `normalizeError` passes
        // Error instances through unchanged, so the ApiError apiClient threw
        // survives `toResult` and the mutation's rethrow with its `.status`
        // intact. Same idiom as `HITLExportDialog.tsx:116`.
        onError: (error) =>
          toast.error(
            error instanceof ApiError && error.status === 403
              ? t('pages', 'dashboardArchiveDenied')
              : error.message || t('pages', 'dashboardArchiveFailed'),
          ),
      },
    );
  };

  const statusTab = (value: StatusFilter, label: string) => (
    <button
      key={value}
      type="button"
      role="tab"
      aria-selected={status === value}
      onClick={() => setStatus(value)}
      className={PILL}
    >
      {label}
    </button>
  );

  // ONE control bar. Below the compact breakpoint it wraps to a second line
  // rather than duplicating the tablist — two `role="tab"` sets with the same
  // names would be two entries in the a11y tree, and ambiguous to query.
  const header = (
    <div className={cn("@container/hubbar shrink-0 border-b border-border/40 bg-background/80 backdrop-blur-md", GUTTER)}>
      <div className="flex min-h-12 flex-wrap items-center gap-2 py-1.5 @[34rem]/hubbar:flex-nowrap @[34rem]/hubbar:py-0">
        <ListToolbarSearch
          placeholder={t('pages', 'dashboardSearchPlaceholder')}
          value={searchTerm}
          onChange={setSearchTerm}
        />
        <div
          role="tablist"
          aria-label={t('pages', 'dashboardFilterStatusAria')}
          className="flex shrink-0 items-center gap-1"
        >
          {statusTab('active', t('pages', 'dashboardFilterActive'))}
          {statusTab('archived', t('pages', 'dashboardFilterArchived'))}
        </div>
        <ListDisplaySortPopover
          sortOptions={[
            {value: 'name', label: t('pages', 'dashboardSortName')},
            {value: 'created_at', label: t('pages', 'dashboardCreatedDate')},
            {value: 'updated_at', label: t('pages', 'dashboardSortUpdated')},
          ]}
          sortField={sortField}
          sortDirection={sortDirection}
          onSortFieldChange={(v) => setSortField(v as SortField)}
          onSortDirectionChange={() => setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'))}
          orderLabel={t('pages', 'dashboardSortOrdering')}
          tooltipLabel={t('pages', 'dashboardSortTooltip')}
          ariaLabel={t('pages', 'dashboardSortAria')}
        />
        <Button
          ref={newProjectButton}
          variant="default"
          size="sm"
          onClick={() => setAddDialogOpen(true)}
          className="shrink-0 gap-1.5 font-medium shadow-xs transition-all motion-reduce:transition-none"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true"/>
          {/* Folds to sr-only, never to `hidden`: `hidden` would strip the word
              from the button's accessible name (.claude/rules/frontend.md). */}
          <span className="sr-only @[34rem]/hubbar:not-sr-only">{t('pages', 'dashboardNewProject')}</span>
        </Button>
      </div>
    </div>
  );

  // Three distinct empty states, not one (spec §5).
  let list: ReactNode;
  if (projects.length === 0) {
    list = (
      <div className={cn("flex flex-col items-center justify-center py-16 sm:py-20 lg:py-28", GUTTER)}>
        <div className="w-full max-w-sm text-center duration-500 animate-in fade-in slide-in-from-bottom-4 motion-reduce:animate-none">
          <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-2xl border border-border/50 bg-muted/30">
            <BookOpen className="h-6 w-6 text-muted-foreground/40" strokeWidth={1.5}/>
          </div>
          <h3 className="mb-2 text-base font-medium text-foreground">
            {t('pages', 'dashboardStartFirstProject')}
          </h3>
          <p className="mx-auto mb-8 max-w-xs text-sm leading-relaxed text-muted-foreground">
            {t('pages', 'dashboardStartFirstProjectDesc')}
          </p>
          <Button
            onClick={() => setAddDialogOpen(true)}
            className="font-medium shadow-xs transition-all motion-reduce:transition-none"
          >
            <Plus className="mr-2 h-3.5 w-3.5"/>
            {t('pages', 'dashboardCreateProject')}
          </Button>
          {/* Somebody who waits for an invitation: it is tied to this address, and to no other. */}
          {invitations?.length === 0 && user?.email && (
            <p className="mt-8 text-[13px] leading-relaxed text-muted-foreground">
              {t('invitations', 'waitingHint')}{' '}
              <span className="font-medium break-all text-foreground">{user.email}</span>
            </p>
          )}
        </div>
      </div>
    );
  } else if (visible.length === 0 && term !== '') {
    list = (
      <div className={cn("py-6", GUTTER)}>
        <EmptyListState
          icon={Search}
          title={t('pages', 'dashboardNoMatches')}
          description={t('pages', 'dashboardNoMatchesDesc')}
          actionLabel={t('pages', 'dashboardClearSearch')}
          onAction={() => setSearchTerm('')}
        />
      </div>
    );
  } else if (visible.length === 0 && status === 'active') {
    // Reachable when every project is archived: `projects.length` is nonzero
    // (state 1 doesn't match) and nothing survived the active filter. Must
    // NOT fall through to the archived-tab copy below — that told the user
    // "no archived projects" while looking at the Active tab, with their
    // project one tab away (final-review Finding 1).
    list = (
      <div className={cn("py-6", GUTTER)}>
        <EmptyListState
          icon={BookOpen}
          title={t('pages', 'dashboardNoActive')}
          description={t('pages', 'dashboardNoActiveDesc')}
          actionLabel={t('pages', 'dashboardViewArchived')}
          onAction={() => setStatus('archived')}
        />
      </div>
    );
  } else if (visible.length === 0) {
    list = (
      <div className={cn("py-6", GUTTER)}>
        <EmptyListState
          icon={BookOpen}
          title={t('pages', 'dashboardNoArchived')}
          description={t('pages', 'dashboardNoArchivedDesc')}
        />
      </div>
    );
  } else {
    list = (
      <div className="divide-y divide-border/30">
        {visible.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            userId={user?.id ?? ''}
            onArchivedChange={handleArchivedChange}
          />
        ))}
      </div>
    );
  }

  // One return for every state: the dialog, and what is typed in it, outlive a reload that fails.
  let body: ReactNode;
  if (isLoading) {
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="divide-y divide-border/30">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className={cn("flex items-center gap-3 py-3", GUTTER)}>
              <Skeleton className="h-9 w-9 shrink-0 rounded-lg"/>
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-1/3 max-w-[180px]"/>
                <Skeleton className="h-3 w-1/2 max-w-[280px]"/>
              </div>
              <Skeleton className="hidden h-7 w-16 shrink-0 rounded md:block"/>
              <Skeleton className="h-8 w-8 shrink-0 rounded-md"/>
            </div>
          ))}
        </div>
      </div>
    );
  } else if (isError) {
    body = (
      <div className={cn("min-h-0 flex-1 overflow-y-auto py-6", GUTTER)}>
        <ErrorState message={t('pages', 'dashboardCouldNotLoadProjects')} onRetry={refetch}/>
      </div>
    );
  } else {
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list}
        {/* An invitation shows only to the email it names, and nothing else here says which one that is. */}
        {projects.length > 0 && user?.email && (
          <p className={cn("border-t border-border/30 py-4 text-[12px] leading-relaxed break-words text-muted-foreground", GUTTER)}>
            {fill(t('invitations', 'otherEmailHint'), {email: user.email})}
          </p>
        )}
      </div>
    );
  }

  return (
    <>
      {header}
      <MyInvitations className={GUTTER}/>
      {body}
      <AddProjectDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        onCreate={create}
        isCreating={isCreating}
        opener={newProjectButton}
      />
    </>
  );
}
