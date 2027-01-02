/**
 * The shell's frame in a real browser: full-height sidebar, one 48px header in the content column,
 * both toggles on one pixel, nothing under them, views that start at one place, and a header that
 * folds at 800, 740 and 600px without remounting the page or losing focus.
 *
 * Reads the fixture project; a test that needs a list to scroll or a long name makes its own project
 * through "New Project" and deletes it after. The Protocol page's own bar is in `protocol-connect`
 * and `protocol-board`. Runs in `local-ui`.
 */
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { loginViaUi } from "../_fixtures/auth";
import { loadE2EEnv } from "../_fixtures/env";
import { createProject, made, removeMade, uniqueName } from "../_fixtures/new-project";
import { adminInsert } from "../_fixtures/supabase-admin";
import { answerWith, openTitleList, openSetup, saveWhoDecides } from "../_fixtures/screening-title";
import { barFaults, setBarWidth, settled } from "../_fixtures/top-bar";

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
];
/** Each sidebar entry outside Protocol: its label, which is the section's name in the header, and its tab. */
const SECTIONS = [
  ["Overview", "overview"],
  ["Configuration", "settings"],
  ["Articles", "articles"],
  ["Screening", "screening"],
  ["Data extraction", "extraction"],
  ["Quality assessment", "quality"],
  ["Reporting", "prisma"],
] as const;

test.describe.configure({ mode: "parallel" });
test.use({ actionTimeout: 10_000, viewport: SIZES[0] });
// A cold dev server compiles each section on its first visit.
test.beforeEach(() => test.slow());
test.afterEach(removeMade);

const project = () => loadE2EEnv().projectId!;
const header = (page: Page): Locator => page.locator("header");
const trail = (page: Page): Locator => header(page).getByRole("navigation", { name: "Breadcrumb" });
const leftToggle = (page: Page): Locator => page.getByRole("button", { name: "Toggle sidebar" });
const hamburger = (page: Page): Locator => page.getByRole("button", { name: "Open menu" });
const bell = (page: Page): Locator => header(page).getByRole("button", { name: /^Notifications/ });
const panelToggle = (page: Page): Locator => page.getByTestId("pinned-toggle-right").getByRole("button");
const listSearch = (page: Page): Locator => page.getByPlaceholder("Search…", { exact: true });

async function open(page: Page, projectId: string, tab: string, query = ""): Promise<void> {
  await page.goto(`/projects/${projectId}?tab=${tab}${query}`);
  await expect(header(page)).toBeVisible({ timeout: 30_000 });
  await expect(trail(page)).toContainText(tab === "protocol" ? "Protocol" : SECTIONS.find(([, id]) => id === tab)![0]);
  // While the list of projects is read, a shimmer of a name's width stands where the name will be.
  await expect(trail(page)).not.toContainText("Loading projects");
  await settled(page);
}

/** The sidebar's remembered state, as the next page load reads it. */
async function rememberSidebar(page: Page, state: { collapsed: boolean; width?: number }): Promise<void> {
  await page.evaluate(({ collapsed, width }) => {
    localStorage.setItem("prumo:sidebar:collapsed", String(collapsed));
    if (width) localStorage.setItem("prumo:sidebar:width", String(width));
  }, state);
}

async function touchPage(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl, viewport, hasTouch: true });
  made.windows.add(context);
  const page = await context.newPage();
  await loginViaUi(page);
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a coarse pointer").toBe(true);
  return page;
}

/** A project of its own with a list long enough to scroll. */
async function projectWithArticles(page: Page): Promise<string> {
  const projectId = await createProject(page, uniqueName("frame list"));
  await adminInsert(
    "articles",
    Array.from({ length: 40 }, (_, index) => ({ project_id: projectId, title: `Frame record ${String(index + 1).padStart(2, "0")}` })),
  );
  return projectId;
}

