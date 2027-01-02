import {describe, expect, it} from 'vitest';

import {convertFromPubmed, fingerprint, isTarget, MARK, type Target} from '@/lib/search/convert/convert';
import {SEARCH_SOURCES} from '@/lib/search/sources';

const TARGETS: Target[] = ['embase', 'central', 'scopus', 'wos', 'lilacs'];

function converted(text: string, target: Target): string {
  const result = convertFromPubmed(text, target);
  if (!result.ok) throw new Error(`Not read near "${result.near}"`);
  return result.query;
}
const all = (text: string) => TARGETS.map((target) => converted(text, target));
const near = (text: string, target: Target = 'embase') => {
  const result = convertFromPubmed(text, target);
  return result.ok ? `converted: ${result.query}` : result.near;
};

describe('the table of the spec', () => {
  // In the order of TARGETS.
  it.each<[string, string[]]>([
    ['"heart attack"[tiab]', [
      "'heart attack':ti,ab,kw", '"heart attack":ti,ab,kw', 'TITLE-ABS-KEY("heart attack")', 'TS=("heart attack")', 'tw:"heart attack"',
    ]],
    ['"heart attack*"[tiab]', [
      "'heart attack*':ti,ab,kw", '(heart NEXT attack*):ti,ab,kw', 'TITLE-ABS-KEY("heart attack*")', 'TS=("heart attack*")', 'tw:(heart AND attack*)',
    ]],
    ['statin*[ti]', ['statin*:ti', 'statin*:ti', 'TITLE(statin*)', 'TI=(statin*)', 'ti:statin*']],
    ['statin[ab]', ['statin:ab', 'statin:ab', 'ABS(statin)', 'AB=(statin)', 'ab:statin']],
    ['statin[ot]', ['statin:kw', 'statin:kw', 'AUTHKEY(statin)', 'AK=(statin)', 'tw:statin']],
    ['"a b"[tiab:~2]', [
      '(a NEAR/3 b):ti,ab,kw', '(a NEAR/3 b):ti,ab,kw', 'TITLE-ABS-KEY(a W/2 b)', 'TS=(a NEAR/2 b)', 'tw:(a AND b)',
    ]],
    ['"X"[mh]', ["'x'/exp", '[mh "X"]', 'TITLE-ABS-KEY(x)', 'TS=(x)', 'mh:"X"']],
    ['"X"[mh:noexp]', ["'x'/de", '[mh ^"X"]', 'TITLE-ABS-KEY(x)', 'TS=(x)', 'mh:"X"']],
    ['"X"[majr]', ["'x'/exp/mj", '[mh "X" [mj]]', 'TITLE-ABS-KEY(x)', 'TS=(x)', 'mj:"X"']],
    ['"X"[majr:noexp]', ["'x'/mj", '[mh ^"X" [mj]]', 'TITLE-ABS-KEY(x)', 'TS=(x)', 'mj:"X"']],
    ['a[tiab] NOT b[tiab]', [
      'a:ti,ab,kw NOT b:ti,ab,kw', 'a:ti,ab,kw NOT b:ti,ab,kw', 'TITLE-ABS-KEY(a) AND NOT TITLE-ABS-KEY(b)', 'TS=(a) NOT TS=(b)', 'tw:a AND NOT tw:b',
    ]],
  ])('%s', (text, expected) => {
    expect(all(text)).toEqual(expected);
  });

  it('terms of one OR share their field where the site allows it', () => {
    expect(all('(a[tiab] OR b[ti] OR "c d"[tiab] OR "e f"[tiab:~0] OR "X"[mh] OR "Y"[mh])')).toEqual([
      "a:ti,ab,kw OR b:ti OR 'c d':ti,ab,kw OR (e NEAR/1 f):ti,ab,kw OR 'x'/exp OR 'y'/exp",
      'a:ti,ab,kw OR b:ti OR "c d":ti,ab,kw OR (e NEAR/1 f):ti,ab,kw OR [mh "X"] OR [mh "Y"]',
      'TITLE-ABS-KEY(a OR "c d" OR (e W/0 f) OR x OR y) OR TITLE(b)',
      'TS=(a OR "c d" OR (e NEAR/0 f) OR x OR y) OR TI=(b)',
      'tw:(a OR "c d" OR (e AND f)) OR ti:b OR mh:("X" OR "Y")',
    ]);
  });

  it('a heading turned to words is in reading order, and the same words are written once', () => {
    expect(converted('"Arthroplasty, Replacement"[mh] OR "replacement arthroplasty"[tiab]', 'scopus')).toBe(
      'TITLE-ABS-KEY("replacement arthroplasty")',
    );
    expect(converted('"1,2-Dipalmitoylphosphatidylcholine"[mh]', 'wos')).toBe('TS=("1,2-dipalmitoylphosphatidylcholine")');
  });
});

