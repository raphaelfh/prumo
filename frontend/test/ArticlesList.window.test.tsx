/**
 * A project can hold 25,000 articles: above the windowing threshold the list
 * mounts a window of rows, while selection, search and sort act on every
 * article. jsdom has no layout, so scrolling is a `scrollTop` write plus a
 * `scroll` event over the hook's fallback viewport.
 */
import {beforeEach, describe, expect, it, vi} from "vitest";
import {act, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {ArticlesList} from "@/components/articles/ArticlesList";
import {createQueryWrapper} from "@/test/helpers/queryClientWrapper";
import type {Article} from "@/types/article";

vi.mock("@/components/articles/ArticleScreeningChip", () => ({ArticleScreeningChip: () => null}));
vi.mock("@/integrations/supabase/client", () => ({supabase: {}}));
vi.mock("@/services/articlesService", () => ({
    fetchArticleIdsWithMainFile: vi.fn(),
    fetchArticlePdfSignedUrl: vi.fn(),
}));
vi.mock("@/services/articleListService", () => ({deleteArticles: vi.fn()}));
vi.mock("@/services/externalSelectionService", () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));
vi.mock("@/hooks/useZoteroIntegration", () => ({useZoteroIntegration: () => ({data: {id: 'z1'}})}));
vi.mock("@/hooks/useProjectMemberRole", () => ({
    useProjectMemberRole: () => ({role: "manager", isManager: true, loading: false}),
}));
vi.mock("@/hooks/use-mobile", () => ({useIsNarrow: vi.fn(() => false), useIsMobile: vi.fn(() => false)}));
vi.mock("sonner", () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {useIsNarrow} from "@/hooks/use-mobile";
import {deleteArticles} from "@/services/articleListService";
import {fetchArticleIdsWithMainFile} from "@/services/articlesService";

const name = (index: number) => `Article ${String(index).padStart(4, "0")}`;
const makeArticles = (count: number): Article[] =>
    Array.from({length: count}, (_, index) => ({id: `a${index}`, title: name(index), project_id: "p1"}) as Article);

const list = (articles: Article[]) => (
    <MemoryRouter>
        <ArticlesList removedDuplicateIds={[]}
            articles={articles}
            onArticleClick={vi.fn()}
            projectId="p1"
            onOpenImport={vi.fn()}
            onOpenAddArticle={vi.fn()}
            onArticlesChange={vi.fn()}
        />
    </MemoryRouter>
);

const renderList = (articles: Article[]) => render(list(articles), {wrapper: createQueryWrapper().wrapper});

/** One per mounted article, in the table and in the cards. */
const rowCheckboxes = () => screen.getAllByRole("checkbox", {name: /^Select Article/});
const titleButton = (index: number) => screen.queryByRole("button", {name: name(index)});

function scrollTo(top: number) {
    const scroller = rowCheckboxes()[0].closest<HTMLElement>(".overflow-auto")!;
    act(() => {
        Object.defineProperty(scroller, "scrollTop", {configurable: true, value: top});
        fireEvent.scroll(scroller);
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useIsNarrow).mockReturnValue(false);
    vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValue({ok: true, data: []});
});

describe.each([["table", false], ["cards", true]])("ArticlesList with 5,000 articles: %s", (_layout, narrow) => {
    beforeEach(() => vi.mocked(useIsNarrow).mockReturnValue(narrow));

    it("mounts a window of rows, and scrolling mounts later ones", async () => {
        renderList(makeArticles(5000));
        await waitFor(() => expect(titleButton(0)).toBeInTheDocument());
        expect(rowCheckboxes().length).toBeGreaterThan(10);
        expect(rowCheckboxes().length).toBeLessThan(200);
        expect(titleButton(4000)).toBeNull();

        scrollTo(100_000);

        await waitFor(() => expect(titleButton(0)).toBeNull());
        expect(rowCheckboxes().length).toBeGreaterThan(10);
        expect(rowCheckboxes().length).toBeLessThan(200);
    });

    it("mounts every row of a list of 50", async () => {
        renderList(makeArticles(50));
        expect(await screen.findByRole("button", {name: name(49)})).toBeInTheDocument();
        expect(rowCheckboxes()).toHaveLength(50);
    });
});

describe.each([["table", false, 37], ["cards", true, 82]])("ArticlesList keyboard focus: %s", (_layout, narrow, rowHeight) => {
    beforeEach(() => vi.mocked(useIsNarrow).mockReturnValue(narrow));

    const rowOf = (element: Element) => element.closest<HTMLElement>("[data-index]")!;
    /** The mounted rows plus the spacers around them: the height the scroller sees. */
    const listHeight = () => {
        const siblings = [...rowOf(rowCheckboxes()[0]).parentElement!.children] as HTMLElement[];
        return siblings.reduce((sum, el) => sum + (el.dataset.index ? rowHeight : parseFloat(el.style.height)), 0);
    };
    async function focusTitle(index: number) {
        await screen.findByRole("button", {name: name(index)});
        const title = titleButton(index)!;
        act(() => title.focus());
        return title;
    }

    it("stays on a row that is scrolled away, below the window and above it", async () => {
        renderList(makeArticles(5000));
        await screen.findByRole("button", {name: name(0)});
        scrollTo(100_000);
        await waitFor(() => expect(titleButton(0)).toBeNull());
        const index = Number(rowOf(rowCheckboxes()[15]).dataset.index);
        const title = await focusTitle(index);

        for (const top of [200_000, 0]) {
            scrollTo(top);
            await waitFor(() => expect(titleButton(index + 5)).toBeNull());
            expect(title).toBeInTheDocument();
            expect(title).toHaveFocus();
            expect(rowCheckboxes().length).toBeLessThan(200);
            expect(listHeight()).toBeCloseTo(5000 * rowHeight);
        }
    });

    it("lets the row go once focus is elsewhere, and keeps it while the window is in the background", async () => {
        renderList(makeArticles(5000));
        const title = await focusTitle(0);
        scrollTo(100_000);
        await waitFor(() => expect(titleButton(5)).toBeNull());

        // The browser window loses focus: the element stays the active one.
        fireEvent.blur(title);
        expect(title).toHaveFocus();
        expect(title).toBeInTheDocument();

        act(() => screen.getByPlaceholderText(/^Search/).focus());
        await waitFor(() => expect(titleButton(0)).toBeNull());
        expect(listHeight()).toBeCloseTo(5000 * rowHeight);
    });

    it("follows the article when a refresh moves its row", async () => {
        const articles = makeArticles(5000);
        const view = renderList(articles);
        const title = await focusTitle(0);
        view.rerender(list([...articles.slice(1000), ...articles.slice(0, 1000)]));
        await waitFor(() => expect(titleButton(5)).toBeNull());
        expect(title).toHaveFocus();
        expect(rowOf(title).dataset.index).toBe("4000");
        // Filtered out, the row goes with its article.
        fireEvent.change(screen.getByPlaceholderText(/^Search/), {target: {value: "Article 1"}});
        await waitFor(() => expect(titleButton(0)).toBeNull());
    });

    it("moves with Tab through the row and on to its neighbour, as if every row were mounted", async () => {
        const user = userEvent.setup();
        renderList(makeArticles(5000));
        const row = rowOf(await focusTitle(2));
        scrollTo(100_000);
        await waitFor(() => expect(titleButton(6)).toBeNull());

        while (row.contains(document.activeElement)) await user.tab();
        expect(rowOf(document.activeElement!)).toHaveAttribute("data-index", "3");
        await user.tab({shift: true});
        expect(row).toContainElement(document.activeElement as HTMLElement);
    });

    it("keeps the row while its menu is open", async () => {
        const user = userEvent.setup();
        renderList(makeArticles(5000));
        const row = rowOf(await focusTitle(0));
        scrollTo(100_000);
        await waitFor(() => expect(titleButton(5)).toBeNull());

        const trigger = row.querySelector<HTMLElement>("[aria-haspopup=menu]")!;
        act(() => trigger.focus());
        await user.keyboard("{Enter}");
        expect(await screen.findByRole("menu")).toBeInTheDocument();
        expect(row).toBeInTheDocument();
        await user.keyboard("{Escape}");
        await waitFor(() => expect(trigger).toHaveFocus());
    });
});

describe("ArticlesList with 5,000 articles", () => {
    it("tells assistive technology the total and each row's place", async () => {
        renderList(makeArticles(5000));
        await screen.findByRole("button", {name: name(0)});
        expect(screen.getByRole("table")).toHaveAttribute("aria-rowcount", "5001");
        expect(titleButton(3)!.closest("tr")).toHaveAttribute("aria-rowindex", "5");
    });

    it("selects all 5,000 and hands them to the bulk delete", async () => {
        vi.mocked(deleteArticles).mockResolvedValue({ok: true, data: {deleted: 5000, storage_failures: 0}});
        const articles = makeArticles(5000);
        renderList(articles);
        fireEvent.click(await screen.findByRole("checkbox", {name: "Select all"}));
        expect(screen.getByText("5000 selected")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        fireEvent.click(within(dialog).getByRole("button", {name: "Delete 5,000 articles"}));

        await waitFor(() => expect(deleteArticles).toHaveBeenCalledTimes(1));
        expect(deleteArticles).toHaveBeenCalledWith("p1", {mode: "ids", ids: articles.map((a) => a.id)});
    });

    it("searches and sorts every article, mounted or not", async () => {
        renderList(makeArticles(5000));
        await screen.findByRole("button", {name: name(0)});

        // Year is the default sort; Title ascending, then descending.
        fireEvent.click(screen.getByRole("button", {name: /^(Sort by )?Title/}));
        fireEvent.click(screen.getByRole("button", {name: /^(Sort by )?Title/}));
        expect(titleButton(4999)).toBeInTheDocument();
        expect(titleButton(0)).toBeNull();

        fireEvent.change(screen.getByPlaceholderText(/^Search/), {target: {value: "ARTICLE 0123"}});
        await waitFor(() => expect(rowCheckboxes()).toHaveLength(1));
        expect(titleButton(123)).toBeInTheDocument();
    });

    it("reads an article's text once per list, not once per key press", async () => {
        const articles = makeArticles(300);
        let reads = 0;
        // The list has no PubMed ID column, so only the search reads it.
        Object.defineProperty(articles[7], "pmid", {
            get() {
                reads += 1;
                return "PM12345";
            },
        });
        renderList(articles);
        const input = await screen.findByPlaceholderText(/^Search/);
        for (const value of ["p", "pm", "pm1", "pm12"]) fireEvent.change(input, {target: {value}});
        await waitFor(() => expect(rowCheckboxes()).toHaveLength(1));
        expect(titleButton(7)).toBeInTheDocument();
        expect(reads).toBe(1);
    });

    it("keeps a measured height with its article when the order changes", async () => {
        // The first 20 rows measure tall; every other element has no layout.
        const height = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
            const isTall = /^Article 00[01]\d/.test(this.querySelector("button[type=button]:not([role])")?.textContent ?? "");
            return new DOMRect(0, 0, 0, isTall ? 200 : 0);
        });
        renderList(makeArticles(5000));
        await screen.findByRole("button", {name: name(0)});
        fireEvent.click(screen.getByRole("button", {name: /^(Sort by )?Title/}));
        fireEvent.click(screen.getByRole("button", {name: /^(Sort by )?Title/}));

        const place = () => {
            const row = rowCheckboxes()[0].closest("tr")!;
            const spacer = row.previousElementSibling as HTMLElement;
            return {index: Number(row.getAttribute("aria-rowindex")) - 2, before: parseFloat(spacer.style.height)};
        };
        scrollTo(40_000);
        await waitFor(() => expect(titleButton(4999)).toBeNull());
        const near = place();
        scrollTo(80_000);
        await waitFor(() => expect(place().index).toBeGreaterThan(near.index));
        const far = place();
        const rowHeight = (far.before - near.before) / (far.index - near.index);
        // The tall articles now sort last, so nothing above the window is tall.
        expect(near.before).toBeCloseTo(near.index * rowHeight);
        height.mockRestore();
    });
});

