import { useActiveSection } from '@/hooks/extraction/useActiveSection';
import { isJudgmentField } from '@/lib/extraction/judgmentFields';
import { buildFlatSectionRegistry } from '@/lib/extraction/sectionRegistry';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { coordKey } from '@/lib/runs/coord';
import type { FormQuestion } from '@/lib/runs/nextGap';
import type { QADomain } from '@/types/qa';

/** A copy whose fields are all optional; the template's own domains stay untouched. */
function notOwed(domain: QADomain): QADomain {
  return { ...domain, fields: domain.fields.map((field) => ({ ...field, is_required: false })) };
}

/**
 * The QA form's section rail: the domains the form renders (those with a session
 * instance), their rail entries — counted by the same builder as extraction's —
 * the questions in the order the form shows them, and the scroll-spy that
 * tracks and scrolls to them.
 *
 * `outOfScope` (`outOfScopeSectionsOnForm`) applies first, the way the worklist's
 * `scopedRowProgress` drops those sections before measuring: nothing in an
 * out-of-scope domain is owed, so its fields stop being required. The form renders
 * these same domains, so the rail entry (no figure, never pending), the questions and
 * the rows (no pending accent) cannot disagree. Input stays open.
 */
export function useQASectionNav(
  domains: QADomain[],
  instancesByEntityType: Record<string, string> | undefined,
  values: Record<string, unknown>,
  outOfScope: ReadonlySet<string>,
) {
  const renderedDomains = domains.flatMap((domain) => {
    const instanceId = instancesByEntityType?.[domain.entityType.id];
    const scoped = outOfScope.has(domain.entityType.name) ? notOwed(domain) : domain;
    return instanceId ? [{ domain: scoped, instanceId }] : [];
  });
  const items = buildFlatSectionRegistry(
    renderedDomains.map(({ domain, instanceId }) => ({
      id: domain.entityType.id,
      label: domain.entityType.label || domain.entityType.name,
      // A part the study type takes out of play asks nothing, so nothing in it counts.
      fields: outOfScope.has(domain.entityType.name) ? [] : domain.fields,
      isRequired: domain.entityType.is_required,
      instanceId,
    })),
    values,
  );
  const questions: FormQuestion[] = renderedDomains.flatMap(({ domain, instanceId }) => {
    const place = domain.entityType.label || domain.entityType.name;
    // A domain shows its judgments after its questions.
    const inFormOrder = [...domain.fields.filter((f) => !isJudgmentField(f)), ...domain.fields.filter(isJudgmentField)];
    return inFormOrder.map((field) => ({
      instanceId,
      fieldId: field.id,
      sectionId: domain.entityType.id,
      label: field.label,
      place,
      // A part the study type takes out of play asks nothing.
      gap: !isValueEmpty(values[coordKey(instanceId, field.id)]) || outOfScope.has(domain.entityType.name)
        ? null : field.is_required ? 'required' : 'optional',
    }));
  });
  const { activeId, registerSection, scrollToSection, activateSection } = useActiveSection(items.map((s) => s.id));
  return { renderedDomains, items, questions, activeId, registerSection, scrollToSection, activateSection };
}
