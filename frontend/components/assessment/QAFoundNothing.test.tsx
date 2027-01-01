import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { FormQuestion } from "@/lib/runs/nextGap";
import type { AISuggestion } from "@/types/ai-extraction";
import { QAFoundNothing } from "./QAFoundNothing";

const question = (fieldId: string): FormQuestion => ({
  instanceId: "i", fieldId, sectionId: "d", label: fieldId, place: "Domain", gap: "required",
});
const nothing = { id: "s", value: null, status: "pending" } as AISuggestion;

describe("QAFoundNothing", () => {
  it("looks only for the unanswered questions the AI found nothing for", async () => {
    const questions = ["q1", "q2", "q3"].map(question);
    const goToNext = vi.fn();
    render(
      <TooltipProvider>
        <QAFoundNothing
          questions={questions}
          values={{ i_q3: "N" }}
          suggestions={{ i_q1: { ...nothing, value: "Y" }, i_q2: nothing, i_q3: nothing }}
          goToNext={goToNext}
        />
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "AI found nothing: 1" }));
    const isGap = goToNext.mock.calls[0][0] as (q: FormQuestion) => boolean;
    expect(questions.filter(isGap).map((q) => q.fieldId)).toEqual(["q2"]);
  });
});
