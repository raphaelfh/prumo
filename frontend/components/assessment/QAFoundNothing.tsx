/** Steps through the quality questions the AI found nothing for. */
import { AIFoundNothingStep } from "@/components/extraction/ai/AIFoundNothingStep";
import { needsLookAfterAI } from "@/lib/ai-extraction/suggestionUtils";
import { coordKey } from "@/lib/runs/coord";
import type { FormQuestion } from "@/lib/runs/nextGap";
import type { AISuggestion } from "@/types/ai-extraction";

interface QAFoundNothingProps {
  questions: FormQuestion[];
  values: Record<string, unknown>;
  suggestions: Record<string, AISuggestion>;
  goToNext: (isGap: (question: FormQuestion) => boolean) => void;
}

export function QAFoundNothing({ questions, values, suggestions, goToNext }: QAFoundNothingProps) {
  const needsLook = ({ instanceId, fieldId }: FormQuestion) => {
    const key = coordKey(instanceId, fieldId);
    return needsLookAfterAI(suggestions[key], values[key]);
  };
  return (
    <div className="flex justify-end empty:hidden">
      <AIFoundNothingStep count={questions.filter(needsLook).length} onStep={() => goToNext(needsLook)} />
    </div>
  );
}
