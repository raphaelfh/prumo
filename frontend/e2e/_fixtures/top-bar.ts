/** The shell's top bar as painted: set to a width, and what is wrong with it. */
import { expect, type Page } from "@playwright/test";

import { settled } from "./settled";

export { settled };

/** The window set so that the top bar is `target` px wide, whatever the sidebar takes of it. */
export async function setBarWidth(page: Page, target: number): Promise<void> {
  const header = page.locator("header");
  const measure = () => header.evaluate((element) => ({ bar: element.getBoundingClientRect().width, inner: window.innerWidth }));
  await settled(page);
  // Twice: crossing 1024 brings the sidebar in or takes it away.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { bar, inner } = await measure();
    await page.setViewportSize({ width: Math.round(target + inner - bar), height: 800 });
  }
  await expect.poll(async () => (await measure()).bar, { message: `bar of ${target}px` }).toBe(target);
  await settled(page);
}

/**
 * What is wrong with the bar as painted: it scrolls, a control leaves it, a control's text is cut,
 * two controls cover each other, or a pinned toggle covers something of the bar or of the sidebar's
 * first row. A long project name may be cut, except where `wholeCrumbs` asks for every crumb whole
 * (a phone, where only the section is painted). `section` is the name that must be there and whole.
 */
export async function barFaults(page: Page, { wholeCrumbs = false, section }: { wholeCrumbs?: boolean; section?: string } = {}): Promise<string[]> {
  await settled(page);
  return page.evaluate(({ whole, name }) => {
    const header = document.querySelector("header")!;
    const bar = header.getBoundingClientRect();
    const painted = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== "hidden";
    };
    const nameOf = (element: Element) => element.getAttribute("aria-label") || (element.textContent ?? "").trim() || element.tagName;
    const meet = (one: Element, other: Element) => {
      const a = one.getBoundingClientRect();
      const b = other.getBoundingClientRect();
      return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    };
    const controls = [...header.querySelectorAll("button, a, [role=tab]")].filter(painted);
    const crumbs = [...header.querySelectorAll("nav span, nav p, nav a")].filter(
      (element) => element.children.length === 0 && (element.textContent ?? "").trim() !== "" && painted(element),
    );
    const faults: string[] = [];
    if (header.scrollWidth > header.clientWidth) faults.push(`the bar scrolls: ${header.scrollWidth} > ${header.clientWidth}`);
    controls.forEach((control, at) => {
      const box = control.getBoundingClientRect();
      if (box.left < bar.left - 0.5 || box.right > bar.right + 0.5) faults.push(`${nameOf(control)} leaves the bar`);
      // A button's transparent hit box widens its scroll size: only what clips can cut a name.
      for (const part of control.closest("nav") ? [] : [control, ...control.querySelectorAll("*")]) {
        if (getComputedStyle(part).overflowX !== "visible" && painted(part) && part.scrollWidth > part.clientWidth + 1) {
          faults.push(`${nameOf(control)} is cut`);
        }
      }
      for (const other of controls.slice(at + 1)) {
        if (!control.contains(other) && !other.contains(control) && meet(control, other)) faults.push(`${nameOf(control)} over ${nameOf(other)}`);
      }
    });
    for (const crumb of crumbs) {
      if (whole && crumb.scrollWidth > crumb.clientWidth + 1) faults.push(`crumb "${crumb.textContent}" is a stub of ${crumb.clientWidth}px`);
      for (const control of controls) {
        if (!control.contains(crumb) && !crumb.contains(control) && meet(crumb, control)) faults.push(`crumb "${crumb.textContent}" under ${nameOf(control)}`);
      }
    }
    if (name !== undefined) {
      const crumb = crumbs.find((element) => element.textContent === name);
      const words = document.createRange();
      if (crumb) words.selectNodeContents(crumb);
      // Not by scrollWidth, which is rounded: a tenth of a pixel too little already paints an ellipsis.
      const missing = crumb ? words.getBoundingClientRect().width - crumb.getBoundingClientRect().width : Infinity;
      if (missing > 0.05) faults.push(`the section "${name}" is cut by ${missing.toFixed(1)}px`);
    }
    const row = [...document.querySelectorAll("#sidebar button, #sidebar a, #sidebar h2, #sidebar span")].filter(
      (element) => painted(element) && element.getBoundingClientRect().top < 48,
    );
    for (const pin of document.querySelectorAll('[data-testid^="pinned-toggle-"] button')) {
      if (!painted(pin)) continue;
      for (const element of [...controls, ...crumbs, ...row]) if (meet(pin, element)) faults.push(`${nameOf(pin)} over ${nameOf(element)}`);
    }
    return [...new Set(faults)];
  }, { whole: wholeCrumbs, name: section });
}