/** A project whose Screening is set up in its panel, which is left closed: open, it takes the sidebar's place at 1024. */
async function projectWithScreening(page: Page): Promise<string> {
  const projectId = await createProject(page, uniqueName("frame screening"));
  await adminInsert("articles", [{ project_id: projectId, title: "Frame record" }]);
  await openTitleList(page, projectId);
  await openSetup(page);
  await saveWhoDecides(page); // one person, which is preselected
  await panelToggle(page).click();
  await expect(panelToggle(page)).toHaveAttribute("aria-pressed", "false");
  return projectId;
}

/**
 * Each side has finished its slide: it is as wide as what it holds, or closed. A side holds its first
 * frame at no width, and stands a moment at none after it closed, so no animation says it alone.
 */
async function sidesStand(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    [...document.querySelectorAll("aside > [data-resizable-content]")].every((content) => {
      const side = content.parentElement!;
      return side.hidden || side.getBoundingClientRect().width > content.getBoundingClientRect().width - 0.5;
    }),
  );
  await settled(page);
}

/** Every box the element has, on each animation frame, while `act` runs and until all is still. */
async function boxesDuring(page: Page, target: Locator, act: () => Promise<void>): Promise<string[]> {
  await target.evaluate((element) => {
    const seen = new Set<string>();
    const state = { seen, on: true };
    (window as unknown as { watched: typeof state }).watched = state;
    const read = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      seen.add(element.isConnected ? [x, y, width, height].join(" ") : "gone");
      if (state.on) requestAnimationFrame(read);
    };
    read();
  });
  await act();
  await sidesStand(page);
  return page.evaluate(() => {
    const { watched } = window as unknown as { watched: { seen: Set<string>; on: boolean } };
    watched.on = false;
    return [...watched.seen];
  });
}

/** Painted: more than the one pixel an `sr-only` label keeps. */
async function painted(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  });
}

/**
 * The text is wider than its box, so it ends in an ellipsis. The text's own width, not `scrollWidth`:
 * that one is a whole number, and a tenth of a pixel is enough to cut a word.
 */
async function isCut(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    return text.getBoundingClientRect().width > element.getBoundingClientRect().width;
  });
}

/** The first tab, or the menu button where the views are one menu. */
async function viewsStart(page: Page): Promise<number> {
  await settled(page);
  return page.evaluate(() => {
    const first = [...document.querySelectorAll('header [role="tab"], header button[aria-haspopup="menu"]')].find(
      (element) => element.getBoundingClientRect().width > 0,
    );
    return first!.getBoundingClientRect().left;
  });
}

async function chooseView(page: Page, name: string): Promise<void> {
  const tab = header(page).getByRole("tab", { name, exact: true });
  if (await tab.isVisible()) await tab.click();
  else {
    await header(page).locator('button[aria-haspopup="menu"]:visible').first().click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
}

test("the frame: no page scroll, one 48px header in the content column, the sidebar at full height", async ({ page }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const paths = ["/", "/settings", ...["protocol", ...SECTIONS.map(([, tab]) => tab)].map((tab) => `/projects/${project()}?tab=${tab}`)];
  for (const path of paths) {
    await page.setViewportSize(SIZES[0]);
    await page.goto(path);
    await expect(header(page)).toBeVisible({ timeout: 30_000 });
    for (const size of SIZES) {
      const where = `${path} at ${size.width}`;
      await page.setViewportSize(size);
      await settled(page);
      await expect(header(page), where).toHaveCount(1);
      const frame = await page.evaluate(() => {
        const box = (element: Element | null) => {
          const { left, top, right, height } = element!.getBoundingClientRect();
          return { left, top, right, height };
        };
        const sidebar = document.querySelector("#sidebar");
        const shown = sidebar !== null && sidebar.getBoundingClientRect().width > 0;
        return {
          scroll: document.documentElement.scrollWidth,
          header: box(document.querySelector("header")),
          sidebar: shown ? box(sidebar) : null,
          row: shown ? box(sidebar!.querySelector(".h-12")) : null,
        };
      });
      expect(frame.scroll, where).toBeLessThanOrEqual(size.width);
      expect(frame.header, where).toEqual({ left: frame.sidebar?.right ?? 0, top: 0, right: size.width, height: 48 });
      if (size.width >= 1024) {
        expect(frame.sidebar, where).toMatchObject({ left: 0, top: 0, height: size.height });
        expect(frame.row, where).toMatchObject({ top: 0, height: 48 });
      } else {
        expect(frame.sidebar, where).toBeNull();
        await expect(header(page).getByRole("button", { name: "Open menu" }), where).toBeVisible();
      }
    }
  }
});

test("each toggle stays on its pixel while its side opens and closes", async ({ page }) => {
  await loginViaUi(page);
  await open(page, project(), "articles");
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await settled(page);
    const toggles: [string, Locator, string][] = [["right", panelToggle(page), "Control+Shift+b"]];
    if (size.width >= 1024) toggles.push(["left", leftToggle(page), "Control+b"]);
    for (const [side, toggle, chord] of toggles) {
      const pressed = await toggle.getAttribute("aria-pressed");
      const other = pressed === "true" ? "false" : "true";
      const boxes = await boxesDuring(page, toggle, async () => {
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", other);
        await sidesStand(page);
        await page.keyboard.press(chord);
        await expect(toggle).toHaveAttribute("aria-pressed", pressed!);
      });
      expect(boxes, `${side} toggle at ${size.width}`).toHaveLength(1);
    }
  }
});

