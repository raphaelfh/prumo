/**
 * Vitest coverage for HITLExportDialog — the one dialog both HITL surfaces render.
 *
 * Validates:
 *  - submit calls startExport and triggers the download (US1 happy path)
 *  - in-flight spinner + disabled submit (FR-030)
 *  - inline error renders error.message and exposes Retry (FR-031)
 *  - "Include AI detail" checkbox forwards the flag (FR-002 §3)
 *  - the shapes carry reader-facing labels; anonymize shows in every mode (§3)
 *  - the output-shape radio reaches the request (§3)
 *  - N selected tools issue N SEQUENTIAL requests, and a partial failure
 *    names the tool that failed without swallowing the ones that worked (§4)
 *  - single-user mode is single-tool: reviewer eligibility is per template
 */

import {useState} from "react";
import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {render, screen, waitFor} from "@testing-library/react";
import {MemoryRouter} from "react-router";
import userEvent from "@testing-library/user-event";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {t} from "@/lib/copy";

// ---- Mocks (hoisted so vi.mock factories can reference them) ----------

const {
    startExportMock,
    addJobMock,
    toastSuccess,
    toastInfo,
    useAuthMock,
    useEligibleReviewersMock,
    useExportPreviewMock,
    useProgressMock,
    ApiError,
} = vi.hoisted(() => {
    // Mirrors integrations/api/client's ApiError. Standing it up here keeps the
    // test off the real module, which pulls in the Supabase client and throws
    // without VITE_SUPABASE_* — set locally, absent in CI's frontend job.
    class ApiError extends Error {
        constructor(
            public code: string,
            message: string,
            public status: number,
        ) {
            super(message);
            this.name = "ApiError";
        }
    }
    return {
        startExportMock: vi.fn(),
        addJobMock: vi.fn(),
        toastSuccess: vi.fn(),
        toastInfo: vi.fn(),
        useAuthMock: vi.fn(),
        useEligibleReviewersMock: vi.fn(),
        useExportPreviewMock: vi.fn(),
        useProgressMock: vi.fn(),
        ApiError,
    };
});

vi.mock("@/services/extractionExportService", () => ({
    startExport: (...args: unknown[]) => startExportMock(...args),
    getExportStatus: vi.fn(),
    cancelExport: vi.fn(),
}));

vi.mock("@/stores/useBackgroundJobs", () => ({
    useBackgroundJobs: () => ({addJob: addJobMock}),
}));

vi.mock("@/contexts/AuthContext", () => ({
    useAuth: () => useAuthMock(),
}));

vi.mock("@/hooks/exports/useEligibleReviewers", () => ({
    useEligibleReviewers: () => useEligibleReviewersMock(),
}));

vi.mock("@/hooks/extraction/useCallerArticleProgress", () => ({
    useCallerArticleProgress: (...args: unknown[]) => useProgressMock(...args),
}));

vi.mock("@/hooks/extraction/useExportPreview", () => ({
    useExportPreview: (...args: unknown[]) => useExportPreviewMock(...args),
}));

vi.mock("@/hooks/extraction/useExtractionAnalysis", () => ({
    useExtractionAnalysis: () => ({
        data: {mapped: true, truncated: false, rows: [{article_id: "a1"}]},
        isPending: false,
        isError: false,
    }),
}));

vi.mock("@/integrations/api/client", () => ({
    ApiError,
    apiClient: vi.fn(),
    apiBlobClient: vi.fn(),
}));

vi.mock("sonner", () => ({
    toast: {success: toastSuccess, info: toastInfo, error: vi.fn()},
}));

// JSDOM lacks URL.createObjectURL.
beforeEach(() => {
    startExportMock.mockReset();
    addJobMock.mockReset();
    toastSuccess.mockReset();
    toastInfo.mockReset();
    useAuthMock.mockReturnValue({
        user: {id: "00000000-0000-0000-0000-000000000099"},
    });
    useProgressMock.mockReturnValue({valuesByArticle: new Map(), isLoading: true, isError: false, isUnavailable: false});
    useExportPreviewMock.mockReset();
    useExportPreviewMock.mockReturnValue({data: undefined, isPending: false, isError: false});
    useEligibleReviewersMock.mockReturnValue({
        data: [
            {id: "00000000-0000-0000-0000-000000000099", name: "Alice"},
            {id: "00000000-0000-0000-0000-0000000000aa", name: "Bob"},
        ],
        isLoading: false,
    });
    (window as unknown as {URL: typeof URL}).URL.createObjectURL = vi.fn(
        () => "blob:mock",
    );
    (window as unknown as {URL: typeof URL}).URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
    vi.useRealTimers();
});