describe('a heading on a site without headings', () => {
  const LIST = '"Health Knowledge, Attitudes, Practice"[mh]';

  it('of three parts or more is its parts joined by AND', () => {
    expect(converted(LIST, 'scopus')).toBe('TITLE-ABS-KEY("health knowledge" AND attitudes AND practice)');
    expect(converted(LIST, 'wos')).toBe('TS=("health knowledge" AND attitudes AND practice)');
    expect(converted('"Arthroplasty, Replacement, Knee"[majr:noexp]', 'wos')).toBe('TS=(arthroplasty AND replacement AND knee)');
  });

  it('stands in parentheses among the terms of its field', () => {
    expect(converted(`${LIST} OR a[tiab]`, 'scopus')).toBe('TITLE-ABS-KEY(("health knowledge" AND attitudes AND practice) OR a)');
    expect(converted(`a[tiab] OR ${LIST}`, 'wos')).toBe('TS=(a OR ("health knowledge" AND attitudes AND practice))');
  });

  it('loses its "as topic", which no author writes', () => {
    expect(converted('"Randomized Controlled Trials as Topic"[mh]', 'scopus')).toBe('TITLE-ABS-KEY("randomized controlled trials")');
    expect(converted('"Clinical Trials, Phase III as Topic"[mh]', 'wos')).toBe('TS=("phase iii clinical trials")');
    expect(converted('"Clinical Trials as Topic"[mh]', 'embase')).toBe("'clinical trials as topic'/exp");
  });

  const CHECK_TAGS = [
    'Adult', 'Aged', 'Middle Aged', 'Young Adult', 'Adolescent', 'Child', 'Child, Preschool', 'Infant', 'Infant, Newborn', 'Male', 'Female', 'Pregnancy',
  ];
  it.each([...CHECK_TAGS, 'Aged, 80 and over', 'Human', 'Animal'])('%s is a mark when it would narrow', (name) => {
    const tag = `"${name}"[mh]`;
    const mark = `⟦not converted: ${tag}⟧`;
    expect(converted(`a[ti] AND ${tag}`, 'wos')).toBe(`TI=(a) AND ${mark}`);
    expect(converted(`a[ti] AND (${tag} OR "Female"[majr] OR english[la])`, 'scopus')).toBe(
      `TITLE(a) AND (${mark} OR ⟦not converted: "Female"[majr]⟧ OR ⟦not converted: english[la]⟧)`,
    );
    expect(converted(`b[ti] OR (a[ti] AND ${tag})`, 'wos')).toBe(`TI=(b) OR (TI=(a) AND ${mark})`);
  });
  it('a check tag beside another term of an OR only adds records, so it is words', () => {
    expect(converted('a[ti] AND ("Child"[mh] OR "Infant, Newborn"[mh] OR child*[tiab])', 'wos')).toBe('TI=(a) AND TS=(child OR "newborn infant" OR child*)');
    for (const name of ['Aged, 80 and over', 'Humans', 'Human', 'Animal']) {
      expect(converted(`"${name}"[mh] OR a[ti]`, 'scopus')).toBe(`⟦not converted: "${name}"[mh]⟧ OR TITLE(a)`);
    }
    expect(converted('"Child"[mh]', 'embase')).toBe("'child'/exp");
    // The term that is not a check tag is only what the other side leaves out.
    expect(converted('"Child"[mh] OR ("Infant"[mh] NOT a[ti])', 'wos')).toBe(
      '⟦not converted: "Child"[mh]⟧ OR (⟦not converted: "Infant"[mh]⟧ NOT TI=(a))',
    );
  });

  it.each(['mh', 'mh:noexp', 'majr', 'majr:noexp'])('Humans and Animals [%s] are marks wherever they stand', (tag) => {
    for (const heading of [`"Humans"[${tag}]`, `"animals"[${tag}]`]) {
      const mark = `⟦not converted: ${heading}⟧`;
      expect(converted(`a[ti] AND ${heading}`, 'scopus')).toBe(`TITLE(a) AND ${mark}`);
      expect(converted(`(a[ti] OR ${heading}) AND b[ti]`, 'wos')).toBe(`(TI=(a) OR ${mark}) AND TI=(b)`);
      expect(converted(`a[ti] NOT ${heading}`, 'wos')).toBe(`TI=(a) NOT ${mark}`);
      expect(converted(heading, 'scopus')).toBe(mark);
    }
    expect(converted('humans[tiab]', 'scopus')).toBe('TITLE-ABS-KEY(humans)');
  });
});

describe('words each site would misread', () => {
  it('an apostrophe cuts and truncates the word in Embase only', () => {
    expect(all("Crohn's[tiab]")).toEqual([
      'crohn*:ti,ab,kw', `"Crohn's":ti,ab,kw`, `TITLE-ABS-KEY("Crohn's")`, `TS=("Crohn's")`, `tw:"Crohn's"`,
    ]);
    expect(converted('"Crohn’s disease"[tiab]', 'embase')).toBe("'crohn* disease':ti,ab,kw");
    expect(converted("\"Crohn's-like disease\"[ti]", 'embase')).toBe("'crohn*-like disease':ti");
  });

  it('fewer than three characters before an apostrophe are not truncated: the term is a mark', () => {
    for (const term of ["O'Brien[ti]", '"l\'hopital sign"[tiab]', '"O\'Brien sign"[tiab:~1]']) {
      expect(converted(term, 'embase')).toBe(`⟦not converted: ${term}⟧`);
    }
    expect(converted("O'Brien[ti]", 'central')).toBe(`"O'Brien":ti`);
    expect(converted("O'Brien*[ti]", 'central')).toBe("⟦not converted: O'Brien*[ti]⟧");
    expect(converted("O'Brien*[ti]", 'lilacs')).toBe("⟦not converted: O'Brien*[ti]⟧");
    expect(converted("d'Alembert*[ti] OR b[ti]", 'lilacs')).toBe("⟦not converted: d'Alembert*[ti]⟧ OR ti:b");
    expect(converted('"Bell\'s palsy"[tiab:~1]', 'embase')).toBe('(bell* NEAR/2 palsy):ti,ab,kw');
  });

  it('a heading with an apostrophe or a truncation is marked where headings cannot hold it', () => {
    expect(converted(`"Crohn's Disease"[mh]`, 'embase')).toBe(`⟦not converted: "Crohn's Disease"[mh]⟧`);
    expect(all('neoplasm*[mh]')).toEqual([
      '⟦not converted: neoplasm*[mh]⟧', '⟦not converted: neoplasm*[mh]⟧', 'TITLE-ABS-KEY(neoplasm*)', 'TS=(neoplasm*)', '⟦not converted: neoplasm*[mh]⟧',
    ]);
  });

  it('a truncated word with punctuation is cut in its parts where quotes do not truncate', () => {
    expect(all('beta-block*[tiab]')).toEqual([
      "'beta-block*':ti,ab,kw", '(beta NEXT block*):ti,ab,kw', 'TITLE-ABS-KEY("beta-block*")', 'TS=("beta-block*")', 'tw:(beta AND block*)',
    ]);
    expect(converted(`"Crohn's diseas*"[tiab]`, 'central')).toBe(`("Crohn's" NEXT diseas*):ti,ab,kw`);
  });

  it('a word that is an operator stays in quotes', () => {
    expect(all('"OR"[tiab]')).toEqual(["'or':ti,ab,kw", '"OR":ti,ab,kw', 'TITLE-ABS-KEY("OR")', 'TS=("OR")', 'tw:"OR"']);
    expect(converted('"signs and symptom*"[tiab]', 'central')).toBe('(signs NEXT "and" NEXT symptom*):ti,ab,kw');
    expect(converted('"signs and symptom*"[tiab]', 'lilacs')).toBe('tw:(signs AND "and" AND symptom*)');
  });

  it("another site's wildcard in the text is the punctuation PubMed reads", () => {
    expect(converted('"what? works"[tiab]', 'wos')).toBe('TS=("what works")');
  });
});

