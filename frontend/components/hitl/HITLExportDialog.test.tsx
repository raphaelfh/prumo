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

import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {render, screen, waitFor} from "@testing-library/react";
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

vi.mock("@/hooks/extraction/useExportPreview", () => ({
    useExportPreview: (...args: unknown[]) => useExportPreviewMock(...args),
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
        fieldCount: 42,
        ...overrides,
    };
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    return {
        ...render(
            <QueryClientProvider client={client}>
                <HITLExportDialog {...props} />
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

    it("shows 'Generating…' spinner on the submit button while the request is in flight (FR-030)", async () => {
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
                /Generating/i,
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
        expect(screen.getByRole("button", {name: /Retry/i})).toBeInTheDocument();
    });

    it("forwards include_ai_metadata=true when the checkbox is ticked (FR-002 §3)", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Include AI detail/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].include_ai_metadata).toBe(true);
    });

    it("hides the All-users option for non-managers (FR-004)", () => {
        renderDialog({isManager: false});
        const allUsers = screen.getByLabelText(/All users/i) as HTMLInputElement;
        expect(allUsers).toBeDisabled();
    });

    it("reveals the reviewer picker when Single-user is selected (US2 / FR-028)", async () => {
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Single user/i));
        await waitFor(() =>
            expect(
                screen.getByTestId("extraction-export-reviewer-picker"),
            ).toBeInTheDocument(),
        );
    });

    it("locks the reviewer picker to the current user for non-managers (FR-028)", async () => {
        const user = userEvent.setup();
        renderDialog({isManager: false});
        await user.click(screen.getByLabelText(/Single user/i));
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
        await user.click(screen.getByLabelText(/Single user/i));
        await user.click(screen.getByTestId("extraction-export-submit"));
        await waitFor(() => expect(startExportMock).toHaveBeenCalled());
        expect(startExportMock.mock.calls[0][1].mode).toBe("single_user");
        expect(startExportMock.mock.calls[0][1].reviewer_id).toBe(
            "00000000-0000-0000-0000-000000000099",
        );
    });

    it("blocks Single-user export with an empty-state when no reviewer has decisions", async () => {
        useEligibleReviewersMock.mockReturnValue({data: [], isLoading: false});
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Single user/i));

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

    it("opens Single-user for a manager who reviewed nothing, with no reviewer picked", async () => {
        useEligibleReviewersMock.mockReturnValue({
            data: [{id: "someone-else", name: "Someone Else"}],
            isLoading: false,
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Single user/i));
        expect(screen.getByLabelText(/Single user/i)).toBeChecked();
        expect(screen.getByRole("button", {name: /^Export$/})).toBeDisabled();
    });

    it("labels the shapes for their readers (§3)", () => {
        renderDialog();
        expect(screen.getByLabelText(/Review workbook/i)).toBeChecked();
        expect(screen.getByLabelText(/^Codebook$/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Publication tables/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Include AI detail/i)).not.toBeChecked();
    });

    it("offers anonymize in every mode and role (§3)", async () => {
        const user = userEvent.setup();
        renderDialog({isManager: false});
        expect(
            screen.getByLabelText(/Anonymize reviewer names/i),
        ).toBeInTheDocument();
        await user.click(screen.getByLabelText(/Single user/i));
        expect(
            screen.getByLabelText(/Anonymize reviewer names/i),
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
        await user.click(screen.getByLabelText(/All users/i));
        await user.click(screen.getByLabelText(/Anonymize reviewer names/i));
        await user.click(screen.getByLabelText("Consensus"));
        expect(screen.getByLabelText(/Anonymize reviewer names/i)).toBeChecked();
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
        await user.click(screen.getByLabelText(/All users/i));
        await user.click(screen.getByLabelText(/Anonymize reviewer names/i));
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

        await user.click(screen.getByLabelText(/Single user/i));

        // Eligibility is per template, so only one tool can be targeted at a
        // time — the extra tick is dropped rather than 422ing on submit.
        await waitFor(() =>
            expect(screen.getByLabelText("QUADAS-2")).not.toBeChecked(),
        );
        expect(screen.getByLabelText("PROBAST")).toBeChecked();
    });

    it("does not promise an article count for a dictionary-only export", async () => {
        const user = userEvent.setup();
        renderDialog();
        // Review workbook: the count is the right thing to promise.
        expect(screen.getByTestId("extraction-export-preview")).toHaveTextContent(
            /3 articles/,
        );

        await user.click(screen.getByLabelText(/^Codebook$/i));

        // That workbook carries no article data at all, so a count describes
        // the wrong thing.
        const preview = screen.getByTestId("extraction-export-preview");
        expect(preview).not.toHaveTextContent(/3 articles/);
        expect(preview).toHaveTextContent(/codebook/i);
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
        await user.click(screen.getByLabelText(/^Codebook$/i));
        expect(screen.queryByText(/No articles in scope/i)).not.toBeInTheDocument();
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
        expect(screen.getByTestId("extraction-export-scope-preview")).toHaveTextContent(
            t("scope", "previewLine").replace("{{m}}", "1").replace("{{n}}", "2"),
        );
        expect(screen.getByText(t("scope", "reasonExtract"))).toBeInTheDocument();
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

        await user.click(screen.getByLabelText(/^Codebook$/i));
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
        await user.click(screen.getByLabelText(/^Codebook$/i));
        expect(useExportPreviewMock).toHaveBeenLastCalledWith(
            "11111111-1111-1111-1111-111111111111",
            null,
        );
        expect(screen.queryByTestId("extraction-export-scope-preview")).not.toBeInTheDocument();
    });
    // ---- analysis dataset shape ----------------------------------------

    it("offers the analysis dataset shape with its description", () => {
        renderDialog();
        expect(screen.getByRole("radio", {name: "Analysis dataset"})).toBeInTheDocument();
        expect(
            screen.getByText(/Tidy rows of published values mapped to analysis roles/),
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

    it("hides the 'articles x fields' preview line for the analysis dataset", async () => {
        const user = userEvent.setup();
        renderDialog();
        expect(screen.getByTestId("extraction-export-preview")).toBeInTheDocument();
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        expect(screen.queryByTestId("extraction-export-preview")).not.toBeInTheDocument();
    });

    it("locks the options the analysis dataset ignores and says why", async () => {
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByRole("radio", {name: "Analysis dataset"}));
        expect(screen.getByRole("radio", {name: /Single user/i})).toBeDisabled();
        expect(screen.getByRole("radio", {name: /All users/i})).toBeDisabled();
        expect(screen.getByLabelText(/Include AI detail/i)).toBeDisabled();
        expect(screen.getByLabelText(/Anonymize/i)).toBeDisabled();
        expect(screen.getByRole("radio", {name: /Consensus/i})).toBeChecked();
        expect(screen.getByText(/uses consensus values from finalized reports only/)).toBeInTheDocument();
    });

    it("drops a reviewer or AI choice made before switching to the analysis dataset", async () => {
        startExportMock.mockResolvedValueOnce({
            kind: "sync",
            blob: new Blob(["x"]),
            filename: "x.xlsx",
        });
        const user = userEvent.setup();
        renderDialog();
        await user.click(screen.getByLabelText(/Include AI detail/i));
        await user.click(screen.getByRole("radio", {name: /Single user/i}));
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
