/** What the protocol flows measure on a phone, once nothing is moving. */
import { expect, type Browser, type Page } from "@playwright/test";

import { loadE2EEnv } from "./env";
import { made } from "./new-project";
import { settled } from "./settled";

export { settled };

/**
 * Nothing scrolls sideways, the project view's scroller included, and every visible button's,
 * link's, option's and menu item's hit box under these roots, the transparent `::after` box of
 * ui/touch.ts included, is 44px both ways. The page scrolls inside its own `main`, so the document
 * never gets wider: no `main` may be wider than its own box, nor may a list, a menu or a dialog and
 * its parts, which are portalled and clipped. The board's columns scroll sideways in their own container on purpose,
 * which is neither. The start box scrolls inside the project view: a flow on it says `views` is 2.
 */
export async function expectFitsPhone(page: Page, where: string, roots: string[], views = 1): Promise<void> {
  await settled(page);
  const found = await page.evaluate((scopes) => {
    const small: string[] = [];
    const targets = `:is(${scopes.join(",")}) :is(button, a[href], [role='button'], [role='option'], [role='menuitem'])`;
    for (const element of document.querySelectorAll(targets)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(element).visibility === "hidden") continue;
      const after = getComputedStyle(element, "::after");
      const grown = after.position === "absolute";
      const width = Math.max(box.width, grown ? parseFloat(after.width) || 0 : 0);
      const height = Math.max(box.height, grown ? parseFloat(after.height) || 0 : 0);
      if (width < 43.5 || height < 43.5) {
        const name = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 40);
        small.push(`${name || element.tagName} ${Math.round(width)}x${Math.round(height)}`);
      }
    }
    const measured = [...document.querySelectorAll(scopes.join(","))];
    // The project view's own scroller, which holds the board too, and a dialog's body (`overlayBody`), which is `flex-auto`.
    const view = [...document.querySelectorAll("div.flex-col > div:is(.flex-1, .flex-auto).overflow-y-auto")];
    const overflowing = [...view, ...document.querySelectorAll("main, [role='listbox'], [role='menu'], :is([role='dialog'], [role='alertdialog']), :is([role='dialog'], [role='alertdialog']) > div")]
      .filter((root) => root.scrollWidth > root.clientWidth)
      .map((root) => `${root.tagName}: ${root.scrollWidth} > ${root.clientWidth}`);
    return { small, overflowing, views: view.length, roots: measured.length, wider: document.documentElement.scrollWidth - window.innerWidth };
  }, roots);
  expect(found.views, `${where}: the project view's scroller`).toBe(views);
  expect(found.roots, `${where}: nothing to measure`).toBeGreaterThan(0);
  expect(found.wider, `${where}: pixels wider than the screen`).toBeLessThanOrEqual(0);
  expect(found.overflowing, `${where}: wider than its own box`).toEqual([]);
  expect(found.small, `${where}: targets under 44px`).toEqual([]);
}

/** A touch window: `pointer: coarse` matches in it, whatever its size. */
export async function touchPage(browser: Browser, width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl, viewport: { width, height }, isMobile: true, hasTouch: true });
  made.windows.add(context);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return page;
}

/** What reaches past the right or left edge of the window inside `main`: a scroller would hide it from the page's width. */
export async function pastTheEdges(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("main *")]
      // The section strip scrolls sideways on purpose.
      .filter((element) => !element.closest("nav"))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 1 && (rect.left < -0.5 || rect.right > window.innerWidth + 0.5);
      })
      .map((element) => `${element.tagName} ${(element.textContent ?? "").slice(0, 30)}`)
      .slice(0, 5),
  );
}
