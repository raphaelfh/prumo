/**
 * The project's templates, active or not, AND the catalogue to choose from, in
 * one shape, for the two screens that render both: Quality's Configuration tab
 * and its "choose a tool" state.
 *
 * A screen that only lists the project's own templates should take
 * `useProjectTemplates` directly and skip the catalogue fetch entirely —
 * `loading` below ORs the two, so a reader that discards `globalTemplates`
 * would still block its first paint on them.
 */

import {useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {projectTemplatesKeys} from '@/lib/query-keys/extraction';
import {
  useCloneGlobalTemplate,
  useGlobalTemplateCatalogue,
  useProjectTemplates,
  useSetProjectTemplateActive,
  type GlobalTemplate,
  type HITLKind,
  type ProjectTemplate,
} from './useProjectTemplates';

export type {ProjectTemplate};

interface UseHITLProjectTemplatesProps {
  projectId: string;
  kind: HITLKind;
}

interface UseHITLProjectTemplatesResult {
  templates: ProjectTemplate[];
  globalTemplates: GlobalTemplate[];
  /** Not read yet. With an `error`, neither list may be shown as empty. */
  loading: boolean;
  /** A read failed with nothing to show; a failed re-read keeps the last lists. */
  error: boolean;
  /** Reads again only what failed. */
  retry: () => void;
  /** Brings a switched-off copy back, or copies the catalogue tool into the project. */
  enableTemplate: (globalTemplateId: string) => Promise<boolean>;
  setTemplateActive: (templateId: string, isActive: boolean) => Promise<boolean>;
  isTemplateImported: (globalTemplateId: string) => boolean;
}

export function useHITLProjectTemplates({
  projectId,
  kind,
}: UseHITLProjectTemplatesProps): UseHITLProjectTemplatesResult {
  const queryClient = useQueryClient();
  const projectQuery = useProjectTemplates({projectId, kind, includeInactive: true});
  const catalogueQuery = useGlobalTemplateCatalogue(kind, {enabled: Boolean(projectId)});
  const activeMutation = useSetProjectTemplateActive(projectId);
  const cloneMutation = useCloneGlobalTemplate(projectId, kind);

  const templates = projectQuery.data ?? [];

  /**
   * Clone, then read the created row back so the success copy can name it.
   * `mutateAsync` resolves only after the mutation's invalidation settles,
   * so the cache already holds the new row — `projectQuery.data` would be
   * the stale render-time value. A clone the server treated as a no-op
   * (`created: false`) reports nothing: it changed nothing.
   */
  const cloneTemplate = async (globalTemplateId: string): Promise<ProjectTemplate | null> => {
    // The failure toast fires in the mutation's onError; null ends it here.
    const response = await cloneMutation.mutateAsync(globalTemplateId).catch(() => null);
    if (!response) return null;

    const created =
      (queryClient.getQueryData<ProjectTemplate[]>(
        projectTemplatesKeys.byProject(projectId, kind),
      ) ?? []).find((tpl) => tpl.id === response.project_template_id) ?? null;
    if (response.created) {
      toast.success(
        t('extraction', 'templateClonedSuccess').replace('{{name}}', created?.name ?? ''),
      );
    }
    return created;
  };

  /** `true` when the server accepted; a refusal already surfaced as a toast. */
  const setTemplateActive = (templateId: string, isActive: boolean): Promise<boolean> =>
    activeMutation.mutateAsync({templateId, isActive}).then(() => true, () => false);

  const enableTemplate = async (globalTemplateId: string): Promise<boolean> => {
    const own = templates.find((tpl) => tpl.global_template_id === globalTemplateId && !tpl.is_active);
    return own ? setTemplateActive(own.id, true) : (await cloneTemplate(globalTemplateId)) !== null;
  };

  const isTemplateImported = (globalTemplateId: string): boolean =>
    templates.some(
      (tpl) => tpl.global_template_id === globalTemplateId && tpl.is_active,
    );

  const failed = [projectQuery, catalogueQuery].filter((query) => query.isError && query.data === undefined);

  return {
    templates,
    globalTemplates: catalogueQuery.data ?? [],
    loading: failed.length === 0 && (projectQuery.data === undefined || catalogueQuery.data === undefined),
    error: failed.length > 0,
    retry: () => failed.forEach((query) => void query.refetch()),
    enableTemplate,
    setTemplateActive,
    isTemplateImported,
  };
}