test("nothing lies under a toggle, sidebar open and closed, mouse and touch", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const screeningProject = await projectWithScreening(page);
  const finger = await touchPage(browser, SIZES[0]);
  for (const [pointer, window] of [["mouse", page], ["touch", finger]] as const) {
    for (const [tab, query] of [
      ["articles", ""],
      ["screening", "&screeningTab=title_abstract"],
      ["extraction", ""],
      ["protocol", ""],
    ] as const) {
      await window.setViewportSize(SIZES[0]);
      await open(window, tab === "screening" ? screeningProject : project(), tab, query);
      for (const width of [1440, 1280, 1024]) {
        await window.setViewportSize({ width, height: 800 });
        for (const state of ["one", "other"]) {
          expect(await barFaults(window), `${tab}, ${pointer}, ${width}, ${state} sidebar state`).toEqual([]);
          await leftToggle(window).click();
        }
      }
    }
  }
});

test("the bar holds its controls at each width, with the views of Articles, Screening and Quality assessment", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const screeningProject = await projectWithScreening(page);
  const finger = await touchPage(browser, SIZES[0]);
  for (const [pointer, window] of [["mouse", page], ["touch", finger]] as const) {
    for (const [tab, query] of [["articles", ""], ["screening", "&screeningTab=title_abstract"], ["quality", ""]] as const) {
      await window.setViewportSize({ width: 390, height: 800 });
      await open(window, tab === "screening" ? screeningProject : project(), tab, query);
      // Up from a phone the window is the bar, with the hamburger; down from 1600 the sidebar takes its part.
      const widths = [390, 600, 640, 739, 740, 800, 820];
      for (const width of widths) {
        await setBarWidth(window, width);
        expect(await barFaults(window), `${tab}, ${pointer}, bar of ${width} beside the hamburger`).toEqual([]);
        if (width >= 800 && tab === "screening") {
          const section = trail(window).getByText("Screening", { exact: true });
          expect(await isCut(section), `${pointer}, bar of ${width}: "Screening" is cut while the bar has room`).toBe(false);
        }
      }
      await window.setViewportSize({ width: 1600, height: 800 });
      for (const width of widths.reverse()) {
        await setBarWidth(window, width);
        expect(await barFaults(window), `${tab}, ${pointer}, bar of ${width} from a wide window`).toEqual([]);
      }
      // A closed sidebar leaves the project's name to the bar: from 1024 it is a name, not a letter.
      await rememberSidebar(window, { collapsed: true });
      for (const width of [1024, 1440]) {
        await window.setViewportSize({ width, height: 800 });
        await open(window, tab === "screening" ? screeningProject : project(), tab, query);
        const name = (await trail(window).locator("> span").first().boundingBox())!;
        expect(name.width, `${tab}, ${pointer}, window of ${width}: the project's name`).toBeGreaterThan(40);
      }
      for (const sidebar of [280, 400]) {
        await window.setViewportSize({ width: 1024, height: 800 });
        await rememberSidebar(window, { collapsed: false, width: sidebar });
        await open(window, tab === "screening" ? screeningProject : project(), tab, query);
        expect((await window.locator("#sidebar").boundingBox())!.width).toBe(sidebar);
        expect(await barFaults(window), `${tab}, ${pointer}, sidebar of ${sidebar} at 1024`).toEqual([]);
      }
      await rememberSidebar(window, { collapsed: false, width: 280 });
    }
  }
});

