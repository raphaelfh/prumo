/**
 * Step 3 of the Zotero dialog says when the collection was cut, whatever the
 * outcome, and a partial import still refreshes the article lists.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {ZoteroImportDialog} from "@/components/articles/ZoteroImportDialog";
import type {ImportProgress, ImportResult, ZoteroCollection} from "@/types/zotero";

const CUT = "Only the first 1,000 items were read.";

const collections = [
    {key: "c1", data: {name: "Trials"}, meta: {numItems: 3}},
] as unknown as ZoteroCollection[];

// Stable references: the dialog lists collections in an effect keyed on them.
const hookValue = {
    collections,
    collectionsRead: "done",
    importing: false,
    progress: null as ImportProgress | null,
    currentJobId: null,
    listCollections: vi.fn(),
    startImport: vi.fn(),
    cancelImport: vi.fn(),
    resetProgress: vi.fn(),
};

vi.mock("@/hooks/useZoteroImport", () => ({useZoteroImport: () => hookValue}));
vi.mock("@/stores/useBackgroundJobs", () => ({
    useBackgroundJobs: () => ({addJob: vi.fn(), updateJob: vi.fn()}),
}));
vi.mock("@/contexts/ProjectContext", () => ({useProject: () => ({project: null})}));

const noCounts = {imported: 0, updated: 0, skipped: 0, errors: 0, removedAtSource: 0, reactivated: 0};

function progressAt(phase: ImportProgress["phase"], truncatedAt?: number): ImportProgress {
    return {phase, current: 0, total: 0, message: "status line", stats: noCounts, truncatedAt};
}

async function startImport(onImportComplete = vi.fn()) {
    const user = userEvent.setup();
    render(
        <ZoteroImportDialog open onOpenChange={vi.fn()} projectId="p1" onImportComplete={onImportComplete}/>,
        {wrapper: MemoryRouter},
    );
    await user.click(screen.getByText("Trials"));
    await user.click(screen.getByRole("button", {name: /next/i}));
    await user.click(screen.getByRole("button", {name: /start import/i}));
    return onImportComplete;
}

beforeEach(() => {
    hookValue.progress = null;
    hookValue.startImport.mockReset();
});

describe("ZoteroImportDialog cut notice", () => {
    it("shows the cut next to the success message", async () => {
        hookValue.progress = progressAt("complete", 1000);
        await startImport();

        expect(screen.getByText("Import completed successfully!")).toBeInTheDocument();
        expect(screen.getByText(CUT, {exact: false})).toBeInTheDocument();
    });

    it("says nothing about a cut when the collection was read whole", async () => {
        hookValue.progress = progressAt("complete");
        await startImport();

        expect(screen.getByText("Import completed successfully!")).toBeInTheDocument();
        expect(screen.queryByText(CUT, {exact: false})).not.toBeInTheDocument();
    });

    it("shows the cut of a run that also failed", async () => {
        hookValue.progress = progressAt("error", 1000);
        await startImport();

        expect(screen.getByText(CUT, {exact: false})).toBeInTheDocument();
    });
});

describe("ZoteroImportDialog ended run", () => {
    it("shows the failure once, in the alert", async () => {
        hookValue.progress = progressAt("error");
        await startImport();

        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent("status line");
        // Outside the part that scrolls, next to the buttons.
        expect(alert.parentElement).toBe(screen.getByRole("dialog"));
        expect(screen.getAllByText("status line")).toHaveLength(1);
    });

    it.each(["complete", "error"] as const)("no longer says it is importing: %s", async (phase) => {
        hookValue.progress = progressAt(phase);
        await startImport();

        expect(screen.queryByText("Importing articles…")).not.toBeInTheDocument();
        expect(screen.getByText("Import finished")).toBeInTheDocument();
    });

    it("says it is importing while it runs", async () => {
        hookValue.progress = progressAt("processing");
        await startImport();

        expect(screen.getByText("Importing articles…")).toBeInTheDocument();
        expect(screen.getByText("status line")).toBeInTheDocument();
    });
});

describe("ZoteroImportDialog refresh", () => {
    function partial(stats: Partial<ImportResult["stats"]>): ImportResult {
        return {success: false, stats: {...noCounts, ...stats}, errors: [], duration: 1};
    }

    it.each(["imported", "updated", "reactivated", "removedAtSource"] as const)(
        "a partial import refreshes the lists: %s",
        async (count) => {
            hookValue.startImport.mockResolvedValue(partial({[count]: 100}));

            expect(await startImport()).toHaveBeenCalledTimes(1);
        },
    );

    it("does not refresh when nothing changed", async () => {
        hookValue.startImport.mockResolvedValue(partial({skipped: 3, errors: 2}));

        expect(await startImport()).not.toHaveBeenCalled();
    });
});