describe('tags', () => {
  it.each([
    'tiab', 'TIAB', 'Title/Abstract', 'tw', 'Text Word', 'all', 'All Fields',
  ])('[%s] is title, abstract and keywords', (tag) => {
    const expected = ['statin:ti,ab,kw', 'statin:ti,ab,kw', 'TITLE-ABS-KEY(statin)', 'TS=(statin)', 'tw:statin'];
    expect(all(`statin[${tag}]`)).toEqual(expected);
    expect(all(`statin [${tag}]`)).toEqual(expected);
  });
  it.each([
    ['title', 'ti'], ['abstract', 'ab'], ['other term', 'ot'], ['mesh', 'mh'], ['MeSH Terms', 'mh'], ['MeSH Major Topic', 'majr'],
    ['mesh:noexp', 'mh:noexp'], ['MeSH Terms:noexp', 'mh:noexp'], ['mesh terms: noexp', 'mh:noexp'], ['MeSH Major Topic:noexp', 'majr:noexp'],
    ['Title/Abstract:~1', 'tiab:~1'], ['title:~1', 'ti:~1'],
  ])('[%s] is [%s]', (long, short) => {
    expect(all(`"a b"[${long}]`)).toEqual(all(`"a b"[${short}]`));
  });
  it('proximity in the title stays there', () => {
    expect(all('"a b"[ti:~0]')).toEqual(['(a NEAR/1 b):ti', '(a NEAR/1 b):ti', 'TITLE(a W/0 b)', 'TI=(a NEAR/0 b)', 'ti:(a AND b)']);
  });

  it.each([
    'english[la]', 'english[Language]', '"Review"[pt]', '"Review"[Publication Type]', 'therapy[sh]', '"therapy"[MeSH Subheading]',
    '"rosuvastatin"[nm]', '"rosuvastatin"[Supplementary Concept]', 'Lisbon[ad]', 'Lisbon[Affiliation]', 'Silva A[au]', 'Silva A[Author]',
    '"BMJ"[ta]', '"BMJ"[Journal]', '12345[pmid]', 'systematic[sb]', 'humans[Filter]', '2015[dp]',
    '2015/01/01:3000[dp]', '2015/01/01 : 3000[dp]', '"2015/01/01"[Date - Publication] : "3000"[Date - Publication]',
    '2015[dp]:2020[dp]', '"2015":"2020"[dp]', '"Asthma/drug therapy"[mh]', '"a b c"[tiab:~3]', '"post-operative pain"[tiab:~0]', 'hasabstract',
  ])('%s is one mark', (term) => {
    expect(all(`statin[ti] AND ${term}`).map((query) => query.match(MARK))).toEqual(Array(5).fill([`⟦not converted: ${term}⟧`]));
    expect(converted(`${term} AND statin[ti]`, 'embase')).toBe(`⟦not converted: ${term}⟧ AND statin:ti`);
  });
});

describe('what prumo writes as PubMed text', () => {
  const text =
    '((("Heart Failure"[mh] OR "heart failure"[tiab:~0] OR covid-19*[tiab]) AND ("sepsis"[tiab])) AND 2015/01/01:3000[dp] AND (english[la] OR portuguese[la]) AND ("Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])';
  const limits =
    '⟦not converted: 2015/01/01:3000[dp]⟧ AND (⟦not converted: english[la]⟧ OR ⟦not converted: portuguese[la]⟧) AND ⟦not converted: "Review"[pt]⟧';

  it('converts whole, with the limits as marks', () => {
    expect(all(text)).toEqual([
      `(('heart failure'/exp OR (heart NEAR/1 failure):ti,ab,kw OR 'covid-19*':ti,ab,kw) AND sepsis:ti,ab,kw AND ${limits}) NOT ('animal'/exp NOT 'human'/exp)`,
      `(([mh "Heart Failure"] OR (heart NEAR/1 failure):ti,ab,kw OR (covid NEXT 19*):ti,ab,kw) AND sepsis:ti,ab,kw AND ${limits}) NOT ([mh "Animals"] NOT [mh "Humans"])`,
      `(TITLE-ABS-KEY("heart failure" OR (heart W/0 failure) OR "covid-19*") AND TITLE-ABS-KEY(sepsis) AND ${limits}) AND NOT ⟦not converted: ("Animals"[mh] NOT "Humans"[mh])⟧`,
      `(TS=("heart failure" OR (heart NEAR/0 failure) OR "covid-19*") AND TS=(sepsis) AND ${limits}) NOT ⟦not converted: ("Animals"[mh] NOT "Humans"[mh])⟧`,
      `((mh:"Heart Failure" OR tw:((heart AND failure) OR (covid AND 19*))) AND tw:sepsis AND ${limits}) AND NOT (mh:"Animals" AND NOT mh:"Humans")`,
    ]);
  });

  it('what NOT removes is never made wider: it is marked instead', () => {
    expect(converted('a[ti] NOT (letter[ti] OR "Mice"[mh])', 'wos')).toBe('TI=(a) NOT ⟦not converted: (letter[ti] OR "Mice"[mh])⟧');
    expect(converted('a[ti] NOT "case report*"[ti]', 'lilacs')).toBe('ti:a AND NOT ⟦not converted: "case report*"[ti]⟧');
    expect(converted('a[ti] NOT b[ot]', 'lilacs')).toBe('ti:a AND NOT ⟦not converted: b[ot]⟧');
    expect(converted("a[ti] NOT Crohn's[ti]", 'embase')).toBe("a:ti NOT ⟦not converted: Crohn's[ti]⟧");
    expect(converted("a[ti] NOT Crohn's*[ti]", 'central')).toBe("a:ti NOT ⟦not converted: Crohn's*[ti]⟧");
    expect(converted('a[ti] NOT b[ti] NOT "Mice"[mh]', 'scopus')).toBe('TITLE(a) AND NOT TITLE(b) AND NOT ⟦not converted: "Mice"[mh]⟧');
  });
});

