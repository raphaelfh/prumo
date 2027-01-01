/**
 * The title cell and the PDF chip are click targets with no ARIA role and
 * no `<label>`/`<summary>` wrapper (see task-10 fix round 1): after their
 * `cursor-pointer` utility was deleted, the base-layer arrow-cursor rule
 * (`[role="button"], …, label, summary { cursor: default }`) does not match
 * either, so they fell through to the text I-beam. Both are now native
 * `<button>` elements — this guards that they keep working as real controls
 * (named, clickable, keyboard-reachable) rather than plain divs again.
 */

import {describe, expect, it, vi} from "vitest";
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

vi.mock("@/services/externalSelectionService", () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));

vi.mock("@/hooks/useZoteroIntegration", () => ({
    useZoteroIntegration: () => ({data: {id: 'z1'}}),
}));

// The real hook reads project_members through Supabase.
vi.mock("@/hooks/useProjectMemberRole", () => ({
    useProjectMemberRole: () => ({role: "reviewer", isManager: false, loading: false}),
}));

import {ARTICLES_DATA_COLUMN_DEFS} from "@/lib/articlesListDisplay";
import {fetchArticleIdsWithMainFile, fetchArticlePdfSignedUrl} from "@/services/articlesService";

const article = (id: string, title: string): Article =>
    ({id, title, project_id: "p1"}) as Article;

function renderList(articles: Article[], onArticleClick = vi.fn()) {
    render(
        <MemoryRouter>
            <ArticlesList removedDuplicateIds={[]}
                articles={articles}
                onArticleClick={onArticleClick}
                projectId="p1"
                onOpenImport={vi.fn()}
                onOpenAddArticle={vi.fn()}
                onArticlesChange={vi.fn()}
            />
        </MemoryRouter>,
        {wrapper: createQueryWrapper().wrapper},
    );
    return {onArticleClick};
}

describe("ArticlesList row controls", () => {
    it("renders the title as a button named by the article title, and clicking it calls onArticleClick", async () => {
        const user = userEvent.setup();
        const {onArticleClick} = renderList([article("a1", "First article")]);

        const titleButton = await screen.findByRole("button", {name: "First article"});
        await user.click(titleButton);

        expect(onArticleClick).toHaveBeenCalledWith("a1");
    });

    it("renders the PDF chip as a button", async () => {
        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValueOnce({ok: true, data: ["a1"]});
        vi.mocked(fetchArticlePdfSignedUrl).mockResolvedValueOnce({ok: true, data: "https://example.test/a1.pdf"});
        const user = userEvent.setup();
        const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

        renderList([article("a1", "First article")]);

        const pdfButton = await screen.findByRole("button", {name: "PDF"});
        await user.click(pdfButton);

        expect(openSpy).toHaveBeenCalledWith("https://example.test/a1.pdf", "_blank");
        openSpy.mockRestore();
    });
});

describe("ArticlesList keywords", () => {
    it("keeps a long keyword on one line, with its full text on hover and in the page", async () => {
        const keyword = "Procedimentos Cirúrgicos Minimamente Invasivos/métodos";
        localStorage.setItem("articles-list-visible-columns-v3", JSON.stringify({keywords: true}));
        renderList([{...article("a1", "First article"), keywords: [keyword, "Two", "Three"]} as Article]);

        const text = await screen.findByText(keyword);
        expect(text).toHaveClass("truncate");
        expect(text).toHaveAttribute("title", keyword);
        // The chip can shrink to its cell and the count beside it does not wrap below.
        expect(text.parentElement).toHaveClass("min-w-0");
        expect(screen.getByText("+2")).toHaveClass("shrink-0");
        expect(screen.getByText("+2").parentElement).not.toHaveClass("flex-wrap");
        // Else the text on one line would widen the column.
        expect(screen.getByText("+2").parentElement).toHaveClass("contain-inline-size");
        localStorage.clear();
    });
});

describe("ArticlesList column breakpoints", () => {
    it("hides each column's header and cells from the same width", async () => {
        const visible = ["pdf", "source", "authors", "journal", "year", "screening", "keywords", "doi", "abstract",
            ...ARTICLES_DATA_COLUMN_DEFS.map((d) => d.id)];
        localStorage.setItem("articles-list-visible-columns-v3", JSON.stringify(Object.fromEntries(visible.map((k) => [k, true]))));
        renderList([article("a1", "First article")]);
        await screen.findByRole("button", {name: "First article"});

        const shownFrom = (cell: Element) => cell.className.match(/hidden (md|lg):table-cell/)?.[1] ?? "always";
        const [header, row] = screen.getAllByRole("row");
        const headers = [...header.children].map(shownFrom);
        expect([...row.children].map(shownFrom)).toEqual(headers);
        expect(headers).toContain("md");
        expect(headers).toContain("lg");
        localStorage.clear();
    });
});
