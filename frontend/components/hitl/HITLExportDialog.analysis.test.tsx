/**
 * The analysis dataset of HITLExportDialog: a file without rows is not downloaded without a word.
 * The rest of the dialog: HITLExportDialog.test.tsx.
 */
import type {ComponentProps} from "react";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";

const useAnalysisMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/extraction/useExtractionAnalysis", () => ({
    useExtractionAnalysis: (...args: unknown[]) => useAnalysisMock(...args),
}));
vi.mock("@/hooks/extraction/useCallerArticleProgress", () => ({
    useCallerArticleProgress: () => ({valuesByArticle: new Map(), isLoading: true, isError: false, isUnavailable: false}),
}));
vi.mock("@/hooks/extraction/useExportPreview", () => ({
    useExportPreview: () => ({data: undefined, isPending: false, isError: false}),
}));
vi.mock("@/hooks/exports/useEligibleReviewers", () => ({
    useEligibleReviewers: () => ({data: [], isLoading: false}),
}));
vi.mock("@/contexts/AuthContext", () => ({useAuth: () => ({user: {id: "me"}})}));
vi.mock("@/services/extractionExportService", () => ({startExport: vi.fn()}));
// Keeps the test off the Supabase client, which throws without its settings.
vi.mock("@/integrations/api/client", () => ({ApiError: class extends Error {}}));

import {HITLExportDialog} from "./HITLExportDialog";

type Props = ComponentProps<typeof HITLExportDialog>;

function renderDialog(overrides: Partial<Props> = {}) {
    const onOpenChange = vi.fn();
    render(
        <MemoryRouter>
            <HITLExportDialog
                open
                onOpenChange={onOpenChange}
                projectId="p1"
                templates={[{id: "t1", name: "CHARMS"}]}
                currentListIds={["a1", "a2"]}
                scope="included"
                isManager
                canAnswer
                kind="extraction"
                {...overrides}
            />
        </MemoryRouter>,
    );
    return {onOpenChange};
}

beforeEach(() => {
    useAnalysisMock.mockReset();
    useAnalysisMock.mockReturnValue({data: undefined, isPending: true, isError: false});
});

describe("HITLExportDialog — an analysis dataset without rows", () => {
    const read = (data: object) => ({data: {truncated: false, rows: [], omitted: [], ...data}, isPending: false, isError: false});
    const choose = async (overrides: Partial<Props> = {}) => {
        const user = userEvent.setup();
        const {onOpenChange} = renderDialog(overrides);
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        return {user, onOpenChange};
    };

    it("asks for the rows only once this kind is chosen", async () => {
        const user = userEvent.setup();
        renderDialog();
        expect(useAnalysisMock).toHaveBeenLastCalledWith("p1", null, "included");
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        expect(useAnalysisMock).toHaveBeenLastCalledWith("p1", "t1", "included");
    });

    it("says that no number is chosen, gives a manager the way there, and does not export", async () => {
        useAnalysisMock.mockReturnValue(read({mapped: false}));
        await choose();
        const note = screen.getByTestId("extraction-export-no-rows");
        expect(note).toHaveTextContent("No numbers are in the analysis yet");
        expect(note).toHaveTextContent("Then publish the form.");
        expect(screen.getByRole("link", {name: "Choose the numbers"})).toHaveAttribute(
            "href",
            "/projects/p1?tab=extraction&extractionTab=configuration",
        );
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();
        // Outside the part that scrolls, next to the buttons.
        expect(note.parentElement).toBe(screen.getByRole("dialog"));
        // The reason is tied to the button, for who cannot see the note.
        expect(screen.getByTestId("extraction-export-submit")).toHaveAccessibleDescription(/No numbers are in the analysis yet/);
    });

    it("closes as the link is followed, for the page under it stays", async () => {
        useAnalysisMock.mockReturnValue(read({mapped: false}));
        const {user, onOpenChange} = await choose();
        await user.click(screen.getByRole("link", {name: "Choose the numbers"}));
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("waits for the rows before it exports, and exports when they cannot be read", async () => {
        useAnalysisMock.mockReturnValue({data: undefined, isPending: true, isError: false});
        const {user} = await choose();
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();
        await user.click(screen.getByRole("radio", {name: "Review workbook"}));
        useAnalysisMock.mockReturnValue({data: undefined, isPending: false, isError: true});
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
    });

    it("sends a member to a manager, with no link", async () => {
        useAnalysisMock.mockReturnValue(read({mapped: false}));
        await choose({isManager: false});
        expect(screen.getByTestId("extraction-export-no-rows")).toHaveTextContent("Ask a project manager");
        expect(screen.queryByRole("link", {name: "Choose the numbers"})).not.toBeInTheDocument();
    });

    it("says that no listed article has a number, when the rows are of others", async () => {
        useAnalysisMock.mockReturnValue(read({mapped: true, rows: [{article_id: "other"}]}));
        await choose();
        expect(screen.getByTestId("extraction-export-no-rows")).toHaveTextContent("The published articles of this list have no number for the analysis.");
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();
    });

    it.each([
        ["a row of a listed article", {mapped: true, rows: [{article_id: "a2"}]}],
        ["a list that was cut", {mapped: true, truncated: true, rows: [{article_id: "other"}]}],
    ])("exports with %s", async (_what, data) => {
        useAnalysisMock.mockReturnValue(read(data));
        await choose();
        expect(screen.queryByTestId("extraction-export-no-rows")).not.toBeInTheDocument();
        expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
    });

    it("is not offered where no question can be chosen for the analysis, as in quality assessment", () => {
        renderDialog({kind: "quality_assessment"});
        expect(screen.queryByRole("radio", {name: "Analysis dataset"})).not.toBeInTheDocument();
        expect(screen.getByRole("radio", {name: "Publication tables"})).toBeInTheDocument();
    });

    it("does not hold the other kinds back", async () => {
        useAnalysisMock.mockReturnValue(read({mapped: false}));
        const {user} = await choose();
        await user.click(screen.getByRole("radio", {name: "Review workbook"}));
        expect(screen.queryByTestId("extraction-export-no-rows")).not.toBeInTheDocument();
        expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
    });
});
