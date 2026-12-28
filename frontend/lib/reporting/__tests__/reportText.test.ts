import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {reportAsMarkdown, reportAsText} from '@/lib/reporting/reportText';
import {buildSearchReport, type ReportItem} from '@/lib/reporting/searchReport';
import {FULL_REPORT, pubmedRun, reportRead} from '@/test/helpers/searchReport';

const HEAD = {title: FULL_REPORT.title, date: 'Dec 28, 2026'};
const REPORT = buildSearchReport(FULL_REPORT);
const GOLDEN = resolve(process.cwd(), 'frontend/lib/reporting/__tests__/searchReport.golden.txt');

const facts = (items: ReportItem[]): ReportItem[] =>
  items.flatMap((item) => (item.kind === 'entry' ? facts(item.items) : [item]));

describe('reportAsMarkdown', () => {
  it('writes a full project as the golden file, byte for byte', () => {
    expect(reportAsMarkdown(HEAD, REPORT)).toBe(readFileSync(GOLDEN, 'utf8'));
  });

  it.each([
    ['a', '```\na\n```'],
    ['a ``` b', '````\na ``` b\n````'],
    ['a ````` b ``', '``````\na ````` b ``\n``````'],
  ])('a query stands in a fence longer than any run in it: %s', (query_text, fenced) => {
    const report = buildSearchReport(reportRead({searches: [pubmedRun({query_text})]}));
    expect(reportAsMarkdown(HEAD, report)).toContain(`\n\n${fenced}\n\n`);
  });

  it.each([
    ['- a', '- \\- a'],
    ['---', '- \\---'],
    ['+ a', '- \\+ a'],
    ['12. a', '- 12\\. a'],
    ['3) a', '- 3\\) a'],
    ['1.5 mg', '- 1.5 mg'],
    ['    a', '- a'],
    ['# a \\ {b} ~c~ & d', '- \\# a \\\\ \\{b\\} \\~c\\~ \\& d'],
  ])('a line of the protocol stays one line of a list: %s', (other_methods, line) => {
    expect(reportAsMarkdown(HEAD, buildSearchReport(reportRead({other_methods}))).split('\n')).toContain(line);
  });
});

describe('a web address in Markdown', () => {
  const written = (other_methods: string) =>
    reportAsMarkdown(HEAD, buildSearchReport(reportRead({other_methods}))).split('\n').find((line) => /10\.1|who/.test(line));

  it.each([
    ['See https://doi.org/10.1007/978-1_4.', '- See <https://doi.org/10.1007/978-1_4>.'],
    ['a_b HTTP://x.org/10.1?a=1&b=2#c_d e_f', '- a\\_b <HTTP://x.org/10.1?a=1&b=2#c_d> e\\_f'],
    ['(https://x.org/10.1016/S0140(05)67_8), and', '- (<https://x.org/10.1016/S0140(05)67_8>), and'],
    ['https://x.org/10.1/a<b>_', '- <https://x.org/10.1/a>\\<b\\>\\_'],
    // A closing bracket or quote that the address did not open is the sentence's.
    ['[https://x.org/10.1_1]', '- \\[<https://x.org/10.1_1>\\]'],
    ['{https://x.org/10.1_1}.', '- \\{<https://x.org/10.1_1>\\}.'],
    ['[(https://x.org/10.1_1)].', '- \\[(<https://x.org/10.1_1>)\\].'],
    ['[https://x.org/10.1](https://b.org/c_d)', '- \\[<https://x.org/10.1>\\](<https://b.org/c_d>)'],
    ['\u201chttps://x.org/10.1_1\u201d, \u00abhttps://x.org/10.1\u00bb', '- \u201c<https://x.org/10.1_1>\u201d, \u00ab<https://x.org/10.1>\u00bb'],
    ['https://x.org/10.1?a[0]=1&b={c}', '- <https://x.org/10.1?a[0]=1&b={c}>'],
    // Without a scheme it stays text: a link made of it would hold the escapes.
    ['www.who.int/a_b', '- www\\.who.int/a\\_b'],
    ['_www.who.int/a_b_', '- \\_www\\.who.int/a\\_b\\_'],
  ])('%s', (text, line) => {
    expect(written(text)).toBe(line);
  });
});

describe('reportAsText', () => {
  const text = reportAsText(HEAD, REPORT);
  // What the escapes hide is put back, so that both are asked for the same words.
  const markdown = reportAsMarkdown(HEAD, REPORT).replace(/\\([\\`*_{}[\]<>|#~&.)+-])/g, '$1');

  it('has the same facts as the Markdown, and every one of them', () => {
    const all = REPORT.sections.flatMap(({title, items}) => [title, ...facts(items).map((item) => ('text' in item ? item.text : ''))]);
    expect(all.length).toBeGreaterThan(40);
    for (const fact of all) {
      expect(text).toContain(fact);
      expect(markdown).toContain(fact.startsWith('(asthma') ? fact : fact.replace(/\n/g, ' '));
    }
    for (const whole of [text, markdown]) {
      expect(whole).toContain('Generated from prumo on Dec 28, 2026; figures as of that date.');
      expect(whole.split(REPORT.note)).toHaveLength(2);
      expect(whole.trimEnd().endsWith(REPORT.closing)).toBe(true);
    }
  });

  it('a gap stands in neither', () => {
    expect(REPORT.gaps.length).toBeGreaterThan(4);
    for (const gap of REPORT.gaps) {
      expect(text).not.toContain(gap.text);
      expect(markdown).not.toContain(gap.text);
    }
  });

  it('a rule stands before the total and before the closing line, so neither reads as a part of what is above', () => {
    expect(text).toContain(`\n\n---\n\nRecords identified: 877.\n${REPORT.note}\n\n`);
    expect(text.endsWith(`\n\n---\n\n${REPORT.closing}\n`)).toBe(true);
    expect(text.split('\n---\n')).toHaveLength(3);
  });

  it('starts with what it is, and escapes nothing', () => {
    expect(text.startsWith(`${HEAD.title}\n\nGenerated from prumo on `)).toBe(true);
    expect(text).toContain('Peer reviewed by A*B_[x](y) on');
    expect(text).not.toContain('\\');
  });
});