describe('operators', () => {
  it.each([
    ['a[ti] OR b[ti] AND c[ti]', '(a:ti OR b:ti) AND c:ti'],
    ['a[ti] AND b[ti] OR c[ti] NOT d[ti]', '((a:ti AND b:ti) OR c:ti) NOT d:ti'],
    ['a[ti] and b[ti] And c[ti]', 'a:ti AND b:ti AND c:ti'],
    ['a[ti] NOT (b[ti] NOT c[ti])', 'a:ti NOT (b:ti NOT c:ti)'],
    ['( a[ti] OR b[ti])AND(c[ti])', '(a:ti OR b:ti) AND c:ti'],
    ['heart attack[ti]', "'heart attack':ti"],
    ['heart and lung[tiab]', 'heart:ti,ab,kw AND lung:ti,ab,kw'],
    ['"Signs and Symptoms"[mh]', "'signs and symptoms'/exp"],
    ['"heart and lung"[ti]', "'heart and lung':ti"],
  ])('%s', (text, expected) => {
    expect(converted(text, 'embase')).toBe(expected);
  });
});

describe('finding the query in the field', () => {
  const OWNERS = [
    'PubMed:',
    '("Hydroxymethylglutaryl-CoA Reductase Inhibitors"[MeSH Terms] OR statin[Title/Abstract] OR atorvastatin[Title/Abstract])',
    'AND',
    '("Osteoarthritis"[MeSH Terms] OR osteoarthritis[Title/Abstract] OR "joint replacement"[Title/Abstract] OR "Arthroplasty, Replacement"[MeSH Terms])',
    '',
    'The strategy will be adapted to the syntax of each of the other databases. No study design filter will be applied.',
  ].join('\n');
  const OUT: Record<Target, string> = {
    embase:
      "('hydroxymethylglutaryl-coa reductase inhibitors'/exp OR statin:ti,ab,kw OR atorvastatin:ti,ab,kw) AND ('osteoarthritis'/exp OR osteoarthritis:ti,ab,kw OR 'joint replacement':ti,ab,kw OR 'arthroplasty, replacement'/exp)",
    central:
      '([mh "Hydroxymethylglutaryl-CoA Reductase Inhibitors"] OR statin:ti,ab,kw OR atorvastatin:ti,ab,kw) AND ([mh "Osteoarthritis"] OR osteoarthritis:ti,ab,kw OR "joint replacement":ti,ab,kw OR [mh "Arthroplasty, Replacement"])',
    scopus:
      'TITLE-ABS-KEY("hydroxymethylglutaryl-coa reductase inhibitors" OR statin OR atorvastatin) AND TITLE-ABS-KEY(osteoarthritis OR "joint replacement" OR "replacement arthroplasty")',
    wos: 'TS=("hydroxymethylglutaryl-coa reductase inhibitors" OR statin OR atorvastatin) AND TS=(osteoarthritis OR "joint replacement" OR "replacement arthroplasty")',
    lilacs:
      '(mh:"Hydroxymethylglutaryl-CoA Reductase Inhibitors" OR tw:(statin OR atorvastatin)) AND (mh:("Osteoarthritis" OR "Arthroplasty, Replacement") OR tw:(osteoarthritis OR "joint replacement"))',
  };

  it.each(TARGETS)("the owner's shape of text, for %s", (target) => {
    expect(convertFromPubmed(OWNERS, target)).toEqual({ok: true, query: OUT[target], notesLeft: true});
  });

  it('pasted from Word it is read as the plain one', () => {
    const word = OWNERS.replace(/\n/g, '\r\n').replace(/"(.*?)"/g, '“$1”').replace(/ OR /g, '\u00a0OR\t');
    expect(convertFromPubmed(word, 'embase')).toEqual(convertFromPubmed(OWNERS, 'embase'));
    expect(fingerprint(word)).toBe(fingerprint(OWNERS));
    expect(converted('\u200b„a b”[ti]\u2028AND c\u00ad[ti]', 'embase')).toBe("'a b':ti AND c:ti");
  });

  it('a header alone is not a note', () => {
    expect(convertFromPubmed('PubMed strategy: a[ti]', 'embase')).toEqual({ok: true, query: 'a:ti', notesLeft: false});
    expect(convertFromPubmed('pubmed:\n\na[ti]\n', 'embase')).toEqual({ok: true, query: 'a:ti', notesLeft: false});
  });

  it.each([
    ['(statin OR atorvastatin)\nAND\n(osteoarthritis OR "joint")', '(statin:ti,ab,kw OR atorvastatin:ti,ab,kw) AND (osteoarthritis:ti,ab,kw OR joint:ti,ab,kw)'],
    ['statin OR\natorvastatin[ti]', 'statin:ti,ab,kw OR atorvastatin:ti'],
    ['a[ti]\n\nor statin', 'a:ti OR statin:ti,ab,kw'],
    ['(statin\nOR a[ti]\n)', 'statin:ti,ab,kw OR a:ti'],
    ['a[ti] AND (b\n)', 'a:ti AND b:ti,ab,kw'],
    ['a[ti] OR "heart\nattack"', "a:ti OR 'heart attack':ti,ab,kw"],
    ['"heart\nattack"[ti] OR a[ti]', "'heart attack':ti OR a:ti"],
  ])('a line without a tag that the query needs is never left as a note: %j', (text, expected) => {
    expect(convertFromPubmed(text, 'embase')).toEqual({ok: true, query: expected, notesLeft: false});
  });

  it('a block with no operator to join it is an error, not a note', () => {
    expect(near('(statin OR atorvastatin)\n("Asthma"[mh] OR asthma[ti])')).toBe('("Asthma"[mh] OR asthma[ti])');
    expect(near('a[ti]\nheart attack OR stroke')).toBe('heart attack OR stroke');
    expect(convertFromPubmed('a[ti]\nThe blocks are joined with AND.', 'embase')).toEqual({ok: true, query: 'a:ti', notesLeft: true});
  });

  it('a note that begins with "Not" is a note', () => {
    expect(convertFromPubmed('a[ti]\nNot run yet [12].', 'embase')).toEqual({ok: true, query: 'a:ti', notesLeft: true});
  });
});

