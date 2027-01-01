import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { AISuggestion } from "@/types/ai-extraction";
import type { QADomain } from "@/types/qa";
import { QAFoundNothing } from "./QAFoundNothing";

const domain = (id: string, ...fields: string[]) => ({
  instanceId: `i-${id}`,
  domain: { entityType: { id }, fields: fields.map((f) => ({ id: f })) } as unknown as QADomain,
});
const nothing = { id: "s", value: null, status: "pending" } as AISuggestion;

describe("QAFoundNothing", () => {
  it("opens the domain and puts the reader on the question", async () => {
    const user = userEvent.setup();
    const reveal = vi.fn();
    render(
      <TooltipProvider>
        <QAFoundNothing
          domains={[domain("d1", "q1"), domain("d2", "q2")]}
          values={{}}
          suggestions={{ "i-d2_q2": nothing, "i-d1_q1": { ...nothing, value: "Y" } }}
          reveal={reveal}
        />
        <div data-coord="i-d2_q2" tabIndex={-1}>row</div>
      </TooltipProvider>,
    );
    screen.getByText("row").scrollIntoView = vi.fn();
    await user.click(screen.getByRole("button", { name: "AI found nothing: 1" }));
    expect(reveal).toHaveBeenCalledWith("d2");
    await waitFor(() => expect(screen.getByText("row")).toHaveFocus());
  });
});
