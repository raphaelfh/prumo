/** What the protocol flows measure on a phone, once nothing is moving. */
import { expect, type Page } from "@playwright/test";

/** Nothing is moving or fading; a spinner that never ends does not count. */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity),
  );
}

/**
 * Nothing scrolls sideways, the project view's scroller included, and every visible button's,
 * link's, option's and menu item's hit box under these roots, the transparent `::after` box of
 * ui/touch.ts included, is 44px both ways. The page scrolls inside its own `main`, so the document
 * never gets wider: no `main` may be wider than its own box, nor may a list or a menu, which are
 * portalled and clipped. The board's columns scroll sideways in their own container on purpose,
 * which is neither.
 */
export async function expectFitsPhone(page: Page, where: string, roots: string[]): Promise<void> {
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
    // The project view's own scroller, which holds the board too.
    const view = [...document.querySelectorAll("div.flex-col > div.flex-1.overflow-y-auto")];
    const overflowing = [...view, ...document.querySelectorAll("main, [role='listbox'], [role='menu']")]
      .filter((root) => root.scrollWidth > root.clientWidth)
      .map((root) => `${root.tagName}: ${root.scrollWidth} > ${root.clientWidth}`);
    return { small, overflowing, views: view.length, roots: measured.length, wider: document.documentElement.scrollWidth - window.innerWidth };
  }, roots);
  expect(found.views, `${where}: the project view's scroller`).toBe(1);
  expect(found.roots, `${where}: nothing to measure`).toBeGreaterThan(0);
  expect(found.wider, `${where}: pixels wider than the screen`).toBeLessThanOrEqual(0);
  expect(found.overflowing, `${where}: wider than its own box`).toEqual([]);
  expect(found.small, `${where}: targets under 44px`).toEqual([]);
}