describe("ArticlesList PDF status", () => {
    it("reads it by project", async () => {
        renderList(makeArticles(2));
        await screen.findAllByRole("button", {name: "Add PDF"});
        expect(fetchArticleIdsWithMainFile).toHaveBeenCalledWith("p1");
    });

    it("says that a failed read failed, and gives no wrong answer", async () => {
        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValue({
            ok: false,
            error: {message: "boom"},
        } as Awaited<ReturnType<typeof fetchArticleIdsWithMainFile>>);
        const user = userEvent.setup();
        renderList(makeArticles(2));

        expect(await screen.findByText("PDF status could not be loaded")).toBeInTheDocument();
        expect(screen.queryByRole("button", {name: "Add PDF"})).toBeNull();
        expect(screen.queryByRole("button", {name: "PDF"})).toBeNull();

        await user.click(screen.getByRole("button", {name: "Filter"}));
        expect(await screen.findByRole("button", {name: "PDF"})).toBeDisabled();
        expect(screen.getByRole("button", {name: "Source"})).toBeEnabled();
    });

    it("sets aside a has-PDF filter chosen before the read failed", async () => {
        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValueOnce({ok: true, data: ["a0"]});
        const user = userEvent.setup();
        const articles = makeArticles(2);
        const view = renderList(articles);
        await screen.findByRole("button", {name: "PDF"});
        await user.click(screen.getByRole("button", {name: "Filter"}));
        await user.click(document.getElementById("has_main_file-trigger")!);
        await user.click(await screen.findByRole("checkbox", {name: "Has PDF"}));
        expect(rowCheckboxes()).toHaveLength(1);

        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValueOnce({
            ok: false,
            error: {message: "boom"},
        } as Awaited<ReturnType<typeof fetchArticleIdsWithMainFile>>);
        view.rerender(list([...articles]));
        await screen.findByText("PDF status could not be loaded");
        expect(rowCheckboxes()).toHaveLength(2);
    });
});