describe('a line break never joins words', () => {
  it.each([
    ['asthma[tiab]\nAND\nIntervention\nsalbutamol[tiab]', 'Intervention'],
    ['asthma[tiab]\nAND\nIntervention\n"salbutamol"[tiab]', 'Intervention'],
    ['asthma[tiab]\nAND\nIntervention\n(salbutamol[tiab])', 'Intervention'],
    ['asthma[tiab]\nAND\nChildren\npediatric*[tiab]', 'Children'],
    ['asthma[tiab]\nAND\n# Drug\nsalbutamol[tiab]', 'Drug'],
    ['#1 Population\nasthma[tiab]', '#1 Population'],
    ['# Drug\nsalbutamol[tiab]', 'Drug'],
    ['1. asthma[tiab]\n2. Intervention\nsalbutamol[tiab]\n3. #1 AND #2', 'Intervention'],
    ['heart\nattack[tiab]', 'heart'],
    ['a[ti] OR heart\nattack[tiab]', 'heart'],
    ['a[ti] OR heart\nattack', 'heart'],
  ])('%j', (text, expected) => {
    expect(near(text)).toBe(expected);
  });

  it.each(['Population:\nasthma[tiab]', 'Population\n\nasthma[tiab]', 'Population\n"asthma"[tiab]'])(
    'a label above the query is a note: %j',
    (text) => expect(convertFromPubmed(text, 'embase')).toEqual({ok: true, query: 'asthma:ti,ab,kw', notesLeft: true}),
  );

  it.each([
    'coronary artery disease or acute myocardial\ninfarction[tiab] OR b[ti]',
    'Interventions (drugs)\nasthma[tiab]',
    'PubMed: heart\nattack[tiab]',
  ])('a longer line with an operator, or one in part in parentheses, is cut too: %j', (text) => {
    expect(near(text)).not.toMatch(/^converted/);
  });
  it('a sentence above the query is a note, and a numbered line does not go on from a label', () => {
    expect(convertFromPubmed('Drugs and devices were searched in two steps.\nasthma[ti]', 'embase')).toEqual({ok: true, query: 'asthma:ti', notesLeft: true});
    expect(convertFromPubmed('Asthma search\n#1 asthma[ti]', 'embase')).toEqual({ok: true, query: 'asthma:ti', notesLeft: true});
  });
});

describe('a title above the query', () => {
  it.each([
    'PubMed', 'MEDLINE', 'Search strategy', 'PubMed search', 'PubMed strategy', 'PubMed search strategy', 'MEDLINE search strategy', 'Search',
    'PubMed (MEDLINE)', 'MEDLINE (PubMed)', 'MEDLINE via PubMed',
  ])('%s is a header', (title) => {
    for (const header of [title, `${title}:`, title.toUpperCase(), `# ${title}`, `${title}\n`, `Search strategy\n${title}:`]) {
      expect(convertFromPubmed(`${header}\nasthma[tiab]`, 'embase'), header).toEqual({ok: true, query: 'asthma:ti,ab,kw', notesLeft: false});
    }
    expect(convertFromPubmed(`${title}: asthma[tiab]`, 'embase')).toEqual({ok: true, query: 'asthma:ti,ab,kw', notesLeft: false});
    expect(convertFromPubmed(`A note.\n${title}\nasthma[tiab]`, 'embase')).toEqual({ok: true, query: 'asthma:ti,ab,kw', notesLeft: true});
  });
  it.each([
    'a[ti] AND\nPubMed\nb[ti]', 'a[ti] AND\nMEDLINE (PubMed)\nb[ti]', 'statin OR\nMEDLINE via PubMed: b[ti]', 'a[ti]\nAND\nSearch:\nb[ti]', 'statin OR\nSearch\nb[ti]', 'statin OR\nPubMed: b[ti]', 'a[ti] AND\nPubMed: b[ti]',
  ])('inside the query it is not one: %j', (text) => {
    expect(near(text)).not.toMatch(/^converted/);
  });
});