import {HITLExportDialog} from "./HITLExportDialog";

const PROBAST = {id: "22222222-2222-2222-2222-222222222222", name: "PROBAST"};
const QUADAS = {id: "33333333-3333-3333-3333-333333333333", name: "QUADAS-2"};

function renderDialog(
    overrides: Partial<React.ComponentProps<typeof HITLExportDialog>> = {},
) {
    const onOpenChange = vi.fn();
    const props: React.ComponentProps<typeof HITLExportDialog> = {
        open: true,
        onOpenChange,
        projectId: "11111111-1111-1111-1111-111111111111",
        projectName: "Demo Project",
        templates: [PROBAST],
        currentListIds: ["a1", "a2", "a3"],
        scope: "included",
        isManager: true,
        canAnswer: true,
        kind: "extraction",
        ...overrides,
    };
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    return {
        ...render(
            <QueryClientProvider client={client}>
                <MemoryRouter>
                    <HITLExportDialog {...props} />
                </MemoryRouter>
            </QueryClientProvider>,
        ),
        onOpenChange,
        props,
    };
}

// ---- Tests --------------------------------------------------------------

describe("HITLExportDialog", () => {
    it("sends the consensus request and triggers a blob download on sync success", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["fake xlsx"]),
            filename: "demo_charms_consensus_20260523-120000.xlsx",
        });
        const user = userEvent.setup();
        const {onOpenChange} = renderDialog();
        await user.click(screen.getByTestId("extraction-export-submit"));

        await waitFor(() => expect(startExportMock).toHaveBeenCalledTimes(1));
        const callArgs = startExportMock.mock.calls[0];
        expect(callArgs[0]).toBe("11111111-1111-1111-1111-111111111111");
        const requestArg = callArgs[1];
        expect(requestArg).toMatchObject({
            template_id: "22222222-2222-2222-2222-222222222222",
            mode: "consensus",
            scope: "included",
            article_ids: ["a1", "a2", "a3"],
            include_ai_metadata: false,
        });
        expect(requestArg).not.toHaveProperty("article_scope");
        await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
        await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    });

    it("sends the external scope to the server, which resolves it and intersects it with the list", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["fake xlsx"]),
            filename: "demo.xlsx",
        });
        const user = userEvent.setup();
        renderDialog({scope: "external", currentListIds: ["a1"]});
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalledTimes(1));
        expect(startExportMock.mock.calls[0][1]).toMatchObject({scope: "external", article_ids: ["a1"]});
    });

    it("dispatches a background job on async (202) response", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "async",
            job_id: "celery-job-id",
        });
        const user = userEvent.setup();
        renderDialog({currentListIds: Array.from({length: 60}, (_, i) => `id-${i}`)});
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(addJobMock).toHaveBeenCalledTimes(1));
        expect(addJobMock.mock.calls[0][0]).toMatchObject({
            type: "extraction-export",
            status: "pending",
            metadata: {backendJobId: "celery-job-id"},
        });
        expect(toastInfo).toHaveBeenCalled();
    });

    it("shows 'Preparing…' spinner on the submit button while the request is in flight (FR-030)", async () => {
        let resolve: (v: unknown) => void = () => {};
        startExportMock.mockImplementationOnce(
            () => new Promise((r) => (resolve = r)),
        );
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByTestId("extraction-export-submit"));
        // While the promise is pending, the button label flips.
        await waitFor(() =>
            expect(screen.getByTestId("extraction-export-submit")).toHaveTextContent(
                /Preparing/i,
            ),
        );
        // Resolve to let the component clean up.
        resolve({kind: "sync", blob: new Blob(["x"]), filename: "x.xlsx"});
    });

    it("renders an inline error banner with error.message and a Retry button (FR-031)", async () => {
        startExportMock.mockRejectedValueOnce(
            new Error("You are not allowed to do this"),
        );
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() =>
            expect(
                screen.getByText(/You are not allowed to do this/i),
            ).toBeInTheDocument(),
        );
        // Retry button replaces the Export button until cleared.
        expect(screen.getByRole("button", {name: /Try again/i})).toBeInTheDocument();
    });

    it("forwards include_ai_metadata=true when the checkbox is ticked (FR-002 §3)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Add what the AI suggested/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].include_ai_metadata).toBe(true);
    });

    it("hides the All-users option for non-managers (FR-004)", () => {
        renderDialog({isManager: false});
        const allUsers = screen.getByLabelText(/every person/i) as HTMLInputElement;
        expect(allUsers).toBeDisabled();
    });

    it("reveals the reviewer picker when Single-user is selected (US2 / FR-028)", async () => {
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/one person/i));
        await waitFor(() =>
            expect(
                screen.getByTestId("extraction-export-reviewer-picker"),
            ).toBeInTheDocument(),
        );
    });

    it("locks the reviewer picker to the current user for non-managers (FR-028)", async () => {
        const user = userEvent.setup();
        renderDialog({isManager: false});
        await user.click(screen.getByLabelText(/one person/i));
        await waitFor(() =>
            expect(
                screen.getByTestId("extraction-export-reviewer-locked"),
            ).toBeInTheDocument(),
        );
        // Combobox not rendered.
        expect(
            screen.queryByTestId("extraction-export-reviewer-picker"),
        ).not.toBeInTheDocument();
    });

    it("sends reviewer_id in the request when Single-user mode is submitted (US2)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/one person/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].mode).toBe("single_user");
        expect(startExportMock.mock.calls[0][1].reviewer_id).toBe(
            "00000000-0000-0000-0000-000000000099",
        );
    });

    it("tells a member without answers of their own only that, never that nobody gave any", async () => {
        useEligibleReviewersMock.mockReturnValue({data: [], isLoading: false});
        const user = userEvent.setup();
        renderDialog({isManager: false});
        await user.click(screen.getByLabelText(/one person/i));
        expect(screen.getByTestId("extraction-export-reviewer-empty")).toHaveTextContent(/^You have given no answers in this form/);
    });

    it("blocks Single-user export with an empty-state when no reviewer has decisions", async () => {
        useEligibleReviewersMock.mockReturnValue({data: [], isLoading: false});
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/one person/i));

        // Empty-state message replaces the picker — there is nobody to pick.
        await waitFor(() =>
            expect(
                screen.getByTestId("extraction-export-reviewer-empty"),
            ).toBeInTheDocument(),
        );
        expect(
            screen.queryByTestId("extraction-export-reviewer-picker"),
        ).not.toBeInTheDocument();
        // Export is blocked so the user cannot submit a doomed request.
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();
    });

    it("opens \"one person\" for a manager who reviewed nothing, with nobody picked", async () => {
        useEligibleReviewersMock.mockReturnValue({
            data: [{id: "someone-else", name: "Someone Else"}],
            isLoading: false,
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/one person/i));
        expect(screen.getByLabelText(/one person/i)).toBeChecked();
        expect(screen.getByRole("button", {name: /^Export$/})).toBeDisabled();
    });

    it("labels the shapes for their readers (§3)", () => {
        renderDialog();
        expect(screen.getByLabelText(/Review workbook/i)).toBeChecked();
        expect(screen.getByLabelText(/^Codebook only$/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Publication tables/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Add what the AI suggested/i)).not.toBeChecked();
    });

    it("offers anonymize in every mode and role (§3)", async () => {
        const user = userEvent.setup();
        renderDialog({isManager: false});
        expect(
            screen.getByLabelText(/Hide the names of reviewers/i),
        ).toBeInTheDocument();
        await user.click(screen.getByLabelText(/one person/i));
        expect(
            screen.getByLabelText(/Hide the names of reviewers/i),
        ).toBeInTheDocument();
    });

    it("keeps anonymize ticked and sent across a mode switch", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/every person/i));
        await user.click(screen.getByLabelText(/Hide the names of reviewers/i));
        await user.click(screen.getByLabelText("Published answers"));
        expect(screen.getByLabelText(/Hide the names of reviewers/i)).toBeChecked();
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1]).toMatchObject({
            mode: "consensus",
            anonymize_reviewer_names: true,
        });
    });

    it("forwards anonymize_reviewer_names=true when toggled (US3)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "async",
            job_id: "abc",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/every person/i));
        await user.click(screen.getByLabelText(/Hide the names of reviewers/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].anonymize_reviewer_names).toBe(
            true,
        );
        expect(startExportMock.mock.calls[0][1].mode).toBe("all_users");
    });

    // ---- §3 output shape ------------------------------------------------

    it("defaults to the complete workbook", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].shape).toBe("complete");
    });

    it("sends the picked shape in the request (§3)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Publication tables/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].shape).toBe("publication");
    });

    // ---- §4 one or several tools ----------------------------------------

    it("hides the template picker on a single-template surface (§2)", () => {
        renderDialog();
        expect(screen.queryByTestId("export-template-picker")).not.toBeInTheDocument();
    });

    it("renders the template picker above one template, active tool ticked (§2)", () => {
        renderDialog({templates: [PROBAST, QUADAS]});
        expect(screen.getByTestId("export-template-picker")).toBeInTheDocument();
        expect(screen.getByLabelText("PROBAST")).toBeChecked();
        expect(screen.getByLabelText("QUADAS-2")).not.toBeChecked();
    });

    it("issues one sequential request per selected tool (§4)", async () => {
        startExportMock.mockResolvedValue({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        const {onOpenChange} = renderDialog({templates: [PROBAST, QUADAS]});
        await user.click(screen.getByLabelText("QUADAS-2"));
        await user.click(screen.getByTestId("extraction-export-submit"));

        await waitFor(() => expect(startExportMock).toHaveBeenCalledTimes(2));
        expect(startExportMock.mock.calls[0][1].template_id).toBe(PROBAST.id);
        expect(startExportMock.mock.calls[1][1].template_id).toBe(QUADAS.id);
        await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    });

    it("names the failed tool and keeps the successful downloads (§4)", async () => {
        startExportMock
            .mockResolvedValueOnce({
                kind: "sync",
                blob: new Blob(["x"]),
                filename: "probast.xlsx",
            })
            .mockRejectedValueOnce(
                new ApiError("EMPTY_ELIGIBLE_ARTICLES", "No eligible articles.", 422),
            );
        const user = userEvent.setup();
        const {onOpenChange} = renderDialog({templates: [PROBAST, QUADAS]});
        await user.click(screen.getByLabelText("QUADAS-2"));
        await user.click(screen.getByTestId("extraction-export-submit"));

        await waitFor(() => expect(startExportMock).toHaveBeenCalledTimes(2));
        const failures = await screen.findByTestId("extraction-export-failures");
        expect(failures).toHaveTextContent(/QUADAS-2/);
        expect(failures).toHaveTextContent(/No eligible articles/);
        // The PROBAST workbook already downloaded; the dialog stays open so the
        // failure is not swallowed by the success.
        expect(toastSuccess).toHaveBeenCalled();
        expect(onOpenChange).not.toHaveBeenCalledWith(false);
    });

    it("names a rate limit as a rate limit, not 'unknown error' (§4)", async () => {
        startExportMock.mockRejectedValueOnce(
            new ApiError("UNKNOWN", "An unknown error occurred", 429),
        );
        const user = userEvent.setup();
        renderDialog({templates: [PROBAST, QUADAS]});
        await userEvent.setup();
        await user.click(screen.getByTestId("extraction-export-submit"));

        const failures = await screen.findByTestId("extraction-export-failures");
        expect(failures).toHaveTextContent(/Too many exports/i);
    });

    it("collapses the tool picker to one choice in single-user mode", async () => {
        const user = userEvent.setup();
        renderDialog({templates: [PROBAST, QUADAS]});
        await user.click(screen.getByLabelText("QUADAS-2"));
        expect(screen.getByLabelText("QUADAS-2")).toBeChecked();

        await user.click(screen.getByLabelText(/one person/i));

        // Eligibility is per template, so only one tool can be targeted at a
        // time — the extra tick is dropped rather than 422ing on submit.
        await waitFor(() =>
            expect(screen.getByLabelText("QUADAS-2")).not.toBeChecked(),
        );
        expect(screen.getByLabelText("PROBAST")).toBeChecked();
    });

    it("submits a Codebook export with zero articles (§3)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog({currentListIds: []});
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();
        await user.click(screen.getByLabelText(/^Codebook only$/i));
        expect(screen.queryByText(/no articles in this list/i)).not.toBeInTheDocument();
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1]).toMatchObject({
            shape: "dictionary",
            article_ids: [],
        });
    });

    it("names a too-large export in words, not a code", async () => {
        // Review Focus 6: the sync path surfaces ExportTooLargeError as copy.
        startExportMock.mockRejectedValueOnce(
            new ApiError(
                "EXPORT_TOO_LARGE",
                "EXPORT_TOO_LARGE: this export would write 9,000,000 cells",
                422,
            ),
        );
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByTestId("extraction-export-submit"));
        const failures = await screen.findByTestId("extraction-export-failures");
        expect(failures).toHaveTextContent(/too large for one file/i);
        expect(failures).not.toHaveTextContent(/EXPORT_TOO_LARGE/);
    });

    it("previews 'N of M reports' for the first selected tool and the current scope", () => {
        useExportPreviewMock.mockReturnValue({
            data: {
                scope: "included",
                resolved_count: 2,
                exportable_count: 1,
                omitted: [{article_id: "a2", reason: "extract"}],
            },
            isPending: false,
            isError: false,
        });
        renderDialog();
        expect(screen.getByTestId("extraction-export-preview")).toHaveTextContent(
            "Articles in this file: 1 of 2",
        );
        expect(screen.getByText("Not finished yet").parentElement).toHaveTextContent("Not finished yet 1");
        // One count, never the length of the list beside it (it said 3 here).
        expect(screen.queryByText(/3 articles/)).toBeNull();
        expect(useExportPreviewMock).toHaveBeenCalledWith(
            "11111111-1111-1111-1111-111111111111",
            expect.objectContaining({
                scope: "included",
                template_id: PROBAST.id,
                article_ids: ["a1", "a2", "a3"],
                include_omitted: true,
            }),
        );
    });

    it("counts what is left out by the worklist's own statuses", () => {
        const omitted = [["a", "no_run"], ["b", "extract"], ["c", "extract"], ["d", "extract"], ["e", "consensus"]]
            .map(([article_id, reason]) => ({article_id, reason}));
        useExportPreviewMock.mockReturnValue({
            data: {scope: "included", resolved_count: 5, exportable_count: 0, omitted},
            isPending: false,
            isError: false,
        });
        const own = (stage: string, values: unknown[] = [], finished = false) =>
            ({stage, values, finished_by_caller: finished, ready_to_compare: null});
        useProgressMock.mockReturnValue({
            // "b" was only opened: for the worklist, and here, that is not a beginning.
            valuesByArticle: new Map([
                ["b", own("extract")], ["c", own("extract", [{}])], ["d", own("extract", [{}], true)], ["e", own("consensus")],
            ]),
            isLoading: false, isError: false, isUnavailable: false,
        });
        renderDialog();
        expect(useProgressMock).toHaveBeenLastCalledWith("11111111-1111-1111-1111-111111111111", PROBAST.id, "extraction");
        const rows = [...screen.getByTestId("extraction-export-preview").querySelectorAll("li")].map((li) => li.textContent);
        expect(rows).toEqual(["To do 2", "In progress 1", "You finished 1", "In consensus 1"]);
    });

    it("names the form that the count is of, when several are exported", async () => {
        useExportPreviewMock.mockReturnValue({
            data: {scope: "included", resolved_count: 6, exportable_count: 2, omitted: []},
            isPending: false,
            isError: false,
        });
        const user = userEvent.setup();
        renderDialog({templates: [PROBAST, QUADAS]});
        await user.click(screen.getByLabelText("QUADAS-2"));
        expect(screen.getByTestId("extraction-export-preview")).toHaveTextContent("Articles in the PROBAST file: 2 of 6");
    });

    it("says that a long file is prepared in the background, and nothing when it downloads at once", async () => {
        useExportPreviewMock.mockReturnValue({
            data: {scope: "included", resolved_count: 3, exportable_count: 3, omitted: []},
            isPending: false,
            isError: false,
        });
        const user = userEvent.setup();
        renderDialog();
        expect(screen.queryByText(/prepared in the background/)).toBeNull();
        await user.click(screen.getByLabelText(/Add what the AI suggested/i));
        expect(screen.getByText(/prepared in the background/)).toBeInTheDocument();
    });

    it.each([{isError: true, isFetching: false}, {isError: false, isFetching: true}])(
        "does not block Export on the old figure of an unfinished refetch: %o", (state) => {
            useExportPreviewMock.mockReturnValue({
                data: {scope: "listed", resolved_count: 3, exportable_count: 0, omitted: []},
                isPending: false,
                ...state,
            });
            renderDialog();
            expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
        },
    );

    it("disables Export when the preview finds nothing to write, except for a Codebook", async () => {
        useExportPreviewMock.mockReturnValue({
            data: {scope: "listed", resolved_count: 3, exportable_count: 0, omitted: []},
            isPending: false,
            isError: false,
        });
        const user = userEvent.setup();
        renderDialog();
        expect(screen.getByTestId("extraction-export-submit")).toBeDisabled();

        await user.click(screen.getByLabelText(/^Codebook only$/i));
        expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
    });

    it("shows a loading line while the preview loads and an error line when it fails, never blocking Export", () => {
        useExportPreviewMock.mockReturnValue({data: undefined, isPending: true, isError: false});
        const view = renderDialog();
        expect(screen.getByText(t("scope", "previewLoading"))).toBeInTheDocument();
        useExportPreviewMock.mockReturnValue({data: undefined, isPending: false, isError: true});
        view.rerender(
            <QueryClientProvider client={new QueryClient()}>
                <HITLExportDialog {...view.props} />
            </QueryClientProvider>,
        );
        expect(screen.getByText(t("scope", "previewError"))).toBeInTheDocument();
        expect(screen.getByTestId("extraction-export-submit")).toBeEnabled();
    });

    it("has no preview for a Codebook-only export", async () => {
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/^Codebook only$/i));
        expect(useExportPreviewMock).toHaveBeenLastCalledWith(
            "11111111-1111-1111-1111-111111111111",
            null,
        );
        expect(screen.queryByTestId("extraction-export-preview")).not.toBeInTheDocument();
    });
    // ---- analysis dataset shape ----------------------------------------

    it("offers the analysis dataset shape with its description", () => {
        renderDialog();
        expect(screen.getByRole("radio", {name: "Analysis dataset"})).toBeInTheDocument();
        expect(
            screen.getByText(/ready for a meta-analysis in statistics software/),
        ).toBeInTheDocument();
    });

    it("sends shape analysis, and still previews the articles it would export", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        // Only the Codebook skips the preview; the analysis shape needs article counts.
        expect(useExportPreviewMock).toHaveBeenLastCalledWith(
            "11111111-1111-1111-1111-111111111111",
            expect.objectContaining({template_id: PROBAST.id, mode: "consensus"}),
        );
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1]).toMatchObject({
            shape: "analysis",
            mode: "consensus",
            include_ai_metadata: false,
        });
    });

    it("locks the options the analysis dataset ignores and says why", async () => {
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        expect(screen.getByRole("radio", {name: /one person/i})).toBeDisabled();
        expect(screen.getByRole("radio", {name: /every person/i})).toBeDisabled();
        expect(screen.getByLabelText(/Add what the AI suggested/i)).toBeDisabled();
        expect(screen.getByLabelText(/Hide the names/i)).toBeDisabled();
        expect(screen.getByRole("radio", {name: /Published answers/i})).toBeChecked();
        expect(screen.getByText(/always holds the published answers/)).toBeInTheDocument();
    });

    it("drops a reviewer or AI choice made before switching to the analysis dataset", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Add what the AI suggested/i));
        await user.click(screen.getByRole("radio", {name: /one person/i}));
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1]).toMatchObject({
            shape: "analysis",
            mode: "consensus",
            reviewer_id: null,
            include_ai_metadata: false,
        });
    });
});

describe("HITLExportDialog — keyboard", () => {
    function Opener() {
        const [open, setOpen] = useState(false);
        return (
            <QueryClientProvider client={new QueryClient()}>
                <button type="button" onClick={() => setOpen(true)}>Open export</button>
                <HITLExportDialog
                    open={open}
                    onOpenChange={setOpen}
                    projectId="p1"
                    projectName="Demo"
                    templates={[PROBAST]}
                    currentListIds={["a1"]}
                    scope="included"
                    isManager
                    canAnswer
                    kind="extraction"
                />
            </QueryClientProvider>
        );
    }

    it("gives the focus back to what opened it", async () => {
        const user = userEvent.setup();
        render(<Opener />);
        await user.click(screen.getByRole("button", {name: "Open export"}));
        await screen.findByRole("dialog");
        await user.keyboard("{Escape}");
        await waitFor(() => expect(screen.getByRole("button", {name: "Open export"})).toHaveFocus());
    });
});