/** 1,976 articles to screen and 1,976 to settle in each phase, and 1,976 groups of copies. */
async function manyWaiting(page: Page): Promise<void> {
  made.routed.add(page);
  await page.route(/\/screening\/records\?/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const [row] = body.data.rows;
    const phase = new URL(route.request().url()).searchParams.get("phase");
    if (row) {
      body.data.rows = ["to_screen", "conflict"].flatMap((status) =>
        // To resolve adds up the two phases.
        Array.from({ length: status === "conflict" ? 988 : 1976 }, (_, index) => ({
          ...row, phase, status, assignment_id: `${phase}-${status}-${index}`, article_id: `${status}-${index}`,
        })),
      );
    }
    await route.fulfill({ response, json: body });
  });
  await page.route(/\/duplicates\/check$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, data: { ...body.data, groups: 1976 } } });
  });
}

test("the views of Screening keep their names and room with 1,976 waiting in each", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const projectId = await projectWithScreening(page);
  // One include, so that full text has a record to repeat.
  await page.goto(`/projects/${projectId}?tab=screening&screeningTab=title_abstract&read=1`);
  await answerWith(page, "i");
  const finger = await touchPage(browser, SIZES[0]);
  for (const [pointer, window] of [["mouse", page], ["touch", finger]] as const) {
    await manyWaiting(window);
    await window.setViewportSize({ width: 390, height: 800 });
    await open(window, projectId, "screening", "&screeningTab=title_abstract");
    await expect(header(window).getByRole("button", { name: "Title & abstract 1,976", exact: true })).toBeVisible();
    for (const width of [390, 600, 640, 739, 740, 800, 810, 826, 1024]) {
      await setBarWidth(window, width);
      expect(await barFaults(window), `${pointer}, bar of ${width}`).toEqual([]);
      await expect(header(window).getByRole("button", { name: "Setup", exact: true })).toBeVisible();
      if (width < 740) continue;
      for (const view of ["Title & abstract", "Full text", "Duplicates", "To resolve"]) {
        const tab = header(window).getByRole("tab", { name: `${view} 1,976`, exact: true });
        await expect(tab, `${pointer}, bar of ${width}`).toBeVisible();
        expect(await isCut(tab.getByText(view, { exact: true })), `${pointer}, bar of ${width}: "${view}" is cut`).toBe(false);
      }
    }
  }
});

