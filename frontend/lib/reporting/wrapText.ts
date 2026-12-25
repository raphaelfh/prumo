/**
 * Wraps a line of an exported figure to a width. An SVG file cannot measure its
 * own text, so the widths are Arial's (and Helvetica's) advance widths, in
 * thousandths of an em, for the printable ASCII characters from space to `~`.
 */
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** An accented letter is as wide as its base; anything else unknown counts a full em. */
function glyphWidth(char: string): number {
  return ASCII_WIDTHS[char.normalize('NFD').charCodeAt(0) - 32] ?? 1000;
}

function textWidth(text: string, fontSize: number): number {
  return (Array.from(text).reduce((sum, char) => sum + glyphWidth(char), 0) * fontSize) / 1000;
}

/** Breaks between words, and inside a word only when the word alone is wider than the line. */
export function wrapText(text: string, width: number, fontSize: number): string[] {
  if (textWidth(text, fontSize) <= width) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (textWidth(joined, fontSize) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of Array.from(word)) {
      if (line && textWidth(line + char, fontSize) > width) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  return line ? [...lines, line] : lines;
}