describe('a line that starts with an operator, not in capitals, and has no sign of a query', () => {
  it.each(['not validated', 'and finished', 'not validated OR tested', 'not yet run on any of the other sites here', '- not run', 'Not validated', 'Not statin', 'And finished', 'Or statin', '- Not validated', 'Not validated OR tested', 'Not yet run on any of the other sites here'])(
    '%s is an error, near that line',
    (line) => {
      for (const text of [`asthma[tiab] OR wheeze[tiab]\n${line}`, `asthma[tiab]\n\nA note.\n${line}`, `${line}\nasthma[tiab]`]) {
        expect(near(text)).toBe(line.replace('- ', '').slice(0, 40).trim());
      }
    },
  );
  it.each(['not tested.', 'and finished.', 'Not tested.', 'And finished.', 'Or so; later', 'Not validated OR tested.', 'And then AND then.'])('%s is a note', (line) => {
    expect(convertFromPubmed(`asthma[tiab] OR b[ti]\n${line}`, 'embase')).toEqual({ok: true, query: 'asthma:ti,ab,kw OR b:ti', notesLeft: true});
  });
});

describe('a line the query would lose', () => {
  it.each([
    ['a[ti]\nAnd (statin or fibrate)', 'a:ti AND (statin:ti,ab,kw OR fibrate:ti,ab,kw)'],
    ['a[ti]\nNot (letter or comment).', 'a:ti NOT (letter:ti,ab,kw OR comment:ti,ab,kw)'],
    ['a[ti]\nAnd\nb[ti]', 'a:ti AND b:ti'],
    ['a[ti]\nNOT statin', 'a:ti NOT statin:ti,ab,kw'],
    ['a[ti]\nor statin', 'a:ti OR statin:ti,ab,kw'],
    ['a[ti]\nnot (statin)', 'a:ti NOT statin:ti,ab,kw'],
    ['a[ti]\nand (b or c) not d.', "(a:ti AND (b:ti,ab,kw OR c:ti,ab,kw)) NOT 'd.':ti,ab,kw"],
    ['a[ti]\nnot\nb[ti]', 'a:ti NOT b:ti'],
    ['a[ti]\nand b[ti]', 'a:ti AND b:ti'],
    ['a[ti]\nNot (letter or editorial or comment or news or review or case)',
      'a:ti NOT (letter:ti,ab,kw OR editorial:ti,ab,kw OR comment:ti,ab,kw OR news:ti,ab,kw OR review:ti,ab,kw OR case:ti,ab,kw)'],
    ['(statin or fibrate)\nAND\n(asthma or copd)', '(statin:ti,ab,kw OR fibrate:ti,ab,kw) AND (asthma:ti,ab,kw OR copd:ti,ab,kw)'],
    ['#1 a[ti]\n#2 b[ti]\n#1 Not #2', 'a:ti NOT b:ti'],
  ])('is part of it: %j', (text, expected) => {
    expect(convertFromPubmed(text, 'embase')).toEqual({ok: true, query: expected, notesLeft: false});
  });

  it.each([
    ['a[ti]\n(statin or fibrate)', '(statin or fibrate)'],
    ['(heart attack and stroke)\na[ti]', 'attack and stroke)'],
    ['a[ti]\nA note.\nNOT statin', 'A note.'],
    ['a[ti]\nAND (statin', '(statin'],
  ])('is an error when it cannot be joined: %j', (text, expected) => {
    expect(near(text)).toBe(expected);
  });
});

describe('a word with no letter or digit', () => {
  it.each([
    ['- asthma[ti]\n- OR\n- "b c"[ti]', "asthma:ti OR 'b c':ti"],
    ['* asthma[ti]\n* OR b[ti]', 'asthma:ti OR b:ti'],
    ['•asthma[ti]', 'asthma:ti'],
    ['a[ti] OR – heart attack[ti].', "a:ti OR 'heart attack':ti"],
    ['"heart attack"*[ti]', "'heart attack*':ti"],
    ['asthma*[ti]', 'asthma*:ti'],
  ])('%j', (text, expected) => {
    expect(converted(text, 'embase')).toBe(expected);
  });
  it.each([['asthma *[ti]', 'asthma *[ti]'], ['Asthma / OR b[ti]', 'Asthma / OR b[ti]']])('not dropped unseen: %j', (text, expected) => {
    expect(near(text)).toBe(expected);
  });
});

describe('numbered lines', () => {
  it.each([
    '#1 "Asthma"[mh]\n#2 statin OR b[ti]\n#3 #1 AND #2',
    '#1 "Asthma"[mh]\n#2 statin\nOR b[ti]\n#1 and #2',
    '#3: #1 AND #2\n#2: statin OR b[ti]\n#1: "Asthma"[mh]',
    '1. "Asthma"[mh]\n2. statin OR b[ti]\n3. #1 AND #2\n\nOnly in English.',
    '#1 "Asthma"[mh]\n#2 statin OR b[ti]\n#3 (#1 AND\n#2)',
  ])('%j', (text) => {
    expect(converted(text, 'embase')).toBe("'asthma'/exp AND (statin:ti,ab,kw OR b:ti)");
  });

  it.each([
    ['#1 a[ti]\n#2 b[ti]\n#3 #1 AND c[ti]', 'b[ti]'],
    ['#1 a[ti]\n#2 #1 AND #7', '#7'],
    ['#1 a[ti] AND #2\n#2 b[ti] OR #1', '#1'],
    ['#1 a[ti]\n#1 b[ti]\n#2 #1', 'b[ti]'],
    ['1. a[ti]\n2. b[ti]\n3. 1 AND 2', '1 AND 2'],
    ['#1 AND #2', '#1 AND #2'],
    ['#1 a[ti]\n#2', '#2'],
  ])('a line that is missing, unused, repeated or in a circle is an error: %j', (text, expected) => {
    expect(near(text)).toBe(expected);
  });

  it('lines that double the query each time stop with an error', () => {
    const doubled = Array.from({length: 60}, (_, n) => `#${n + 2} #${n + 1} OR #${n + 1}`);
    expect(convertFromPubmed(['#1 a[ti]', ...doubled].join('\n'), 'wos').ok).toBe(false);
  });
});

