/**
 * A viewer adds no file, so the list offers them none. Deleting articles is manager-only on the server (RLS and the API's 403),
 * so the list shows Delete controls to managers alone and routes every delete
 * through the API, which removes the rows before their PDFs.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {render, screen, within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {toast} from "sonner";
import {ArticlesList} from "@/components/articles/ArticlesList";
import {createQueryWrapper} from "@/test/helpers/queryClientWrapper";
import {screeningKeys} from "@/lib/query-keys/screening";
import type {Article} from "@/types/article";

vi.mock("@/components/articles/ArticleScreeningChip", () => ({ArticleScreeningChip: () => null}));

vi.mock("@/integrations/supabase/client", () => ({supabase: {}}));

vi.mock("@/services/articlesService", () => ({
    fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
    fetchArticlePdfSignedUrl: vi.fn(),
}));

vi.mock("@/services/articleListService", () => ({
    deleteArticles: vi.fn(),
}));

vi.mock("@/services/externalSelectionService", () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));

vi.mock("@/hooks/useZoteroIntegration", () => ({
    useZoteroIntegration: () => ({data: {id: 'z1'}}),
}));

vi.mock("@/hooks/useProjectMemberRole", () => ({
    useProjectMemberRole: vi.fn(),
}));

vi.mock("sonner", () => ({
    toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()},
}));

import {deleteArticles} from "@/services/articleListService";
import {useProjectMemberRole} from "@/hooks/useProjectMemberRole";

const article = (id: string, title: string): Article =>
    ({id, title, project_id: "p1"}) as Article;

const articles = [article("a1", "First"), article("a2", "Second")];

function asRole(isManager: boolean, loading = false, role: "viewer" | "reviewer" = "reviewer") {
    vi.mocked(useProjectMemberRole).mockReturnValue({
        role: isManager ? "manager" : role,
        isManager,
        loading,
        reload: vi.fn(),
    });
}

function listElement(list: Article[], onArticlesChange: () => void) {
    return (
        <MemoryRouter>
            <ArticlesList
                articles={list}
                onArticleClick={vi.fn()}
                projectId="p1"
                onOpenImport={vi.fn()}
                onOpenAddArticle={vi.fn()}
                onArticlesChange={onArticlesChange}
            />
        </MemoryRouter>
    );
}

function renderList() {
    const onArticlesChange = vi.fn();
    const {queryClient, wrapper} = createQueryWrapper();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const {rerender} = render(listElement(articles, onArticlesChange), {wrapper});
    return {
        onArticlesChange,
        invalidate,
        showOnly: (list: Article[]) => rerender(listElement(list, onArticlesChange)),
    };
}

async function openRowMenu(user: ReturnType<typeof userEvent.setup>) {
    const [firstRowActions] = await screen.findAllByRole("button", {name: "Article actions"});
    await user.click(firstRowActions);
    // The menu is portalled; wait for its always-present item.
    await screen.findByRole("menuitem", {name: /Attach file/});
}

describe("ArticlesList file gate", () => {
    it("offers a reviewer to add a PDF", async () => {
        asRole(false);
        renderList();
        expect(await screen.findAllByRole("button", {name: /Add PDF/})).toHaveLength(2);
    });

    it("offers a viewer no upload, in the row or in its menu", async () => {
        asRole(false, false, "viewer");
        const user = userEvent.setup();
        renderList();
        const [actions] = await screen.findAllByRole("button", {name: "Article actions"});
        await user.click(actions);
        expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["View details"]);
        expect(screen.queryByText("Add PDF")).toBeNull();
    });
});

describe("ArticlesList delete gate", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("names the row menu items in English", async () => {
        asRole(true);
        const user = userEvent.setup();
        renderList();

        await openRowMenu(user);
        expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["View details", "Attach file", "Delete"]);
    });

    it("hides every Delete control from a non-manager", async () => {
        asRole(false);
        const user = userEvent.setup();
        renderList();

        await openRowMenu(user);
        expect(screen.queryByRole("menuitem", {name: "Delete"})).toBeNull();
        await user.keyboard("{Escape}");

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        expect(screen.getByText(/1 selected/)).toBeTruthy();
        expect(screen.queryByRole("button", {name: "Delete"})).toBeNull();
    });

    it("hides Delete controls while the role is still loading", async () => {
        asRole(false, true);
        const user = userEvent.setup();
        renderList();

        await openRowMenu(user);
        expect(screen.queryByRole("menuitem", {name: "Delete"})).toBeNull();
        await user.keyboard("{Escape}");

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        expect(screen.queryByRole("button", {name: "Delete"})).toBeNull();
    });

    it("bulk-deletes the selection through the API and reports the server's count", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 2, storage_failures: 0}});
        const user = userEvent.setup();
        const {onArticlesChange, invalidate} = renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("checkbox", {name: /Second/}));
        await user.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        await user.click(within(dialog).getByRole("button", {name: /Delete 2 article/}));

        await vi.waitFor(() => expect(onArticlesChange).toHaveBeenCalledTimes(1));
        expect(deleteArticles).toHaveBeenCalledWith("p1", {mode: "ids", ids: ["a1", "a2"]});
        expect(toast.success).toHaveBeenCalledWith("2 article(s) deleted successfully!");
        expect(screen.queryByText(/selected/)).toBeNull();
        // The deleted records leave every screening read of the project.
        expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project("p1")});
    });

    it("deletes one article from its row menu through the API", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 1, storage_failures: 0}});
        const user = userEvent.setup();
        const {onArticlesChange, invalidate} = renderList();

        await openRowMenu(user);
        await user.click(await screen.findByRole("menuitem", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        await user.click(within(dialog).getByRole("button", {name: "Delete"}));

        await vi.waitFor(() => expect(onArticlesChange).toHaveBeenCalledTimes(1));
        expect(deleteArticles).toHaveBeenCalledWith("p1", {mode: "ids", ids: ["a1"]});
        expect(toast.success).toHaveBeenCalledWith("Article deleted successfully!");
        expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project("p1")});
    });

    it("names the article in the confirmation before deleting it", async () => {
        asRole(true);
        const user = userEvent.setup();
        const {showOnly} = renderList();

        await openRowMenu(user);
        await user.click(await screen.findByRole("menuitem", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        expect(within(dialog).getByText("First")).toBeTruthy();
        // Part of the description, so a screen reader hears it with the warning.
        expect(dialog).toHaveAccessibleDescription(/First/);
        expect(within(dialog).queryByText("Second")).toBeNull();

        showOnly([article("a1", ""), articles[1]]);
        expect(within(dialog).getByText("Untitled")).toBeTruthy();
    });

    it("keeps the selection and skips the refresh when the API refuses", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({
            ok: false,
            error: {message: "Only managers can delete articles"},
        } as Awaited<ReturnType<typeof deleteArticles>>);
        const user = userEvent.setup();
        const {onArticlesChange, invalidate} = renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        await user.click(within(dialog).getByRole("button", {name: /Delete 1 article/}));

        await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        expect(onArticlesChange).not.toHaveBeenCalled();
        expect(invalidate).not.toHaveBeenCalled();
        expect(screen.getByText(/1 selected/)).toBeTruthy();
    });

    it("drops an article deleted from its row menu from the selection before a bulk delete", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 1, storage_failures: 0}});
        const user = userEvent.setup();
        renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("checkbox", {name: /Second/}));
        await openRowMenu(user);
        await user.click(await screen.findByRole("menuitem", {name: "Delete"}));
        const rowDialog = await screen.findByRole("alertdialog");
        await user.click(within(rowDialog).getByRole("button", {name: "Delete"}));
        await vi.waitFor(() => expect(screen.getByText(/1 selected/)).toBeTruthy());
        expect(deleteArticles).toHaveBeenLastCalledWith("p1", {mode: "ids", ids: ["a1"]});

        await user.click(screen.getByRole("button", {name: "Delete"}));
        const bulkDialog = await screen.findByRole("alertdialog");
        await user.click(within(bulkDialog).getByRole("button", {name: /Delete 1 article/}));

        await vi.waitFor(() => expect(deleteArticles).toHaveBeenCalledTimes(2));
        expect(deleteArticles).toHaveBeenLastCalledWith("p1", {mode: "ids", ids: ["a2"]});
    });

    it("sends only the selected articles still in the list when the list shrinks", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 1, storage_failures: 0}});
        const user = userEvent.setup();
        const {showOnly} = renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("checkbox", {name: /Second/}));
        showOnly([articles[1]]);
        await user.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        await user.click(within(dialog).getByRole("button", {name: /Delete 1 article/}));

        await vi.waitFor(() => expect(deleteArticles).toHaveBeenCalledTimes(1));
        expect(deleteArticles).toHaveBeenCalledWith("p1", {mode: "ids", ids: ["a2"]});
    });

    it("says what goes with the articles, and how many they are", async () => {
        asRole(true);
        const user = userEvent.setup();
        renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("checkbox", {name: /Second/}));
        await user.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog", {name: "Delete 2 articles?"});
        for (const lost of [/PDF files/, /screening answers/, /extracted data/, /quality assessments/, /cannot be undone/]) {
            expect(dialog).toHaveAccessibleDescription(lost);
        }
    });

    it("gives the focus back to what opened the dialog when nothing is deleted", async () => {
        asRole(true);
        const user = userEvent.setup();
        renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("button", {name: "Delete"}));
        await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", {name: "Cancel"}));
        await vi.waitFor(() => expect(screen.getByRole("button", {name: "Delete"})).toHaveFocus());

        await openRowMenu(user);
        await user.click(await screen.findByRole("menuitem", {name: "Delete"}));
        await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", {name: "Cancel"}));
        await vi.waitFor(() => expect(screen.getAllByRole("button", {name: "Article actions"})[0]).toHaveFocus());
    });

    it("moves the focus to the list once the articles are deleted", async () => {
        asRole(true);
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 1, storage_failures: 0}});
        const user = userEvent.setup();
        const {onArticlesChange} = renderList();

        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("button", {name: "Delete"}));
        await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", {name: "Delete 1 article"}));
        await vi.waitFor(() => expect(onArticlesChange).toHaveBeenCalled());
        expect(screen.getByRole("region", {name: "Article list"})).toHaveFocus();
    });
});
