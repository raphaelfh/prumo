/** Steps through the quality questions the AI found nothing for, opening a closed domain on the way. */
import { AIFoundNothingStep } from "@/components/extraction/ai/AIFoundNothingStep";
import { needsLookAfterAI } from "@/lib/ai-extraction/suggestionUtils";
import { coordKey } from "@/lib/runs/coord";
import { scrollIntoPane } from "@/lib/runs/paneScroll";
import type { AISuggestion } from "@/types/ai-extraction";
import type { QADomain } from "@/types/qa";

interface QAFoundNothingProps {
  domains: { domain: QADomain; instanceId: string }[];
  values: Record<string, unknown>;
  suggestions: Record<string, AISuggestion>;
  /** Opens a domain, so its rows are on the page. */
  reveal: (sectionId: string) => void;
}

export function QAFoundNothing({ domains, values, suggestions, reveal }: QAFoundNothingProps) {
  const questions = domains.flatMap(({ domain, instanceId }) =>
    domain.fields.map((field) => {
      const key = coordKey(instanceId, field.id);
      return {
        instanceId,
        fieldId: field.id,
        sectionId: domain.entityType.id,
        needsLook: needsLookAfterAI(suggestions[key], values[key]),
      };
    }),
  );
  return (
    <div className="flex justify-end empty:hidden">
      <AIFoundNothingStep
        questions={questions}
        onStep={(question) => {
          reveal(question.sectionId);
          requestAnimationFrame(() => {
            const row = document.querySelector<HTMLElement>(
              `[data-coord="${coordKey(question.instanceId, question.fieldId)}"]`,
            );
            if (!row) return;
            // A domain that is still opening has not reached its height: the
            // pane would stop the scroll short of the question.
            const opening = row.closest('[role="region"]')?.getAnimations?.() ?? [];
            void Promise.allSettled(opening.map((animation) => animation.finished)).then(() => {
              scrollIntoPane(row, "center");
              row.focus({ preventScroll: true });
            });
          });
        }}
      />
    </div>
  );
}
