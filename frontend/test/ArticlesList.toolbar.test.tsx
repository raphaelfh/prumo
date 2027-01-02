/**
 * The Articles toolbar owns import / export / add.
 *
 * These actions used to live in a separate sticky bar above the list, whose
 * label duplicated the app header. They now sit on the search row, so this
 * covers what that move has to preserve: the three actions exist, they are
 * wired to the parent callbacks, and export stays disabled while there is
 * nothing to export.
 */

import {afterEach, describe, expect, it, vi} from "vitest";
import {render, screen, within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {ArticlesList} from "@/components/articles/ArticlesList";
import {createQueryWrapper} from "@/test/helpers/queryClientWrapper";
import type {Article} from "@/types/article";
import {fetchArticleIdsWithMainFile, fetchArticlePdfSignedUrl} from "@/services/articlesService";

// The component tree reaches `@/integrations/supabase/client`, which builds a
// real client at module scope. CI has no env for it, so the import throws there
// and only there — stub it up front.
vi.mock("@/components/articles/ArticleScreeningChip", () => ({ArticleScreeningChip: () => null}));

vi.mock("@/integrations/supabase/client", () => ({supabase: {}}));

vi.mock("@/services/articlesService", () => ({
    fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
    fetchArticlePdfSignedUrl: vi.fn(),
}));

vi.mock("@/services/externalSelectionService", () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));

vi.mock("@/services/screeningService", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    fetchRecordSources: vi.fn(async () => ({
        ok: true,
        data: {sources: [{source: "embase", label: null, article_ids: ["named"]}]},
    })),
}));

vi.mock("@/hooks/useZoteroIntegration", () => ({
    useZoteroIntegration: () => ({data: {id: 'z1'}}),
}));

// The real hook reads project_members through Supabase.
vi.mock("@/hooks/useProjectMemberRole", () => ({
    useProjectMemberRole: () => ({role: "reviewer", isManager: false, loading: false}),
}));

vi.mock("@/components/articles/ArticlesExportDialog", () => ({
    ArticlesExportDialog: ({open}: {open: boolean}) =>
        open ? <div data-testid="export-dialog"/> : null,
}));

const article = (id: string, title: string): Article =>
    ({id, title, project_id: "p1"}) as Article;

function renderList(articles: Article[]) {
    const handlers = {
        onOpenImport: vi.fn(),
        onOpenAddArticle: vi.fn(),
        onArticlesChange: vi.fn(),
        onArticleClick: vi.fn(),
    };
    render(
        <MemoryRouter>
            <ArticlesList removedDuplicateIds={[]}
                articles={articles}
                projectId="p1"
                {...handlers}
            />
        </MemoryRouter>,
        {wrapper: createQueryWrapper().wrapper},
    );
    return handlers;
}

describe("ArticlesList toolbar", () => {
    it("opens the article editor from the toolbar add action", async () => {
        const handlers = renderList([article("a1", "First")]);

        await userEvent.click(screen.getByRole("button", {name: "Add article"}));

        expect(handlers.onOpenAddArticle).toHaveBeenCalledTimes(1);
    });

    it("offers every import method behind the toolbar import action", async () => {
        const handlers = renderList([article("a1", "First")]);

        await userEvent.click(screen.getByRole("button", {name: "Import"}));
        await userEvent.click(await screen.findByRole("menuitem", {name: "File from a reference manager"}));
        expect(handlers.onOpenImport).toHaveBeenLastCalledWith("ris");

        await userEvent.click(screen.getByRole("button", {name: "Import"}));
        await userEvent.click(await screen.findByRole("menuitem", {name: "Zotero library"}));
        expect(handlers.onOpenImport).toHaveBeenLastCalledWith("zotero");

        await userEvent.click(screen.getByRole("button", {name: "Import"}));
        await userEvent.click(await screen.findByRole("menuitem", {name: "PubMed file or IDs"}));
        expect(handlers.onOpenImport).toHaveBeenLastCalledWith("pubmed");
    });

    it("keeps export disabled while there is nothing to export", () => {
        renderList([]);
        expect(screen.getByRole("button", {name: "Export"})).toBeDisabled();
    });

    it("exports the current list", async () => {
        renderList([article("a1", "First")]);

        const exportButton = screen.getByRole("button", {name: "Export"});
        expect(exportButton).toBeEnabled();
        await userEvent.click(exportButton);

        expect(await screen.findByTestId("export-dialog")).toBeInTheDocument();
    });
});

describe("ArticlesList filter", () => {
    it("opened again has no list of options open, though the F key closed it over one", async () => {
        const user = userEvent.setup();
        renderList([article("a1", "First")]);
        await user.click(screen.getByRole("button", {name: "Filter"}));
        const source = async () => within(await screen.findByRole("dialog")).findByLabelText("Source");
        await user.click(await source());
        await user.type(await screen.findByRole("searchbox", {name: "Search options"}), "man");
        screen.getAllByRole("checkbox", {name: /manual/i})[0].focus();
        await user.keyboard("f");
        await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        await user.click(screen.getByRole("button", {name: "Filter"}));
        expect(await source()).toBeInTheDocument();
        expect(screen.queryByRole("searchbox", {name: "Search options"})).toBeNull();
    });
});

