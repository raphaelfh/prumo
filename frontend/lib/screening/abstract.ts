/**
 * Splits a structured abstract (PubMed writes `LABEL: text` paragraphs) into
 * labelled sections. Anything that is not clearly structured stays plain text,
 * so prose such as "Note: ..." or an inline "BACKGROUND: ... METHODS: ..." is
 * never broken into a misleading section list.
 */
export interface AbstractSection {
  label: string | null;
  text: string;
  /** Where the text begins in the abstract as stored. */
  start: number;
}

const LABEL = /^([A-Z][A-Z0-9 ,/&()'-]{0,39}):\s+/;

/** The texts an abstract is drawn as, without its labels. */
export function abstractTexts(raw: string | null): string[] {
  if (!raw) return [];
  return parseStructuredAbstract(raw)?.map((section) => section.text) ?? [raw];
}

/** null → render the raw abstract as plain text. */
export function parseStructuredAbstract(raw: string): AbstractSection[] | null {
  const sections: AbstractSection[] = [];
  for (const {0: line, index} of raw.matchAll(/[^\n]+/g)) {
    const part = line.trim();
    if (part === '') continue;
    const at = index + line.indexOf(part);
    const match = LABEL.exec(part);
    if (match) {
      sections.push({label: match[1].trim(), text: part.slice(match[0].length), start: at + match[0].length});
    } else if (sections.length === 0) {
      sections.push({label: null, text: part, start: at});
    } else {
      return null;
    }
  }

  const labelled = sections.filter((section) => section.label !== null).length;
  return labelled >= 2 ? sections : null;
}
