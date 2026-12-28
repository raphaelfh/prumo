/** The search report as plain text and as Markdown: two drawings of one document, with no fact of their own. */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {ReportItem, SearchReport} from '@/lib/reporting/searchReport';

export interface ReportHead {
  title: string;
  date: string;
}

interface Drawing {
  title: (level: number, text: string) => string;
  line: (text: string) => string;
  query: (label: string, text: string) => string[];
}

/** Before what stands after the last entry or section, so that it does not read as a part of it. */
const RULE = '---';

/** The line under the title: what the copy is, and of when. */
export const generatedLine = (date: string): string => fill(t('searchReport', 'generated'), {date});

function blocksOf(items: ReportItem[], level: number, draw: Drawing): string[] {
  const blocks: string[] = [];
  let previous: ReportItem['kind'] | null = null;
  for (const item of items) {
    if (item.kind === 'entry') {
      blocks.push(draw.title(level, item.title), ...blocksOf(item.items, level + 1, draw));
    } else if (item.kind === 'query') {
      blocks.push(...draw.query(item.label, item.text));
    } else if (previous === 'line') {
      blocks.push(`${blocks.pop()}\n${draw.line(item.text)}`);
    } else {
      if (previous === 'entry') blocks.push(RULE);
      blocks.push(draw.line(item.text));
    }
    previous = item.kind;
  }
  return blocks;
}

function drawReport(head: ReportHead, report: SearchReport, draw: Drawing): string {
  const sections = report.sections.flatMap(({id, title, items}) => {
    const noted: ReportItem[] = id === 'sources' ? [...items, {kind: 'line', text: report.note}] : items;
    return [draw.title(2, title), ...blocksOf(noted, 3, draw)];
  });
  const blocks = [draw.title(1, head.title), generatedLine(head.date), ...sections, RULE, report.closing];
  return `${blocks.join('\n\n')}\n`;
}

export function reportAsText(head: ReportHead, report: SearchReport): string {
  return drawReport(head, report, {
    title: (_level, text) => text,
    line: (text) => text,
    query: (label, text) => [`${label}:`, text],
  });
}

/** Where a bracket closes that the text did not open, else its end. */
function endOfOpened(text: string): number {
  const open: Record<string, number> = {')': 0, ']': 0, '}': 0};
  const closing: Record<string, string> = {'(': ')', '[': ']', '{': '}'};
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char in closing) open[closing[char]] += 1;
    else if (char in open && --open[char] < 0) return at;
  }
  return text.length;
}

/** The address without what is the sentence's: a bracket it did not open and all after it, and the marks at its end. */
const addressIn = (found: string): string =>
  found.slice(0, endOfOpened(found)).replace(/[.,;:!?'"*_~\u2018\u2019\u201c\u201d\u00ab\u00bb\u2026]+$/, '');

const escapedWords = (text: string): string =>
  text
    .replace(/[\\`*_{}[\]<>|#~&]/g, '\\$&')
    // Else it becomes a link that holds the escapes. One can begin after `_`, which is no word's end.
    .replace(/(?:\b|_)www\./gi, (www) => www.replace('.', '\\.'));

/** A web address stands in `<>`, where nothing is escaped: an escape in it would break the link. */
function escapedText(text: string): string {
  const found = /https?:\/\/[^\s<>]+/i.exec(text);
  if (!found) return escapedWords(text);
  const address = addressIn(found[0]);
  const end = found.index + address.length;
  return `${escapedWords(text.slice(0, found.index))}<${address}>${escapedText(text.slice(end))}`;
}

/** One line of Markdown that shows the text as it was written. */
const escaped = (text: string): string =>
  escapedText(text.replace(/\s*[\n\r\u2028\u2029]+\s*/g, ' ').trim())
    // What would begin a list or a rule.
    .replace(/^[-+]/, '\\$&')
    .replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2');

/** The query as it is, in a fence longer than any run of backticks in it. */
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

export function reportAsMarkdown(head: ReportHead, report: SearchReport): string {
  return drawReport(head, report, {
    title: (level, text) => `${'#'.repeat(level)} ${escaped(text)}`,
    line: (text) => `- ${escaped(text)}`,
    query: (label, text) => [`${label}:`, fenced(text)],
  });
}