test("the views start at one place, whatever the view, and come back to it when the panel closes", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const screeningProject = await projectWithScreening(page);
  const tablet = await touchPage(browser, SIZES[2]);
  const phone = await touchPage(browser, SIZES[3]);
  for (const [size, window] of [["1440", page], ["820", tablet], ["390", phone]] as const) {
    await open(window, project(), "extraction");
    const start = await viewsStart(window);
    for (const [view, tab] of [["Dashboard", "dashboard"], ["Analysis", "analysis"], ["Form setup", "configuration"]] as const) {
      await chooseView(window, view);
      await expect(window).toHaveURL(new RegExp(`extractionTab=${tab}`));
      expect(await viewsStart(window), `Data extraction at ${size}, ${view}`).toBe(start);
    }

    await open(window, project(), "articles");
    const articles = await viewsStart(window);
    for (const view of ["Sources", "Articles"]) {
      await chooseView(window, view);
      await expect(window).toHaveURL(new RegExp(`articlesTab=${view.toLowerCase()}`));
      expect(await viewsStart(window), `Articles at ${size}, ${view}`).toBe(articles);
    }

    await open(window, screeningProject, "screening", "&screeningTab=title_abstract");
    const screening = await viewsStart(window);
    await expect(panelToggle(window)).toBeVisible();
    for (const pressed of ["true", "false"]) {
      await panelToggle(window).click();
      await expect(panelToggle(window)).toHaveAttribute("aria-pressed", pressed);
      // Docked, the panel narrows the bar, and the name's slot with it: the views never move away from it.
      const start = await viewsStart(window);
      if (pressed === "true") expect(start, `Screening at ${size}, panel open`).toBeLessThanOrEqual(screening);
      else expect(start, `Screening at ${size}, panel closed`).toBe(screening);
    }
    for (const [view, value] of [["Full text", "full_text"], ["Duplicates", "duplicates"], ["To resolve", "second_look"], ["Title & abstract 1", "title_abstract"]]) {
      await chooseView(window, view);
      await expect(window).toHaveURL(new RegExp(`screeningTab=${value}`));
      expect(await viewsStart(window), `Screening at ${size}, ${view}`).toBe(screening);
    }
  }
});

test("crossing 800, 740 and 600px keeps the page's nodes, text, scroll, panel and focus", async ({ page }) => {
  test.setTimeout(240_000);
  await loginViaUi(page);
  const projectId = await projectWithArticles(page);
  await page.setViewportSize({ width: 820, height: 900 });
  await open(page, projectId, "articles");
  // The PDF read makes the rows taller when it ends; after the scroll, the browser would move it to keep its place.
  await expect(page.getByRole("row").getByText("Add PDF")).toHaveCount(40);
  await page.getByRole("cell", { name: "Frame record 05", exact: true }).click();
  const panel = page.getByTestId("articles-shell-panel");
  await expect(panel).toBeVisible();

  const search = listSearch(page);
  await search.fill("Frame");
  const list = page.getByRole("table").locator("xpath=ancestor::*[contains(@class,'overflow-auto')][last()]");
  await list.evaluate((element) => element.scrollTo({ top: 200, behavior: "instant" }));
  await search.focus();
  const mark = (target: Locator) => target.evaluate((element) => element.setAttribute("data-e2e-same", ""));
  await mark(search);
  await mark(panelToggle(page));
  const across = async (widths: number[], held: Locator, check?: (where: string) => Promise<void>) => {
    for (const width of widths) {
      const where = `at ${width}`;
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await expect(held, where).toBeFocused();
      await expect(held, `${where}: the same node`).toHaveAttribute("data-e2e-same", "");
      await check?.(where);
    }
  };
  const listKept = async (where: string) => {
    await expect(search, where).toHaveValue("Frame");
    expect(await list.evaluate((element) => element.scrollTop), `${where}: scroll`).toBe(200);
    await expect(panel, where).toBeVisible();
  };
  await across([799, 780, 801, 820], search, listKept);
  await across([760, 720, 760], search, listKept);
  await page.setViewportSize({ width: 820, height: 900 });
  await panelToggle(page).focus();
  await across([799, 780, 801, 820], panelToggle(page), listKept);

  // Across 600 on Protocol: the articles list changes shell of its own accord at 640.
  await page.goto(`/projects/${projectId}?tab=protocol`);
  await page.getByLabel("Your question or idea").fill("Do statins help?");
  await page.getByRole("button", { name: "Fill it in myself" }).click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Unsaved title");
  await mark(title);
  const titleKept = (where: string) => expect(title, where).toHaveValue("Unsaved title");
  await across([799, 780, 801, 820, 601, 599, 601], title, titleKept);
});

