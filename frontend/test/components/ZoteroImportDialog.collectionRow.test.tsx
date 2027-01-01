/**
 * A Zotero collection row used to be a <button> wrapping a Radix <Checkbox>
 * (itself a <button role="checkbox">): invalid nested interactive content,
 * two tab stops per row and a React DOM-nesting warning. The row is now one
 * control whose selected state is exposed through aria-pressed.
 */

import {afterEach, describe, expect, it, vi} from "vitest";
import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter, useLocation} from "react-router";
import {ZoteroImportDialog} from "@/components/articles/ZoteroImportDialog";
import type {ZoteroCollection} from "@/types/zotero";

const collections = [
    {key: "c1", data: {name: "Trials"}, meta: {numItems: 3}},
    {key: "c2", data: {name: "Reviews"}, meta: {numItems: 1}},
] as unknown as ZoteroCollection[];

// Stable references: the dialog lists collections in an effect keyed on them.
const hookValue = {
    collections,
    collectionsRead: "done" as "reading" | "failed" | "done",
    importing: false,
    progress: null,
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

function rowFor(name: string): HTMLElement {
    return screen.getByText(name).closest("button") as HTMLElement;
}

describe("ZoteroImportDialog collection rows", () => {
    it("renders each row as exactly one interactive control", () => {
        render(<ZoteroImportDialog open onOpenChange={vi.fn()} projectId="p1"/>, {wrapper: MemoryRouter});

        const row = rowFor("Trials");
        expect(row).not.toBeNull();
        expect(row.querySelector("button, [role='checkbox'], input")).toBeNull();
        expect(document.querySelector("button button")).toBeNull();
    });

    it("clicking a row selects it and moves the selection off the previous row", async () => {
        const user = userEvent.setup();
        render(<ZoteroImportDialog open onOpenChange={vi.fn()} projectId="p1"/>, {wrapper: MemoryRouter});

        expect(rowFor("Trials")).toHaveAttribute("aria-pressed", "false");

        await user.click(rowFor("Trials"));
        expect(rowFor("Trials")).toHaveAttribute("aria-pressed", "true");
        expect(rowFor("Reviews")).toHaveAttribute("aria-pressed", "false");

        await user.click(rowFor("Reviews"));
        expect(rowFor("Trials")).toHaveAttribute("aria-pressed", "false");
        expect(rowFor("Reviews")).toHaveAttribute("aria-pressed", "true");
    });
});

describe("ZoteroImportDialog without collections", () => {
    afterEach(() => {
        hookValue.collections = collections;
        hookValue.collectionsRead = "done";
    });

    function Opened() {
        const {pathname, search, state} = useLocation();
        return pathname === "/settings" ? <output>{search} {JSON.stringify(state)}</output> : <ZoteroImportDialog open onOpenChange={vi.fn()} projectId="p1"/>;
    }
    const renderFrom = () =>
        render(
            <MemoryRouter initialEntries={["/projects/p1?tab=articles"]}>
                <Opened/>
            </MemoryRouter>,
        );

    it("says that the list could not be read, never that there is none, and leads to the connection", async () => {
        hookValue.collections = [];
        hookValue.collectionsRead = "failed";
        const user = userEvent.setup();
        renderFrom();
        expect(screen.getByRole("alert")).toHaveTextContent("prumo could not read your Zotero collections.");
        expect(screen.queryByText(/has no collections/)).toBeNull();
        await waitFor(() => expect(hookValue.listCollections).toHaveBeenCalled());
        hookValue.listCollections.mockClear();
        await user.click(screen.getByRole("button", {name: "Try again"}));
        expect(hookValue.listCollections).toHaveBeenCalledOnce();
        await user.click(screen.getByRole("link", {name: "Check your Zotero connection"}));
        expect(screen.getByRole("status")).toHaveTextContent(
            '?tab=integrations {"returnTo":"/projects/p1?tab=articles","toDo":"zoteroImport"}',
        );
    });

    it("says what to do with a library without collections", () => {
        hookValue.collections = [];
        renderFrom();
        expect(screen.getByText(/Your Zotero library has no collections/)).toBeInTheDocument();
        expect(screen.getByRole("button", {name: "Try again"})).toBeInTheDocument();
        expect(screen.queryByRole("link", {name: "Check your Zotero connection"})).toBeNull();
    });
});
