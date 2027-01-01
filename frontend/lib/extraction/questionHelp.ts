/** Case, spacing and closing punctuation do not make a text say something new. */
const plain = (text: string) => text.trim().replace(/\s+/g, ' ').replace(/[\s.?:]+$/, '').toLowerCase();

/** A question's description, or null when it only repeats the question. */
export function questionHelp(label: string, description: string | null | undefined): string | null {
  return description && plain(description) !== plain(label) ? description : null;
}