describe("ArticlesList sort by PDF without a known PDF status", () => {
    const failed = {ok: false, error: {message: "boom"}} as Awaited<ReturnType<typeof fetchArticleIdsWithMainFile>>;
    const dated = () => makeArticles(3).map((a, i) => ({...a, publication_year: 2000 + i}));
    const titles = () => rowCheckboxes().map((box) => box.getAttribute("aria-label"));
    const newestFirst = [2, 1, 0].map((i) => `Select ${name(i)}`);

    it.each([["loading", new Promise<never>(() => {})], ["failed", Promise.resolve(failed)]])(
        "is disabled in the header and the sort popover while %s", async (_state, read) => {
            vi.mocked(fetchArticleIdsWithMainFile).mockReturnValue(read);
            const user = userEvent.setup();
            renderList(dated());
            await act(async () => {});
            expect(screen.getByRole("button", {name: "Sort by PDF"})).toBeDisabled();
            expect(screen.getByRole("button", {name: "Sort by Title"})).toBeEnabled();

            await user.click(screen.getByRole("button", {name: "Display options"}));
            await user.click(await screen.findByRole("combobox"));
            expect(await screen.findByRole("option", {name: "PDF"})).toHaveAttribute("aria-disabled", "true");
        });

    it("falls back to the default sort while an active PDF sort cannot apply", async () => {
        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValueOnce({ok: true, data: ["a1"]});
        const user = userEvent.setup();
        const articles = dated();
        const view = renderList(articles);
        await screen.findByRole("button", {name: "PDF"});
        // Ascending: the article with a PDF goes last.
        await user.click(screen.getByRole("button", {name: "Sort by PDF"}));
        expect(titles()[2]).toBe(`Select ${name(1)}`);

        vi.mocked(fetchArticleIdsWithMainFile).mockResolvedValueOnce(failed);
        view.rerender(list([...articles]));
        await screen.findByText("PDF status could not be loaded");

        expect(titles()).toEqual(newestFirst);
        await user.click(screen.getByRole("button", {name: "Display options"}));
        expect(await screen.findByRole("combobox")).toHaveTextContent("Year");
        // The direction toggle flips what is on screen.
        await user.click(screen.getByRole("button", {name: "Toggle sort direction"}));
        expect(titles()).toEqual([...newestFirst].reverse());
    });
});

describe("ArticlesList delete limit", () => {
    const message = "You can delete at most 10,000 articles at a time. Select fewer.";

    it.each([[10_000, false], [10_001, true]])("with %i selected, over the limit: %s", async (count, over) => {
        renderList(makeArticles(count));
        fireEvent.click(await screen.findByRole("checkbox", {name: "Select all"}));
        fireEvent.click(screen.getByRole("button", {name: "Delete"}));
        const dialog = await screen.findByRole("alertdialog");
        const action = within(dialog).getByRole("button", {name: `Delete ${count.toLocaleString("en-US")} articles`});

        expect(within(dialog).queryByText(message) !== null).toBe(over);
        expect(action.hasAttribute("disabled")).toBe(over);
        if (over) {
            fireEvent.click(action);
            expect(deleteArticles).not.toHaveBeenCalled();
        }
    });
});
