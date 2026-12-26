/** Drawn: neither the element nor an ancestor is `display: none`, which is how the header folds a control at a narrow width. */
export function isShown(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}