describe('a text that cannot be read', () => {
  it.each([
    ['', ''],
    ['The search will be broad.\nNo limits.', 'The search will be broad.'],
    ['statin AND osteoarthritis', 'statin AND osteoarthritis'],
    ['(a[ti] OR b[ti]', '(a[ti] OR b[ti]'],
    ['a[ti]) OR b[ti]', ') OR b[ti]'],
    ['() OR b[ti]', '() OR b[ti]'],
    ['a[ti] "b c"[ti]', '"b c"[ti]'],
    ['a[ti] (b[ti])', '(b[ti])'],
    ['heart attack OR b[ti]', 'attack OR b[ti]'],
    ['a[ti] AND', 'AND'],
    ['(a[ti] AND) OR b[ti]', 'AND) OR b[ti]'],
    ['OR a[ti]', 'OR a[ti]'],
    ['a[ti] AND OR b[ti]', 'AND OR b[ti]'],
    ['a[foo] OR b[ti]', 'a[foo] OR b[ti]'],
    ['a[ab:~2]', 'a[ab:~2]'],
    ['a[tw:noexp]', 'a[tw:noexp]'],
    ['(a OR b)[ti]', '[ti]'],
    ['a[ti][ab]', '[ab]'],
    ['"a b[ti]', '"a b[ti]'],
    ['"a[ti] OR b"[ti]', '"a[ti] OR b"[ti]'],
    ['""[ti]', '""[ti]'],
    ['exp Asthma/', 'exp Asthma/'],
    ['statin.ti,ab.', 'statin.ti,ab.'],
    ['Asthma/ OR b[ti]', 'Asthma/ OR b[ti]'],
    ['statin.ti,ab. OR b[ti]', 'statin.ti,ab. OR b[ti]'],
    ['heart adj3 attack[ti]', 'heart adj3 attack[ti]'],
    ['"a b":ti,ab OR c[ti]', '"a b":ti,ab OR c[ti]'],
    ['Population: statin[ti]', 'Population: statin[ti]'],
    ['Population: "Asthma"[mh]', 'Population: "Asthma"[mh]'],
    ['2015:2020 AND a[ti]', '2015:2020 AND a[ti]'],
    ['a[ti] AND ⟦not converted: b[la]⟧', '⟦not converted: b[la]⟧'],
  ])('%j', (text, expected) => {
    expect(near(text)).toBe(expected);
    expect(fingerprint(text)).toBeNull();
  });

  it('the place is short', () => {
    expect(near(`OR ${'a '.repeat(500)}[ti]`).length).toBeLessThanOrEqual(40);
  });
});

describe('fingerprint', () => {
  const text = 'a[ti] AND\n"b c"[mh]';
  it('is of the query alone', () => {
    const base = fingerprint(text);
    expect(base).toMatch(/^[0-9a-f]{1,32}$/);
    expect(fingerprint(`PubMed:\n a[ti]   AND "b c"[mh]\n\nA note.`)).toBe(base);
    expect(fingerprint(`${text}\n\nAnother note.`)).toBe(base);
  });
  it('changes with the query', () => {
    expect(new Set([text, 'a[ti] OR "b c"[mh]', 'a[ti] AND "b d"[mh]', 'a[ab] AND "b c"[mh]'].map(fingerprint)).size).toBe(4);
  });
});

it('isTarget names the five databases', () => {
  expect(SEARCH_SOURCES.filter(isTarget)).toEqual(TARGETS);
});

