/**
 * "Mark as externally selected" lives in the selection bar and is a manager
 * action: the server refuses a non-manager's write, so a reviewer never sees it.
 */
import {beforeEach, describe, expect, it, vi} from "vitest";
import {render, screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {ArticlesList} from "@/components/articles/ArticlesList";
import {createQueryWrapper} from "@/test/helpers/queryClientWrapper";
import type {Article} from "@/types/article";

vi.mock("@/components/articles/ArticleScreeningChip", () => ({ArticleScreeningChip: () => null}));

vi.mock("@/integrations/supabase/client", () => ({supabase: {}}));

vi.mock("@/services/articlesService", () => ({
    fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
    fetchArticlePdfSignedUrl: vi.fn(),
}));

vi.mock("@/services/externalSelectionService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/services/externalSelectionService")>()),
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
    previewExternalSelection: vi.fn(),
    putExternalSelection: vi.fn(),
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

import {previewExternalSelection} from "@/services/externalSelectionService";
import {useProjectMemberRole} from "@/hooks/useProjectMemberRole";

const article = (id: string, title: string): Article =>
    ({id, title, project_id: "p1"}) as Article;

const articles = [article("a1", "First"), article("a2", "Second")];

function asRole(isManager: boolean) {
    vi.mocked(useProjectMemberRole).mockReturnValue({
        role: isManager ? "manager" : "reviewer",
        isManager,
        loading: false,
        reload: vi.fn(),
    });
}

function renderList() {
    render(
        <MemoryRouter>
            <ArticlesList removedDuplicateIds={[]}
                articles={articles}
                onArticleClick={vi.fn()}
                projectId="p1"
                onOpenImport={vi.fn()}
                onOpenAddArticle={vi.fn()}
                onArticlesChange={vi.fn()}
            />
        </MemoryRouter>,
        {wrapper: createQueryWrapper().wrapper},
    );
}

const MARK = {name: "Mark as externally selected"};

describe("ArticlesList external selection action", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("offers it to a manager with a selection", async () => {
        asRole(true);
        const user = userEvent.setup();
        renderList();
        await user.click(screen.getByRole("checkbox", {name: /First/}));
        expect(screen.getByRole("button", MARK)).toBeInTheDocument();
    });

    it("hides it from a reviewer", async () => {
        asRole(false);
        const user = userEvent.setup();
        renderList();
        await user.click(screen.getByRole("checkbox", {name: /First/}));
        expect(screen.getByText(/1 selected/)).toBeTruthy();
        expect(screen.queryByRole("button", MARK)).not.toBeInTheDocument();
    });

    it("hides it while nothing is selected", () => {
        asRole(true);
        renderList();
        expect(screen.queryByRole("button", MARK)).not.toBeInTheDocument();
    });

    it("opens the preview for exactly the selected reports", async () => {
        asRole(true);
        vi.mocked(previewExternalSelection).mockReturnValue(new Promise<never>(() => {}));
        const user = userEvent.setup();
        renderList();
        await user.click(screen.getByRole("checkbox", {name: /First/}));
        await user.click(screen.getByRole("checkbox", {name: /Second/}));
        await user.click(screen.getByRole("button", MARK));
        expect(await screen.findByRole("dialog")).toBeInTheDocument();
        expect(previewExternalSelection).toHaveBeenCalledWith("p1", ["a1", "a2"]);
    });
});
