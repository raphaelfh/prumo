/**
 * The autosave dirty diff, extracted as a pure function so it can be unit
 * tested in isolation.
 *
 * A coord's fingerprint is the `[value, aiLink]` tuple (D0): a coord is dirty
 * when the tuple differs from what is stored. Including the link is what
 * records an adoption whose value is byte-identical to what is already
 * persisted — the human selection event must still append a linked decision
 * (constitution §IX); a value-only diff would silently drop it.
 *
 * What is stored is the last tuple this client wrote (`lastSaved`), while the
 * baseline is still the one it was written over. Otherwise it is the baseline:
 * the form has since taken in that write, or a newer answer from another tab.
 * Consulting a baseline the client has overwritten would drop a re-entered
 * mount value; consulting a write another tab has overwritten would write the
 * newer answer a second time.
 */

/** What the server holds per `coordKey`, as the form last knew it; `head` is the decision that holds it. */
export type Baseline = Readonly<Record<string, { value: unknown; link?: string | null; head?: string | null }>>;

/** A tuple this client wrote, and the `head` of the baseline it was written over. */
export interface Written {
  print: string;
  over: string | null | undefined;
}

export function fingerprintCoord(value: unknown, link: string | null | undefined): string {
  return JSON.stringify([value ?? null, link ?? null]);
}

export function selectDirtyEntries(
  values: Record<string, unknown>,
  lastSaved: Record<string, Written>,
  baseline: Baseline,
  linkByKey: Record<string, string> = {},
): Array<[string, unknown]> {
  const dirty: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(values)) {
    // Skip never-touched fields; null / '' are deliberate clears and persist.
    if (value === undefined) continue;
    const written = lastSaved[key];
    const loaded = baseline[key];
    const stored =
      written && written.over === loaded?.head
        ? written.print
        : loaded && loaded.value !== undefined
          ? fingerprintCoord(loaded.value, loaded.link)
          : undefined;
    if (stored !== fingerprintCoord(value, linkByKey[key])) dirty.push([key, value]);
  }
  return dirty;
}