/** mulberry32: small, seeded. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('properties', () => {
  /** Outside quotes and marks. */
  const balanced = (query: string) => {
    let depth = 0;
    for (const char of query.replace(MARK, '').replace(/"[^"]*"|'[^']*'/g, '')) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      if (depth < 0) return false;
    }
    return depth === 0;
  };

  it('no term is missing, as words or in a mark', () => {
    const TERMS: ((w: string) => string)[] = [
      (w) => `${w}[tiab]`, (w) => `${w}*[ti]`, (w) => `"${w} x${w}"[ab]`, (w) => `"${w} x${w}*"[tw]`, (w) => w,
      (w) => `${w} x${w}[ot]`, (w) => `"x${w}, ${w}"[mh]`, (w) => `"${w}"[majr:noexp]`, (w) => `"${w} x${w}"[tiab:~3]`,
      (w) => `"${w} b x${w}"[tiab:~3]`, (w) => `${w}[la]`, (w) => `"${w}/x${w}"[mh]`, (w) => `"${w}'s x${w}"[tiab]`, (w) => `${w}-x${w}*[tiab]`,
    ];
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = seeded(seed);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
      const words: string[] = [];
      const write = (depth: number): string =>
        Array.from({length: 1 + Math.floor(random() * 4)}, (_, n) => {
          const join = n === 0 ? '' : pick([' AND ', ' OR ', ' NOT ', '\nAND\n', ' or ']);
          if (depth > 0 && random() < 0.4) return `${join}(${write(depth - 1)})`;
          const word = `w${words.length}q`;
          const term = pick(TERMS)(word);
          words.push(word, ...(term.includes(`x${word}`) ? [`x${word}`] : []));
          return join + term;
        }).join('');
      const text = `first[tiab] OR ${write(3)} OR last[tiab]`;
      for (const target of TARGETS) {
        const query = converted(text, target);
        for (const word of words) {
          if (!new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`).test(query)) throw new Error(`${word} lost for ${target}: ${text}\n${query}`);
        }
        expect(balanced(query), query).toBe(true);
        expect(converted(text, target)).toBe(query);
      }
    }
  });

  it('a line break or a label line inside a term is an error, or joins no words of two lines', () => {
    const TERMS: ((w: string) => string)[] = [
      (w) => `${w} x${w}[tiab]`, (w) => `${w} x${w} y${w}*[ti]`, (w) => `"${w} x${w}"[ab]`, (w) => `${w} x${w}[mh]`, (w) => w, (w) => `${w} x${w}[la]`,
    ];
    let errors = 0;
    for (let seed = 1; seed <= 600; seed += 1) {
      const random = seeded(seed);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
      const flat = Array.from({length: 2 + Math.floor(random() * 5)}, (_, n) => `${n ? pick([' AND ', '\nOR ', ' OR\n', '\nNOT\n']) : ''}${pick(TERMS)(`w${n}q`)}`).join('');
      // A space outside quotes becomes a line break, or a label on its own line.
      const spaces = [...flat.matchAll(/ /g)].map(({index}) => index).filter((n) => flat.slice(0, n).split('"').length % 2 === 1);
      if (spaces.length === 0) continue;
      const at = pick(spaces);
      const text = `first[tiab] OR ${flat.slice(0, at)}${pick(['\n', '\r\n', '\nlabelq\n', '\n# labelq two\n', '\n- '])}${flat.slice(at + 1)} OR last[tiab]`;
      const lineOf = new Map(text.split(/\r?\n/).flatMap((line, n) => (line.match(/[a-z0-9]+/g) ?? []).map((word) => [word, n] as const)));
      for (const target of TARGETS) {
        const result = convertFromPubmed(text, target);
        if (!result.ok) {
          errors += 1;
          continue;
        }
        for (const [phrase] of result.query.replace(MARK, '').matchAll(/"[^"]*"|'[^']*'|\([^()]* NEXT [^()]*\)/g)) {
          const rows = new Set((phrase.match(/[a-z0-9]+/g) ?? []).map((word) => lineOf.get(word)));
          expect(rows.size, `${target}: ${text}\n${result.query}`).toBe(1);
        }
      }
    }
    expect(errors).toBeGreaterThan(0);
  });

  it('a note that starts with Not, And, Or, not or and never changes the query without an error', () => {
    const WORDS = ['validated', 'run', 'yet', 'AND', 'or', 'the', 'not', 'sites', 'statin', 'x-y', '[12]', '–', '12'];
    const ENDS = ['', '', '.', ':', ' (old)', '!'];
    for (let seed = 1; seed <= 2_000; seed += 1) {
      const random = seeded(seed);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
      const query = pick(['a[ti] OR b[ti]', '(a[ti]\nAND "c d"[mh])', '#1 a[ti]\n#2 #1 OR b[ti]', 'a[ti] OR statin']);
      const note = [pick(['Not', 'And', 'Or', 'not', 'and']), ...Array.from({length: Math.floor(random() * 8)}, () => pick(WORDS))].join(' ') + pick(ENDS);
      const text = `${query}${pick(['\n', '\n\n', '\n- ', '\nA note.\n'])}${note}`;
      for (const target of TARGETS) {
        const result = convertFromPubmed(text, target);
        // In parentheses it has the shape of a query.
        if (result.ok && !note.includes('(')) expect(result.query, text).toBe(converted(query, target));
      }
    }
  });

  it('means what PubMed reads from left to right', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = seeded(seed);
      const values: boolean[] = [];
      const write = (depth: number): {text: string; value: boolean} => {
        let text = '';
        let value = false;
        for (let n = 0, count = 1 + Math.floor(random() * 5); n < count; n += 1) {
          let right: {text: string; value: boolean};
          if (depth > 0 && random() < 0.4) {
            const inner = write(depth - 1);
            right = {text: `(${inner.text})`, value: inner.value};
          } else {
            right = {text: `v${values.length}[${random() < 0.5 ? 'ti' : 'tiab'}]`, value: random() < 0.5};
            values.push(right.value);
          }
          const op = ['AND', 'OR', 'NOT'][Math.floor(random() * 3)];
          if (n === 0) ({text, value} = right);
          else {
            text += ` ${op} ${right.text}`;
            value = op === 'AND' ? value && right.value : op === 'OR' ? value || right.value : value && !right.value;
          }
        }
        return {text, value};
      };
      const {text, value} = write(3);
      for (const target of TARGETS) {
        const script = converted(text, target)
          .replace(/:ti(?:,ab,kw)?|TITLE(?:-ABS-KEY)?|T[SI]=|t[wi]:/g, '')
          .replace(/v(\d+)/g, (_, n: string) => String(values[Number(n)]))
          .replace(/AND NOT|NOT/g, '&& !').replace(/AND/g, '&&').replace(/OR/g, '||');
        // JavaScript has a precedence: each mix must stand in parentheses for the two to agree.
        expect(new Function(`return ${script}`)(), `${target}: ${text}`).toBe(value);
      }
    }
  });

  it.each<[string, string]>([
    ['terms', `${'a[ti] OR '.repeat(5_500)}b[ti]`],
    ['short terms', `a[ti] OR ${'b or '.repeat(9_900)}c`],
    ['parentheses', `${'('.repeat(25_000)}a[ti]${')'.repeat(24_900)}`],
    ['mixed operators', `${'a or b and '.repeat(4_500)}c[ti]`],
    ['lines', `a[ti] OR (b\n${'(\n'.repeat(24_000)}`],
    ['quotes', `a[ti] OR ${'" '.repeat(24_000)}`],
    ['brackets', `a[ti] OR "${'['.repeat(49_000)}"`],
    ['spaces', `"a"${' '.repeat(49_000)}OR b[ti]`],
    ['numbered lines', `#1 a[ti]\n${Array.from({length: 2_800}, (_, n) => `#${n + 2} #${n + 1} OR b[ti]`).join('\n')}`],
  ])('50,000 characters of %s are read in time', (_, text) => {
    const start = performance.now();
    for (const target of TARGETS) convertFromPubmed(text, target);
    fingerprint(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
