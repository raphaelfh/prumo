import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Walk an open menu or list with ArrowDown until `item` has the focus. It moves the focus in a
 * timer after the key, so each press waits for the last one to land: pressing again too early
 * runs past the item on a slow machine.
 */
export async function arrowDownTo(page: Page, item: Locator): Promise<void> {
  await expect(page.locator('[role="menuitem"]:focus, [role="option"]:focus')).toBeVisible();
  for (let presses = 0; presses < 20; presses++) {
    if (await item.evaluate((element) => element === document.activeElement)) return;
    const before = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction((last) => document.activeElement !== last, before, { timeout: 10_000 });
  }
  await expect(item, "ArrowDown never reached it").toBeFocused();
}