describe("ArticlesList title cell", () => {
    it("opens the article from the keyboard through a button named by its title", async () => {
        const user = userEvent.setup();
        const handlers = renderList([article("a1", "First")]);

        const title = screen.getByRole("button", {name: "First"});
        // The cell keeps its name (the E2E flow finds the row's cell by it), and
        // the control holds only the title — no nested interactive element.
        expect(title.closest("td")).toHaveAccessibleName("First");
        expect(title.querySelector("button, input, a")).toBeNull();

        title.focus();
        await user.keyboard("{Enter}");

        expect(handlers.onArticleClick).toHaveBeenCalledWith("a1");
    });
});

describe("ArticlesList column resize", () => {
    it("resizes a column from the keyboard through a separator named by its column", async () => {
        const user = userEvent.setup();
        renderList([article("a1", "First")]);

        const handle = screen.getByRole("separator", {name: "Resize Title column"});
        const before = Number(handle.getAttribute("aria-valuenow"));

        handle.focus();
        await user.keyboard("{ArrowRight}");

        expect(handle).toHaveAttribute("aria-valuenow", String(before + 16));
    });
});

describe("ArticlesList PDF chip", () => {
    it("opens the main PDF from the keyboard", async () => {
        const user = userEvent.setup();
        const open = vi.spyOn(window, "open").mockImplementation(() => null);
        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValue({ok: true, data: ["a1"]});
        vi.mocked(fetchArticlePdfSignedUrl).mockResolvedValue({ok: true, data: "https://example.test/a1.pdf"});
        renderList([article("a1", "First")]);

        // Named by its visible text; the "Open PDF" tooltip adds the action.
        const chip = await screen.findByRole("button", {name: "PDF"});
        chip.focus();
        await user.keyboard("{Enter}");

        await vi.waitFor(() => expect(open).toHaveBeenCalledWith("https://example.test/a1.pdf", "_blank"));
        open.mockRestore();
    });
});

describe("ArticlesList source of a register study", () => {
    const study = {...article("a1", "Trial"), ingestion_source: "clinicaltrials"} as Article;
    const matchMedia = window.matchMedia;
    afterEach(() => {
        window.matchMedia = matchMedia;
        localStorage.clear();
    });

    it("offers it in the Source filter and names it in the row", async () => {
        const user = userEvent.setup();
        localStorage.setItem("articles-list-visible-columns-v3", JSON.stringify({source: true}));
        renderList([study, article("a2", "Other")]);

        const table = screen.getByRole("table");
        // The register writes its name in mixed letters: no style may turn it into capitals.
        expect(within(table).getByText("ClinicalTrials.gov")).not.toHaveClass("uppercase");
        expect(within(table).queryByText("clinicaltrials")).toBeNull();

        await user.click(screen.getByRole("button", {name: "Filter"}));
        await user.click(screen.getByLabelText("Source"));
        await user.click(screen.getByRole("checkbox", {name: "ClinicalTrials.gov"}));
        expect(screen.queryByRole("button", {name: "Other", hidden: true})).toBeNull();
        expect(screen.getByRole("button", {name: "Trial", hidden: true})).toBeInTheDocument();
    });

    it("names a file by the source it was given, and filters by the same words", async () => {
        const user = userEvent.setup();
        localStorage.setItem("articles-list-visible-columns-v3", JSON.stringify({source: true}));
        renderList([
            {...article("named", "Named"), ingestion_source: "RIS"} as Article,
            {...article("plain", "Plain"), ingestion_source: "RIS"} as Article,
        ]);

        const table = within(screen.getByRole("table"));
        expect(await table.findByText("Embase")).toBeInTheDocument();
        expect(table.getByText("Source not recorded")).toBeInTheDocument();

        await user.click(screen.getByRole("button", {name: "Filter"}));
        await user.click(screen.getByLabelText("Source"));
        expect(screen.queryByRole("checkbox", {name: "PubMed"})).toBeNull();
        await user.click(screen.getByRole("checkbox", {name: "Source not recorded"}));
        expect(screen.queryByRole("button", {name: "Named", hidden: true})).toBeNull();
        expect(screen.getByRole("button", {name: "Plain", hidden: true})).toBeInTheDocument();
    });

    it("names it on the card", () => {
        window.matchMedia = (query) => ({...matchMedia(query), matches: query.includes("max-width")});
        renderList([study]);

        expect(screen.queryByRole("table")).toBeNull();
        expect(screen.getByText("ClinicalTrials.gov")).not.toHaveClass("uppercase");
        expect(screen.queryByText("clinicaltrials")).toBeNull();
    });
});
