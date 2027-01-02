/**
 * A search query for each database in a real browser: the usual databases added in one click, the
 * PubMed query converted for the others, one of them edited, saved and read again, PubMed changed and
 * the notice that the others are out of date, a replacement refused and accepted, and eight databases
 * on a phone, with axe in both themes. Every test makes its own project. No model runs, and nothing is
 * sent to a literature site.
 *
 * Runs in `local-ui`.
 */
// cspell:ignore MEDLINE Embase LILACS CINAHL Hydroxymethylglutaryl atorvastatin rosuvastatin
import { expect, test, type Locator, type Page } from "@playwright/test";

import { ALERT, PAGE, setTheme, violations } from "../_fixtures/draft-route";
import { removeMade } from "../_fixtures/new-project";
import { expectFitsPhone, pastTheEdges } from "../_fixtures/phone";
import { saveOnPage, savedProject, stored, touchProject, type Seat } from "../_fixtures/protocol-final";
import { escapeRegex } from "../_fixtures/regex";

const PUBMED = "MEDLINE (via PubMed)";
const CENTRAL = "Cochrane Central Register of Controlled Trials (CENTRAL)";
const EIGHT = [PUBMED, "Embase", CENTRAL, "Scopus", "Web of Science Core Collection", "LILACS", "CINAHL", "APA PsycInfo"];

/** As a researcher keeps it: a title, two blocks, the operator alone on its line, and a note. */
const STRATEGY = [
  "PubMed:",
  '("Hydroxymethylglutaryl-CoA Reductase Inhibitors"[MeSH Terms] OR statin[Title/Abstract] OR atorvastatin[Title/Abstract])',
  "AND",
  '("Osteoarthritis"[MeSH Terms] OR osteoarthritis[Title/Abstract] OR "joint replacement"[Title/Abstract])',
  "",
  "The strategy will be adapted to the syntax of each of the other databases.",
].join("\n");
const IN_EMBASE =
  "('hydroxymethylglutaryl-coa reductase inhibitors'/exp OR statin:ti,ab,kw OR atorvastatin:ti,ab,kw) AND ('osteoarthritis'/exp OR osteoarthritis:ti,ab,kw OR 'joint replacement':ti,ab,kw)";
const IN_CENTRAL =
  '([mh "Hydroxymethylglutaryl-CoA Reductase Inhibitors"] OR statin:ti,ab,kw OR atorvastatin:ti,ab,kw) AND ([mh "Osteoarthritis"] OR osteoarthritis:ti,ab,kw OR "joint replacement":ti,ab,kw)';
/** Another query: one more term, and a date, which no other site takes as it is. */
const CHANGED = STRATEGY.replace("atorvastatin[Title/Abstract]", "atorvastatin[Title/Abstract] OR rosuvastatin[Title/Abstract]");
const DATED = STRATEGY.replace("\n\n", '\nAND 2010:2026[dp]\n\n');
const MINE = " AND 'knee'/exp";
const CONVERTED = "Converted from PubMed. Not run on the site: check it there before you search.";
const EDITED = "Converted from PubMed, then edited. Not run on the site: check it there before you search.";
const OUT_OF_DATE = "PubMed changed after this was converted.";

test.use({ actionTimeout: 10_000, viewport: { width: 1280, height: 900 } });
// A cold dev server compiles the project route on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const tab = (page: Page, name: string): Locator =>
  page.getByRole("tablist", { name: "Search strategy of each database" }).getByRole("tab", { name: new RegExp(`^${escapeRegex(name)}`) });
const pubmedBox = (page: Page): Locator => page.getByRole("textbox", { name: "Search strategy", exact: true });
const queryBox = (page: Page, name: string): Locator => page.getByRole("textbox", { name: `Search strategy for ${name}`, exact: true });
const button = (at: Page | Locator, name: string): Locator => at.getByRole("button", { name, exact: true });

/** No key goes to the end of a text on every system; the arrow leaves a selection at its end on all of them. */
async function typeAtEnd(box: Locator, text: string): Promise<void> {
  await box.press("ControlOrMeta+a");
  await box.press("ArrowRight");
  await box.pressSequentially(text);
}

/** The query each database holds on the server, with where it came from. */
async function storedQueries(seat: Seat): Promise<Record<string, [query: string, state: string]>> {
  const metadata = (await stored(seat)).document.protocol_metadata;
  return Object.fromEntries(Object.entries(metadata?.database_queries ?? {}).map(([name, { query, state }]) => [name, [query, state ?? ""]]));
}