test("the header folds at 800, 740 and 600, and its names stay", async ({ page }) => {
  await loginViaUi(page);
  await rememberSidebar(page, { collapsed: true });
  await open(page, project(), "extraction");
  const name = trail(page).getByText("E2E Test Project", { exact: true });
  const section = trail(page).getByText("Data extraction", { exact: true });
  const info = trail(page).getByRole("button", { name: "Extract data from every article with one form" });
  const tabs = header(page).getByRole("tablist", { name: "Extraction views" });
  const menu = header(page).getByRole("button", { name: "Worklist", exact: true });
  for (const width of [800, 799, 740, 739, 600, 599]) {
    const where = `bar of ${width}`;
    await setBarWidth(page, width);
    expect(await painted(name), `${where}: project name`).toBe(width >= 800);
    await expect(info, where).toBeVisible({ visible: width >= 740 });
    await expect(tabs, where).toBeVisible({ visible: width >= 600 });
    await expect(menu, where).toBeVisible({ visible: width < 600 });
    // Folded for the eye only.
    await expect(trail(page), where).toMatchAriaSnapshot(`
      - navigation "Breadcrumb":
        - text: /E2E Test Project.*Data extraction/
    `);
    expect(await painted(section), `${where}: section`).toBe(true);
    await expect(bell(page), where).toBeVisible();
  }

  await setBarWidth(page, 800);
  await open(page, project(), "settings");
  await page.getByLabel("Description", { exact: true }).first().fill("Edited, never saved");
  const save = header(page).getByRole("button", { name: "Save changes", exact: true });
  for (const width of [800, 799, 740, 739, 600, 599, 390]) {
    await setBarWidth(page, width);
    await expect(save, `bar of ${width}`).toBeVisible();
    expect(await painted(save.locator("span")), `bar of ${width}: Save's words`).toBe(width >= 740);
    expect(await barFaults(page), `bar of ${width}`).toEqual([]);
  }
});

test("the header repeats no name the sidebar shows, and says one that could not be read", async ({ page }) => {
  await loginViaUi(page);
  await rememberSidebar(page, { collapsed: false });
  await open(page, project(), "articles");
  const name = trail(page).getByText("E2E Test Project", { exact: true });
  await expect(name).toHaveCount(1);
  expect(await painted(name), "beside the open sidebar").toBe(false);
  await leftToggle(page).click();
  await expect.poll(() => painted(name), { message: "with the sidebar closed" }).toBe(true);
  await leftToggle(page).click();

  // The list read names the members it joins; the open project is a read of its own.
  await page.route(/\/rest\/v1\/projects\?.*project_members/, (route) => route.fulfill({ status: 500, json: { message: "down" } }));
  await page.reload();
  const failed = trail(page).getByText("Project name unavailable", { exact: true });
  await expect(failed).toBeVisible({ timeout: 30_000 });
  expect(await painted(failed)).toBe(true);
  await page.setViewportSize(SIZES[3]);
  await expect(bell(page)).toBeVisible();
  await expect(panelToggle(page)).toBeVisible();
});

test("focus is never dropped to the body by a toggle or a fold", async ({ page }) => {
  await loginViaUi(page);
  await open(page, project(), "articles");
  const entry = page.locator("#sidebar").getByRole("button", { name: "Articles", exact: true });
  await entry.focus();
  await page.keyboard.press("Control+b");
  await expect(leftToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(leftToggle(page)).toBeFocused();
  await listSearch(page).focus();
  await page.keyboard.press("Control+b");
  await expect(leftToggle(page)).toHaveAttribute("aria-pressed", "true");
  await settled(page);
  await expect(listSearch(page)).toBeFocused();

  // A name of 62 characters, cut in the bar: a cut crumb is a Tab stop, and folds with the focus on it.
  const longName = `${uniqueName("frame")} multicentre cohort of heart failure readmission`.slice(0, 62).padEnd(62, "x");
  await page.goto("/");
  const projectId = await createProject(page, longName);
  await rememberSidebar(page, { collapsed: true });
  const crumb = trail(page).getByText(longName, { exact: true });
  const focusCrumb = async () => {
    await crumb.focus();
    await expect(crumb).toBeFocused();
  };
  await page.setViewportSize({ width: 1100, height: 800 });
  await open(page, projectId, "extraction");
  await expect(crumb).toBeVisible();
  expect(await isCut(crumb), "the long name is cut").toBe(true);
  expect(await isCut(trail(page).getByText("Data extraction", { exact: true })), "the section is whole: the name gives way").toBe(false);
  await focusCrumb();
  await page.keyboard.press("Control+b");
  await expect(leftToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(leftToggle(page)).toBeFocused();
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 801, height: 800 });
  await settled(page);
  await focusCrumb();
  await page.setViewportSize({ width: 799, height: 800 });
  await expect(hamburger(page)).toBeFocused();
});

