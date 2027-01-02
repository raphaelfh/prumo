import {describe, expect, it} from 'vitest';

import {buildFlow} from '@/lib/reporting/flow';
import type {PrismaCountsRead} from '@/services/screeningService';

const BASE: PrismaCountsRead = {
  identified: [{source: 'pubmed', count: 12, unsearched_count: 0}],
  identified_total: 12,
  duplicates_removed: 1,
  records_not_found: 0,
  other_removed: 1,
  externally_selected: 1,
  selected_outside: 2,
  selected_outside_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
  screening_began: true,
  screened: 8,
  not_yet_screened: 0,
  screened_decided: 7,
  excluded: 3,
  excluded_by_automation: 0,
  kept_by_automation: 0,
  excluded_by_reason: [{reason: 'wrong population', count: 3}],
  excluded_reasons_differ: 0,
  excluded_without_reason: 0,
  sought_for_retrieval: 4,
  ta_included: 3,
  ta_maybe: 1,
  reports_not_retrieved: 1,
  reports_assessed: 3,
  reports_excluded_by_reason: [{reason: 'wrong outcome', count: 1}],
  reports_included: 2,
  full_text_in_progress: false,
  studies_included: null,
  studies_reconciled_at: null,
  studies_reconciled_reports: null,
  studies_current_reports: null,
  invariant_violations: [],
};

const NO_EXTERNAL: PrismaCountsRead = {...BASE, externally_selected: 0, selected_outside: 0, selected_outside_groups: []};

const FT_OFF: PrismaCountsRead = {
  ...BASE,
  reports_not_retrieved: null,
  reports_assessed: null,
  reports_excluded_by_reason: null,
  reports_included: null,
  full_text_in_progress: null,
};

const byId = (c: PrismaCountsRead) => Object.fromEntries(buildFlow(c).boxes.map((b) => [b.id, b]));
const text = (c: PrismaCountsRead, id: string) => byId(c)[id].lines.join(' | ');