test("convert for each database, edit, save, reload, and see it out of date", async ({ page }) => {
  const seat = await savedProject(page, "database queries", { review_title: "Statins", review_type: "interventional" });

  // The usual ones of the review type are offered and never prefilled.
  await expect(page.getByRole("tablist", { name: "Search strategy of each database" })).toHaveCount(0);
  const usual = page.getByRole("group", { name: "Usual for this type of review" });
  await expect(usual.getByRole("listitem")).toHaveText([PUBMED, "Embase", CENTRAL]);
  await button(usual, "Embase").click();
  await expect(button(usual, "Embase")).toHaveCount(0);
  await expect(tab(page, "Embase")).toBeVisible();
  await button(usual, "Add all").click();
  await expect(usual).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^(PubMed|Embase|Cochrane)/ })).toHaveCount(3);
  await expect(tab(page, "Embase")).toHaveAccessibleName(/No strategy yet/);

  await pubmedBox(page).fill(STRATEGY);
  await button(page, "Convert for the other databases").click();
  await expect(page.getByText(`Converted from PubMed for Embase, ${CENTRAL}.`)).toBeVisible();
  await expect(page.getByText("The notes stay in PubMed.")).toBeVisible();
  await expect(pubmedBox(page)).toHaveValue(STRATEGY);
  await tab(page, CENTRAL).click();
  await expect(queryBox(page, CENTRAL)).toHaveValue(IN_CENTRAL);
  await tab(page, "Embase").click();
  await expect(queryBox(page, "Embase")).toHaveValue(IN_EMBASE);
  await expect(page.getByText(CONVERTED, { exact: true })).toBeVisible();
  await expect(page.getByText("2 headings to check", { exact: true })).toBeVisible();

  await typeAtEnd(queryBox(page, "Embase"), MINE);
  await expect(page.getByText(EDITED, { exact: true })).toBeVisible();

  await saveOnPage(page);
  const saved = { Embase: [IN_EMBASE + MINE, "edited"], [CENTRAL]: [IN_CENTRAL, "converted"] };
  expect(await storedQueries(seat)).toEqual(saved);
  await page.reload();
  await expect(pubmedBox(page)).toHaveValue(STRATEGY, { timeout: 30_000 });
  await tab(page, CENTRAL).click();
  await expect(queryBox(page, CENTRAL)).toHaveValue(IN_CENTRAL);
  await expect(page.getByText(OUT_OF_DATE)).toHaveCount(0);
  await tab(page, "Embase").click();
  await expect(queryBox(page, "Embase")).toHaveValue(IN_EMBASE + MINE);
  await expect(page.getByText(EDITED, { exact: true })).toBeVisible();
  await expect(page.getByText(OUT_OF_DATE)).toHaveCount(0);

  await tab(page, "PubMed").click();
  await pubmedBox(page).fill(CHANGED);
  await tab(page, "Embase").click();
  await expect(page.getByText(OUT_OF_DATE, { exact: true })).toBeVisible();

  // A text a person edited is never replaced without asking.
  const again = button(page, "Convert again");
  await again.click();
  const question = page.getByRole("alertdialog", { name: "Replace the strategy for Embase?" });
  await button(question, "Keep").click();
  await expect(question).toBeHidden();
  await expect(again).toBeFocused();
  await expect(queryBox(page, "Embase")).toHaveValue(IN_EMBASE + MINE);
  await expect(page.getByText(OUT_OF_DATE, { exact: true })).toBeVisible();

  await again.click();
  await button(question, "Replace").click();
  await expect(question).toBeHidden();
  const replaced = IN_EMBASE.replace("atorvastatin:ti,ab,kw", "atorvastatin:ti,ab,kw OR rosuvastatin:ti,ab,kw");
  await expect(queryBox(page, "Embase")).toHaveValue(replaced);
  await expect(page.getByText(CONVERTED, { exact: true })).toBeVisible();
  await expect(page.getByText(OUT_OF_DATE)).toHaveCount(0);

  await saveOnPage(page);
  // The other one was not asked about: it waits as it was.
  expect(await storedQueries(seat)).toEqual({ Embase: [replaced, "converted"], [CENTRAL]: [IN_CENTRAL, "converted"] });
  await tab(page, CENTRAL).click();
  await expect(page.getByText(OUT_OF_DATE, { exact: true })).toBeVisible();
});

test("eight databases on a phone, in both themes", async ({ browser }) => {
  const { page } = await touchProject(browser, [375, 812], "database queries phone", {
    review_title: "Statins",
    review_type: "interventional",
    search_strategy: DATED,
    "protocol_metadata.databases": EIGHT,
  });
  await expect(page.getByRole("tablist", { name: "Search strategy of each database" }).getByRole("tab")).toHaveCount(8);
  await button(page, "Convert for the other databases").click();
  await expect(page.getByText("Left as they are: CINAHL, APA PsycInfo.")).toBeVisible();

  await tab(page, "Scopus").click();
  await expect(queryBox(page, "Scopus")).toHaveValue(/⟦not converted: 2010:2026\[dp\]⟧/);
  await expect(page.getByText(/^1 part was not converted\./)).toBeVisible();
  await expect(page.getByText("Headings became words", { exact: true })).toBeVisible();
  await expectFitsPhone(page, "eight databases", ["[role='tabpanel']"]);
  expect(await pastTheEdges(page)).toEqual([]);

  await typeAtEnd(queryBox(page, "Scopus"), " ");
  for (const scheme of ["dark", "light"] as const) {
    await setTheme(page, scheme);
    expect(await violations(page, PAGE), scheme).toEqual([]);
    await button(page, "Convert from PubMed").click();
    const question = page.getByRole("alertdialog", { name: "Replace the strategy for Scopus?" });
    await expectFitsPhone(page, `the question, ${scheme}`, ALERT, 2);
    expect(await violations(page, ALERT), `the question, ${scheme}`).toEqual([]);
    await button(question, "Keep").click();
    await expect(question).toBeHidden();
  }
});