test("targets: 24px for a mouse, 44px for a finger", async ({ page, browser }) => {
  await loginViaUi(page);
  const finger = await touchPage(browser, SIZES[1]);
  /** The painted box, and the box that answers: `::after` of ui/touch.ts included. */
  const sizes = (target: Locator) =>
    target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const after = getComputedStyle(element, "::after");
      const grown = after.position === "absolute";
      return {
        painted: Math.min(box.width, box.height),
        hit: Math.min(
          Math.max(box.width, grown ? parseFloat(after.width) || 0 : 0),
          Math.max(box.height, grown ? parseFloat(after.height) || 0 : 0),
        ),
      };
    });
  for (const [window, least] of [[page, 24], [finger, 44]] as const) {
    await open(window, project(), "articles");
    for (const width of [1280, 390]) {
      await window.setViewportSize({ width, height: 800 });
      await settled(window);
      for (const target of [bell(window), panelToggle(window), width >= 1024 ? leftToggle(window) : hamburger(window)]) {
        const size = await sizes(target);
        expect(size.painted, `${target} painted at ${width}`).toBeGreaterThanOrEqual(24);
        expect(size.hit, `${target} answers at ${width}`).toBeGreaterThanOrEqual(least);
      }
    }
  }
});

test("every sidebar entry opens", async ({ page }) => {
  test.setTimeout(120_000);
  const crashes: string[] = [];
  page.on("pageerror", (error) => crashes.push(error.message));
  await loginViaUi(page);
  await open(page, project(), "overview");
  const nav = page.locator("#sidebar nav");
  const labels = await nav.locator("button:not([aria-expanded])").evaluateAll((buttons) =>
    buttons.map((button) => (button.querySelector("span")?.textContent ?? button.textContent ?? "").trim()),
  );
  const known = new Map<string, string>(SECTIONS);
  // Seven sections and the five parts of the protocol.
  expect(labels).toHaveLength(12);
  for (const [index, label] of labels.entries()) {
    await nav.locator("button:not([aria-expanded])").nth(index).click();
    const tab = known.get(label) ?? "protocol";
    await expect(page, label).toHaveURL(new RegExp(`[?&]tab=${tab}(&|$)`));
    // Search is a view of its own; the other parts are places in the protocol.
    await expect(trail(page), label).toContainText(tab === "protocol" && label !== "Search" ? "Protocol" : label);
    await expect(page.locator("main").first(), label).not.toBeEmpty();
    await settled(page);
    await expect(page.getByText("Something went wrong"), label).toHaveCount(0);
  }
  expect(crashes).toEqual([]);
});

test("only the page body scrolls: the frame and the document stay where they are", async ({ page }) => {
  await loginViaUi(page);
  // The start page of an empty protocol is taller than this window, hidden labels included.
  const projectId = await createProject(page, uniqueName("frame scroll"));
  await page.setViewportSize({ width: 1210, height: 400 });
  await open(page, projectId, "protocol");
  await expect(page.getByRole("button", { name: "Fill it in myself" })).toBeAttached();

  // What focus or a soft keyboard does to a box that clips but can still be scrolled.
  const moved = await page.evaluate(() => {
    const frame = document.querySelector('[data-testid="app-shell"]')!;
    frame.scrollTop = 1_000;
    window.scrollTo(0, 1_000);
    return { frame: frame.scrollTop, document: window.scrollY };
  });
  expect(moved).toEqual({ frame: 0, document: 0 });
  await expect(header(page)).toBeInViewport({ ratio: 1 });
});