describe('buildFlow', () => {
  it('prints the same numbers as the counts it was given', () => {
    expect(text(BASE, 'identification')).toContain('PubMed: 12');
    expect(text(BASE, 'identification')).toContain('Total: 12');
    expect(text(BASE, 'removed')).toContain('Duplicates: 1');
    expect(text(BASE, 'screened')).toContain('Screened: 8');
    expect(text(BASE, 'screened')).toContain('With an outcome: 7');
    expect(text(BASE, 'excluded')).toContain('wrong population: 3');
    expect(text(BASE, 'sought')).toContain('Reports: 4');
    expect(text(BASE, 'assessed')).toContain('Reports: 3');
    expect(text(BASE, 'reports_excluded')).toContain('wrong outcome: 1');
    expect(text(NO_EXTERNAL, 'included')).toBe('Reports: 2');
  });

  it('includes the reports selected outside prumo in the total, and says how many they are', () => {
    const shown = (c: PrismaCountsRead) => [byId(c).included.title, ...byId(c).included.lines.map((l) => l.trim())];
    expect(shown(BASE)).toEqual(['Reports included', 'Reports: 4', 'By screening: 2', 'Selected outside prumo: 2']);
    // Studies are counted among the reports by screening only, so no title promises all of them.
    expect(shown({...BASE, studies_included: 1})).toEqual([
      'Reports included', 'Reports: 4', 'By screening: 2, of 1 study', 'Selected outside prumo: 2',
    ]);
    expect(shown({...BASE, full_text_in_progress: true})).toEqual([
      'Reports included', 'Reports: In progress', 'Selected outside prumo: 2',
    ]);
    expect(shown(FT_OFF)).toContain('Reports: 5');
  });

  it('tells the AI\'s exclusions and inclusions apart from people\'s, and drops the lines at zero', () => {
    // The reasons are people's: they stand in under their line, and never read as a third part of the total.
    const ai = {...BASE, excluded: 5, excluded_by_automation: 2, kept_by_automation: 1};
    expect(byId(ai).excluded.lines).toEqual([
      'Records: 5', 'By automation tools (AI): 2', 'By a person: 3', '\u00a0\u00a0\u00a0wrong population: 3',
    ]);
    expect(byId(ai).sought.lines).toEqual(['Reports: 4', 'Kept by automation tools (AI): 1']);
    expect(buildFlow(ai).alt.join(' ')).toContain('By automation tools (AI): 2. By a person: 3. wrong population: 3.');
    expect(byId({...ai, excluded: 2, excluded_by_reason: []}).excluded.lines).toEqual([
      'Records: 2', 'By automation tools (AI): 2',
    ]);
    for (const none of [BASE, {...BASE, excluded_by_automation: 0, kept_by_automation: 0}]) {
      expect(buildFlow(none).alt.join(' ')).not.toMatch(/By a person|automation/);
    }
    // While full text runs no partial figure stands there.
    expect(text({...ai, full_text_in_progress: true}, 'sought')).not.toContain('automation');
  });

  it('counts reports only until somebody answered whether two describe one study', () => {
    const unanswered = byId(NO_EXTERNAL).included;
    expect([unanswered.title, unanswered.lines]).toEqual(['Reports included', ['Reports: 2']]);
    const answered = byId({...NO_EXTERNAL, studies_included: 1, studies_reconciled_at: '2026-12-10T00:00:00Z'}).included;
    expect([answered.title, answered.lines]).toEqual(['Studies included', ['Studies: 1', 'Reports: 2']]);
  });

  it('says how many have an outcome only when that is another number than the screened', () => {
    expect(byId({...BASE, screened: 21, screened_decided: 21}).screened.lines).toEqual(['Screened: 21']);
  });

  it('says nothing of reasons when nobody gave one', () => {
    const none = {...BASE, excluded: 11, excluded_by_reason: [], excluded_without_reason: 11};
    expect(byId(none).excluded.lines).toEqual(['Records: 11']);
  });

  it('draws the external selection as a side box that flows into included', () => {
    const flow = buildFlow(BASE);
    const boxes = byId(BASE);
    expect(boxes.external.lines.join(' ')).toContain('Screened before selection: Not recorded');
    expect(boxes.external.lines.join(' ')).toContain('Registry: 2');
    expect(boxes.included.lines.join(' ')).not.toContain('Registry');
    expect(flow.arrows).toContainEqual({from: 'external', to: 'included'});
    expect(boxes.external.y).toBe(boxes.included.y);
  });

  it('omits the external box when nothing was selected outside prumo', () => {
    expect(buildFlow(NO_EXTERNAL).boxes.map((b) => b.id)).not.toContain('external');
  });

  it('omits every full-text box when full text is off', () => {
    const ids = buildFlow(FT_OFF).boxes.map((b) => b.id);
    for (const id of ['sought', 'not_retrieved', 'assessed', 'reports_excluded']) expect(ids).not.toContain(id);
    expect(text(FT_OFF, 'screened')).not.toContain('Maybe');
  });

  it('says how many records are not yet screened, and only when some are', () => {
    expect(text(FT_OFF, 'screened')).not.toContain('Not yet screened');
    expect(text({...FT_OFF, not_yet_screened: 4}, 'screened')).toContain('Not yet screened: 4');
  });

  it('prints In progress instead of full-text figures while full text is in progress', () => {
    const running = {...BASE, full_text_in_progress: true};
    expect(text(running, 'assessed')).toContain('Reports: In progress');
    expect(text(running, 'assessed')).toContain('Full-text screening is in progress');
    expect(text(running, 'included')).toContain('Reports: In progress');
    expect(text(running, 'reports_excluded')).not.toContain('wrong outcome');
  });

  it('keeps the reasons-differ and no-reason breakdown lines so the reasons add up', () => {
    const odd = {...BASE, excluded_reasons_differ: 1, excluded_without_reason: 2};
    expect(text(odd, 'excluded')).toContain('Reasons differ: 1');
    expect(text(odd, 'excluded')).toContain('No reason given: 2');
    expect(text(BASE, 'excluded')).not.toContain('Reasons differ');
  });

  it('wraps a long exclusion reason in full, in both excluded boxes', () => {
    const reason = 'The study population does not match the review question because it includes only children under twelve';
    const c = {...BASE, excluded_by_reason: [{reason, count: 3}], reports_excluded_by_reason: [{reason, count: 1}]};
    for (const [id, n] of [['excluded', 3], ['reports_excluded', 1]] as const) {
      const rows = byId(c)[id].lines.slice(1);
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.join(' ')).toBe(`${reason}: ${n}`);
    }
  });

  it('keeps every row of a long reason indented under "By a person", inside the box', () => {
    const c = {...BASE, excluded: 5, excluded_by_automation: 2, excluded_by_reason: [{reason: 'W'.repeat(100), count: 3}]};
    const rows = byId(c).excluded.lines.slice(3);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.startsWith('\u00a0\u00a0\u00a0'))).toBe(true);
    expect(rows.map((r) => r.slice(3)).join('').replaceAll(' ', '')).toBe(`${'W'.repeat(100)}:3`);
    // 316px of room less 10px of indent at 12px: an Arial W is 11.33px, so at most 27 of them.
    expect(Math.max(...rows.map((r) => r.length - 3))).toBeLessThanOrEqual(27);
  });

  it('names each search source in the box and in the text alternative', () => {
    const c = {
      ...BASE,
      identified: [
        {source: 'embase', count: 5, unsearched_count: 0},
        {source: 'other', label: 'PsycINFO', count: 4, unsearched_count: 0},
      ],
    };
    expect(text(c, 'identification')).toContain('Embase: 5 | PsycINFO: 4 | Total');
    expect(buildFlow(c).alt[0]).toContain('Embase: 5. PsycINFO: 4');
  });

  type Source = Omit<PrismaCountsRead['identified'][number], 'unsearched_count'>;
  const identified = (rows: Source[]): PrismaCountsRead => ({
    ...BASE,
    identified: rows.map((row) => ({...row, unsearched_count: 0})),
    identified_total: 99,
  });

  it('groups the sources by kind once a search is logged', () => {
    const c = identified([
      {source: 'pubmed', kind: null, count: 9},
      {source: 'clinicaltrials', kind: null, count: 8},
      {source: 'embase', kind: 'database', count: 7},
      {source: 'ictrp', kind: 'register', count: 6},
      {source: 'manual', kind: null, count: 5},
      {source: 'other', label: 'PsycINFO', kind: 'database', count: 4},
      {source: 'other', label: 'ReBEC', kind: 'register', count: 3},
      {source: 'ris', kind: null, count: 2},
      {source: 'zotero', count: 1},
    ]);
    expect(byId(c).identification.lines).toEqual([
      'Source not recorded: 2', 'Zotero, source not recorded: 1',
      'Databases:', 'PubMed: 9', 'Embase: 7', 'PsycINFO: 4',
      'Registers:', 'ClinicalTrials.gov: 8', 'ICTRP: 6', 'ReBEC: 3',
      'Other sources:', 'Manual: 5',
      'Total: 99',
    ]);
  });

  it('a project with no search reads as today', () => {
    const c = identified([
      {source: 'pubmed', count: 4}, {source: 'manual', count: 3}, {source: 'ris', count: 2}, {source: 'zotero', kind: null, count: 1},
    ]);
    expect(byId(c).identification.lines).toEqual(['PubMed: 4', 'Manual: 3', 'Source not recorded: 2', 'Zotero, source not recorded: 1', 'Total: 99']);
  });

  it('the alternative text says the source is not recorded as well', () => {
    const c = identified([{source: 'embase', kind: 'database', count: 7}, {source: 'ris', count: 2}]);
    expect(buildFlow(c).alt[0]).toBe('Identification. Source not recorded: 2. Databases. Embase: 7. Total: 99.');
  });

  it('has no heading without rows', () => {
    const c = identified([{source: 'ictrp', kind: 'register', count: 6}]);
    expect(byId(c).identification.lines).toEqual(['Registers:', 'ICTRP: 6', 'Total: 99']);
  });

  it('the alternative text has the headings', () => {
    const c = identified([
      {source: 'embase', kind: 'database', count: 7}, {source: 'ictrp', kind: 'register', count: 6}, {source: 'manual', count: 5},
    ]);
    expect(buildFlow(c).alt[0]).toBe(
      'Identification. Databases. Embase: 7. Registers. ICTRP: 6. Other sources. Manual: 5. Total: 99.',
    );
  });

  const sourceRows = (name: string) => {
    const c = {...BASE, identified: [{source: 'other', label: name, count: 3, unsearched_count: 0}]};
    const flow = buildFlow(c);
    // Every line of the box but its total belongs to the one source.
    return {flow, rows: byId(c).identification.lines.slice(0, -1)};
  };

  it('wraps a long source name over as many lines as it needs, in full', () => {
    const name = 'CINAHL Complete via EBSCOhost with full text, the Cumulative Index to Nursing and Allied Health Literature';
    const {flow, rows} = sourceRows(name);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.join(' ')).toBe(`${name}: 3`);
    expect(flow.alt[0]).toContain(`${name}: 3`);
  });

  it('breaks a 200-character name without spaces inside the box, wide letters too', () => {
    for (const name of ['abcdefghij'.repeat(20), 'W'.repeat(200)]) {
      const {rows} = sourceRows(name);
      expect(rows.join('').replaceAll(' ', '')).toBe(`${name}:3`);
      // 276px of room at 12px: an Arial W is 11.33px, so at most 24 of them.
      expect(Math.max(...rows.map((r) => r.length))).toBeLessThanOrEqual(name.startsWith('W') ? 24 : 50);
    }
  });

  it('wraps the source of an external selection too', () => {
    const name = 'x'.repeat(200);
    const c = {...BASE, selected_outside_groups: [{source: name, selected_on: null, count: 2}]};
    const lines = byId(c).external.lines;
    expect(lines.join('')).toContain(`${name}: 2`);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(56);
  });

  it('grows the box and moves what hangs below it', () => {
    const {flow} = sourceRows('W'.repeat(200));
    const short = buildFlow(BASE);
    const box = (f: typeof flow, id: string) => f.boxes.find((b) => b.id === id)!;
    const grown = box(flow, 'identification').h - box(short, 'identification').h;
    expect(grown).toBeGreaterThan(0);
    expect(box(flow, 'removed').h).toBe(box(flow, 'identification').h);
    expect(box(flow, 'screened').y - box(short, 'screened').y).toBe(grown);
    expect(flow.height - short.height).toBe(grown);
  });

  it('gives every box a sentence in the text alternative', () => {
    const flow = buildFlow(BASE);
    expect(flow.alt).toHaveLength(flow.boxes.length);
    expect(flow.alt[0]).toContain('Identification');
  });

  it('stacks boxes without overlap inside the viewBox', () => {
    const flow = buildFlow(BASE);
    for (const b of flow.boxes) {
      expect(b.x + b.w).toBeLessThanOrEqual(flow.width);
      expect(b.y + b.h).toBeLessThanOrEqual(flow.height);
    }
  });
});

describe('buildFlow before screening', () => {
  it('PRISMA before screening names the articles as not screened in prumo', () => {
    const before: PrismaCountsRead = {...FT_OFF, screening_began: false, other_removed: 7};
    expect(text(before, 'removed')).toContain('Not screened in prumo: 7');
    expect(text(before, 'removed')).not.toContain('Other reasons');
    expect(buildFlow(before).alt.join(' ')).toContain('Not screened in prumo: 7');
  });
});
