/**
 * The article list opens without the abstracts and the columns off by default. A search or a shown
 * column reads them, and until they are there the list does not claim that an article has none, or
 * that nothing matches.
 */
import {beforeEach, describe, expect, it, vi} from "vitest";
import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from "react-router";
import {ArticlesList} from "@/components/articles/ArticlesList";
import type {ArticleExtras, LibraryArticle} from "@/lib/libraryArticle";
import {createQueryWrapper} from "@/test/helpers/queryClientWrapper";

vi.mock("@/components/articles/ArticleScreeningChip", () => ({ArticleScreeningChip: () => null}));
vi.mock("@/integrations/supabase/client", () => ({supabase: {}}));
vi.mock("@/services/articlesService", () => ({
    fetchArticleIdsWithMainFile: vi.fn(async () => ({ok: true, data: [] as string[]})),
    fetchArticlePdfSignedUrl: vi.fn(),
}));
vi.mock("@/services/externalSelectionService", () => ({
    fetchExternalSelection: vi.fn(async () => ({ok: true, data: {items: [], count: 0, overlap_count: null}})),
}));
vi.mock("@/hooks/useZoteroIntegration", () => ({useZoteroIntegration: () => ({isConfigured: true})}));
vi.mock("@/hooks/useProjectMemberRole", () => ({
    useProjectMemberRole: () => ({role: "reviewer", isManager: false, loading: false}),
}));
vi.mock("@/services/projectsService", () => ({loadArticleExtras: vi.fn()}));

import {loadArticleExtras} from "@/services/projectsService";

const articles = [
    {id: "a1", title: "First", journal_title: "Lancet"},
    {id: "a2", title: "Second", journal_title: "BMJ"},
] as LibraryArticle[];

const ABSTRACTS: ArticleExtras[] = [
    {id: "a1", abstract: "On asthma in children", mesh_terms: null},
    {id: "a2", abstract: null, mesh_terms: ["Sepsis"]},
];
const READING = "Reading the abstracts to search them too…";

/** The reads wait until the returned function answers them. */
function heldReads() {
    let answer: (value: Awaited<ReturnType<typeof loadArticleExtras>>) => void = () => {};
    vi.mocked(loadArticleExtras).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    return (value: Awaited<ReturnType<typeof loadArticleExtras>>) => answer(value);
}

const failed = {ok: false, error: new Error("boom")} as Awaited<ReturnType<typeof loadArticleExtras>>;

function renderList(visible?: Record<string, boolean>) {
    if (visible) localStorage.setItem("articles-list-visible-columns-v3", JSON.stringify(visible));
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

const search = (text: string) => userEvent.type(screen.getByPlaceholderText(/^Search/), text);
const row = (title: string) => screen.queryByRole("button", {name: title});

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
});

describe("ArticlesList: what it does not read as it opens", () => {
    it("asks for nothing more until a search or a column needs it", async () => {
        renderList();
        expect(await screen.findByRole("button", {name: "First"})).toBeInTheDocument();
        expect(loadArticleExtras).not.toHaveBeenCalled();
    });

    it("finds a word of an abstract and an index term, and does not say that nothing matches meanwhile", async () => {
        const answer = heldReads();
        renderList();
        await search("asthma");
        expect(await screen.findByText(READING)).toBeInTheDocument();
        expect(screen.queryByText("No articles match your search")).toBeNull();
        expect(loadArticleExtras).toHaveBeenCalledWith("p1", ["abstract", "mesh_terms"]);

        answer({ok: true, data: ABSTRACTS});
        await waitFor(() => expect(row("First")).toBeInTheDocument());
        expect(row("Second")).toBeNull();
        expect(screen.queryByText(READING)).toBeNull();

        await userEvent.clear(screen.getByPlaceholderText(/^Search/));
        await search("sepsis");
        await waitFor(() => expect(row("Second")).toBeInTheDocument());
        expect(row("First")).toBeNull();
        expect(loadArticleExtras).toHaveBeenCalledTimes(1);
    });

    it("says that a search leaves the abstracts out when they could not be read, and tries again", async () => {
        vi.mocked(loadArticleExtras).mockResolvedValue(failed);
        renderList();
        await search("asthma");
        expect(await screen.findByRole("alert")).toHaveTextContent(/This search covers only titles, authors/);

        vi.mocked(loadArticleExtras).mockResolvedValue({ok: true, data: ABSTRACTS});
        await userEvent.click(screen.getByRole("button", {name: "Try again"}));
        await waitFor(() => expect(row("First")).toBeInTheDocument());
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("reads a column once it is shown, and has no dash for a value it has not read", async () => {
        const answer = heldReads();
        renderList({abstract: true, volume: true});
        expect(await screen.findByText("Reading the columns you added…")).toBeInTheDocument();
        expect(loadArticleExtras).toHaveBeenCalledWith("p1", ["abstract", "volume"]);
        const cells = () => [...row("Second")!.closest("tr")!.cells].map((cell) => cell.textContent);
        expect(cells().filter((text) => text === "…")).toHaveLength(2);

        answer({ok: true, data: [{id: "a1", abstract: "On asthma in children", volume: "7"}, {id: "a2", abstract: null, volume: null}]});
        expect(await screen.findByText("On asthma in children")).toBeInTheDocument();
        expect(screen.getByText("7")).toBeInTheDocument();
        expect(cells()).not.toContain("…");
    });
});
