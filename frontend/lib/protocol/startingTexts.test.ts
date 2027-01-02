/** The starting texts for the methods: which are offered, how they are worded, what an insertion does. */
import {describe, expect, it} from 'vitest';

import {t} from '@/lib/copy';
import {protocolTexts} from '@/lib/copy/protocolTexts';
import {PROTOCOL_KEYS, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {PROTOCOL_RULES} from '@/lib/protocol/rules';
import {
  insertion,
  isStartingField,
  missingUsual,
  shownType,
  startingTexts,
  usualDatabases,
  type Insertion,
  type StartingField,
  type StartingText,
} from '@/lib/protocol/startingTexts';
import {protocolReadWith} from '@/test/helpers/protocolFixtures';

const SELECTION = 'protocol_metadata.screening_plan';
const EXTRACTION = 'protocol_metadata.data_extraction_plan';
const ROB = 'protocol_metadata.rob_plan';
const SYNTHESIS = 'protocol_metadata.data_synthesis_strategy';
const DATABASES = 'protocol_metadata.databases';
const OTHER = 'protocol_metadata.other_id_methods';
const FIELDS: StartingField[] = [SELECTION, EXTRACTION, ROB, SYNTHESIS, DATABASES];
const SEVEN_TYPES = ['interventional', 'predictive_model', 'diagnostic', 'prognostic', 'qualitative', 'scoping', 'other'];

const PUBMED = 'MEDLINE (via PubMed)';
const CORE = [PUBMED, 'Embase', 'Scopus'];
const SETS: Record<string, string[]> = {
  interventional: [PUBMED, 'Embase', 'Cochrane Central Register of Controlled Trials (CENTRAL)'],
  predictive_model: [PUBMED, 'Embase', 'Scopus', 'IEEE Xplore'],
  diagnostic: [PUBMED, 'Embase', 'Web of Science Core Collection'],
  prognostic: [PUBMED, 'Embase', 'Web of Science Core Collection'],
  qualitative: [PUBMED, 'Embase', 'CINAHL', 'APA PsycInfo'],
  scoping: [PUBMED, 'Embase', 'CINAHL', 'Scopus'],
  other: CORE,
};

/** The labels of the table, by field and type, in the order of the menu. */
const ROB_LABELS: Record<string, string[]> = {
  interventional: ['robRob2', 'robRobins'],
  predictive_model: ['robProbast'],
  diagnostic: ['robQuadas3', 'robQuadas'],
  prognostic: ['robQuips'],
  qualitative: ['robJbi'],
  scoping: ['robNone'],
  other: [],
};
const SYN_LABELS: Record<string, string[]> = {
  interventional: ['synPool', 'synDescribe'],
  predictive_model: ['synPool', 'synDescribe'],
  diagnostic: ['synPool', 'synDescribe'],
  prognostic: ['synPool', 'synDescribe'],
  qualitative: ['synThematic'],
  scoping: ['synMap'],
  other: ['synDescribe'],
};
const POOL_TEXT: Record<string, string> = {
  interventional: 'synPoolInterventionalText',
  predictive_model: 'synPoolPredictiveText',
  diagnostic: 'synPoolDiagnosticText',
  prognostic: 'synPoolPrognosticText',
};

const labels = (field: StartingField, type: string) => startingTexts(field, type).options.map((option) => option.label);
const option = (field: StartingField, type: string, label: string): StartingText => {
  const found = startingTexts(field, type).options.find((entry) => entry.label === label);
  if (!found) throw new Error(`no option ${label} for ${field}, ${type}`);
  return found;
};

/** Every option of the table, each with the field and the type it is offered for. */
const ALL = FIELDS.flatMap((field) =>
  ['', ...SEVEN_TYPES].flatMap((type) => startingTexts(field, type).options.map((entry) => ({field, type, entry}))),
);
const isShortcut = (entry: StartingText) => t('protocolTexts', entry.label).startsWith('Shortcut: ');
const sentenceOf = (entry: StartingText) => t('protocolTexts', entry.text);
const TEXTS = [...new Set(ALL.map(({entry}) => sentenceOf(entry)))];

describe('which options', () => {
  it.each(SEVEN_TYPES)('offers the options of the table for %s, in its order', (type) => {
    expect(labels(SELECTION, type)).toEqual(['selectTwo', 'selectShort']);
    expect(labels(EXTRACTION, type)).toEqual(['extractTwo', 'extractShort']);
    expect(labels(ROB, type)).toEqual(ROB_LABELS[type]);
    expect(labels(SYNTHESIS, type)).toEqual(SYN_LABELS[type]);
    expect(labels(DATABASES, type)).toEqual(['dbShort']);
    expect(option(DATABASES, type, 'dbShort').items).toEqual([PUBMED, type === 'qualitative' ? 'CINAHL' : 'Embase']);
    expect(option(DATABASES, type, 'dbShort').text).toBe('dbShortText');
    expect(option(DATABASES, type, 'dbShort').note).toBe('alsoOther');
    if (POOL_TEXT[type]) expect(option(SYNTHESIS, type, 'synPool').text).toBe(POOL_TEXT[type]);
    for (const label of ROB_LABELS[type]) expect(option(ROB, type, label).text).toBe(`${label}Text`);
  });

  it.each(['', 'other', 'something-old', 'toString'])(
    'without a usable type (%s): only what does not depend on it, and more is true for three fields',
    (type) => {
      expect(FIELDS.map((field) => labels(field, type))).toEqual([
        ['selectTwo', 'selectShort'],
        ['extractTwo', 'extractShort'],
        [],
        ['synDescribe'],
        ['dbShort'],
      ]);
      expect(FIELDS.map((field) => startingTexts(field, type).more)).toEqual([false, false, true, true, true]);
    },
  );

  it('a usable type never says that a type adds something', () => {
    for (const type of SEVEN_TYPES.filter((entry) => entry !== 'other')) {
      expect(FIELDS.map((field) => startingTexts(field, type).more)).toEqual([false, false, false, false, false]);
    }
  });

  it('a scoping review is offered no tool and no pooling; Not planned and Map the evidence instead', () => {
    expect(labels(ROB, 'scoping').map((label) => t('protocolTexts', label))).toEqual(['Not planned']);
    expect(labels(SYNTHESIS, 'scoping').map((label) => t('protocolTexts', label))).toEqual(['Map the evidence']);
  });

  it('the five fields are the starting fields, and no other', () => {
    expect(PROTOCOL_KEYS.filter(isStartingField).sort()).toEqual([...FIELDS].sort());
  });

  it("shownType: typed wins, also when unsaved; typed null is ''; a stored default nobody chose is ''; a chosen one counts", () => {
    const chosen = protocolReadWith({review_type: 'interventional'});
    const unconfirmed = protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false});
    expect(shownType({review_type: 'diagnostic'}, chosen)).toBe('diagnostic');
    expect(shownType({review_type: 'diagnostic'}, unconfirmed)).toBe('diagnostic');
    expect(shownType({review_type: 'scoping'}, protocolReadWith({}))).toBe('scoping');
    expect(shownType({review_type: null}, chosen)).toBe('');
    expect(shownType({}, unconfirmed)).toBe('');
    expect(shownType({}, chosen)).toBe('interventional');
    expect(shownType({}, protocolReadWith({}))).toBe('');
  });
});

describe('the usual databases', () => {
  it.each(SEVEN_TYPES)('of %s, with the note on trial registers for interventions alone', (type) => {
    expect(usualDatabases(type).items).toEqual(SETS[type]);
    expect(usualDatabases(type).note).toBe(type === 'interventional' ? 'registers' : undefined);
  });

  it.each(['', 'something-old', 'toString', '__proto__'])('without a usable type (%s): the core ones', (type) => {
    expect(usualDatabases(type)).toEqual({items: CORE});
  });

  it('missingUsual: those not in the list under any spelling, in their order; none when all are there', () => {
    expect(missingUsual('interventional', [])).toEqual(SETS.interventional);
    expect(missingUsual('interventional', ['Ours', 'Cochrane Library', 'MEDLINE (PubMed)'])).toEqual(['Embase']);
    expect(missingUsual('qualitative', [' apa psycinfo ', 'cinahl'])).toEqual([PUBMED, 'Embase']);
    expect(missingUsual('', ['scopus', 'EMBASE', 'PubMed'])).toEqual([]);
    expect(missingUsual('', ['Embase (Ovid)', 'PubMed', 'Scopus'])).toEqual(['Embase']);
  });
});

describe('the wording', () => {
  it('says what will be done, never that something was done, checked, verified, approved or validated', () => {
    expect(TEXTS).toHaveLength(20);
    for (const text of TEXTS) {
      expect(text).not.toMatch(/\b(was|were|has been|have been|checked|verified|approved|validated)\b/i);
      expect(text).not.toMatch(/no (existing |similar )?reviews?\b/i);
    }
  });

  it('every shortcut ends with one sentence that starts with "Limit: ", and no other text has one', () => {
    for (const {entry} of ALL) {
      const text = sentenceOf(entry);
      if (isShortcut(entry)) expect(text).toMatch(/\. Limit: [^.]+\.$/);
      else expect(text).not.toContain('Limit:');
    }
  });

  it('a blank with an example keeps its brackets: "for example" and "if any" stand only inside a pair', () => {
    expect(TEXTS.some((text) => text.includes('[agreement, for example 80%]'))).toBe(true);
    for (const text of TEXTS) expect(text.replace(/\[[^[\]]*\]/g, '')).not.toMatch(/for example|if any/);
  });

  it('the two-database sentence never says "listed", whatever the list holds', () => {
    expect(t('protocolTexts', 'dbShortText')).toContain('[name the two]');
    expect(t('protocolTexts', 'dbShortText')).not.toMatch(/listed/i);
  });

  it('no set of databases holds a trial register', () => {
    const items = [...ALL.flatMap(({entry}) => entry.items ?? []), ...['', ...SEVEN_TYPES].flatMap((type) => usualDatabases(type).items)];
    for (const item of items) expect(item).not.toMatch(/clinicaltrials|ictrp|registry|trials register/i);
  });

  it('brackets are balanced and never empty; every text is within every limit of its field', () => {
    for (const text of TEXTS) {
      expect(text.replace(/\[[^[\]]+\]/g, '')).not.toMatch(/[[\]]/);
      expect(text).not.toContain('\n');
    }
    for (const {field, entry} of ALL) {
      if (entry.items) expect(PROTOCOL_RULES[field].safeParse([...entry.items]).success).toBe(true);
      expect(PROTOCOL_RULES[entry.items ? OTHER : field].safeParse(sentenceOf(entry)).success).toBe(true);
    }
  });

  it('every label that starts with "Shortcut: " belongs to a shortcut, and stands last', () => {
    const shortcuts = [protocolTexts.selectShort, protocolTexts.extractShort, protocolTexts.dbShort];
    expect([...new Set(ALL.filter(({entry}) => isShortcut(entry)).map(({entry}) => t('protocolTexts', entry.label)))]).toEqual(shortcuts);
    for (const {field, type, entry} of ALL.filter(({entry}) => isShortcut(entry))) {
      expect(startingTexts(field, type).options.at(-1)).toBe(entry);
    }
  });
});

describe('the insertion', () => {
  const documentWith = (values: Parameters<typeof protocolReadWith>[0] = {}) => protocolReadWith(values).document;
  const inserted = (result: Insertion) => {
    if (result.kind !== 'insert') throw new Error(`not an insertion: ${result.kind}`);
    return result;
  };
  const textAt = (result: Insertion, key: ProtocolFieldKey) => inserted(result).edits[key] as string;
  const selected = (result: Insertion) => {
    const {edits, select} = inserted(result);
    if (!select) throw new Error('nothing selected');
    return (edits[select.key] as string).slice(...select.range);
  };
  const two = option(SELECTION, '', 'selectTwo');
  const TWO = protocolTexts.selectTwoText;
  const insertSelection = (before: string) => insertion(SELECTION, two, documentWith({[SELECTION]: before}));

  it('an empty or blank field takes the text; a filled one keeps its text to the letter, then one empty line, then the text', () => {
    for (const blank of ['', '   ', '\n\n']) expect(textAt(insertSelection(blank), SELECTION)).toBe(TWO);
    expect(textAt(insertSelection(' Ours first. '), SELECTION)).toBe(` Ours first. \n\n${TWO}`);
    expect(textAt(insertSelection('Ours.\n'), SELECTION)).toBe(`Ours.\n\n${TWO}`);
    expect(textAt(insertSelection('Ours.\n\n'), SELECTION)).toBe(`Ours.\n\n${TWO}`);
    expect(textAt(insertSelection('Ours.\r\n'), SELECTION)).toBe(`Ours.\r\n\n${TWO}`);
    expect(textAt(insertSelection('Ours.\n\n\n'), SELECTION)).toBe(`Ours.\n\n\n${TWO}`);
  });

  it('selects the first blank; a text without one puts the cursor at its end', () => {
    expect(selected(insertSelection(''))).toBe('[a third reviewer]');
    // The blank of the new text, not one already there.
    const after = insertSelection('Ours [one].');
    expect(selected(after)).toBe('[a third reviewer]');
    expect(inserted(after).select?.range[0]).toBeGreaterThan('Ours [one].'.length);
    // A textarea counts a stored CRLF as one character, and so does the range.
    const crlf = inserted(insertSelection('One.\r\nTwo.'));
    const shown = (crlf.edits[SELECTION] as string).replaceAll('\r\n', '\n');
    expect(shown.slice(...(crlf.select?.range ?? [0, 0]))).toBe('[a third reviewer]');

    const none = inserted(insertion(ROB, option(ROB, 'scoping', 'robNone'), documentWith({[ROB]: 'Ours.'})));
    const end = (none.edits[ROB] as string).length;
    expect(none.select).toEqual({key: ROB, range: [end, end]});
  });

  it('the same text twice: present', () => {
    expect(insertSelection(TWO)).toEqual({kind: 'present'});
    expect(insertSelection(`Before.\n\n${TWO}\n\nAfter.`)).toEqual({kind: 'present'});
  });

  const short = option(DATABASES, '', 'dbShort');
  const SHORT = protocolTexts.dbShortText;

  it('adds the databases that are missing, in order, and none that is there under another spelling', () => {
    const into = (there: string[], entry = short) => inserted(insertion(DATABASES, entry, documentWith({[DATABASES]: there})));
    expect(into(['Ours', ' embase ']).edits[DATABASES]).toEqual(['Ours', ' embase ', PUBMED]);
    expect(into(['Ours', ' embase ']).added).toEqual([PUBMED]);
    expect(into(['EMBASE.com']).added).toEqual([PUBMED]);
    expect(into(['PubMed (MEDLINE)']).added).toEqual(['Embase']);
    // A platform that sells it is another database.
    expect(into(['Embase (Ovid)']).added).toEqual([PUBMED, 'Embase']);
    expect(into([' cinahl '], option(DATABASES, 'qualitative', 'dbShort')).added).toEqual([PUBMED]);
  });

  it('the two-database shortcut fills Databases and Other sources in one insertion, and selects the first blank of Other sources', () => {
    const result = inserted(insertion(DATABASES, short, documentWith()));
    expect(result.edits).toEqual({[DATABASES]: [PUBMED, 'Embase'], [OTHER]: SHORT});
    expect(result.added).toEqual([PUBMED, 'Embase']);
    expect(result.select?.key).toBe(OTHER);
    expect(selected(result)).toBe('[name the two]');
    expect(textAt(insertion(DATABASES, short, documentWith({[OTHER]: 'Hand search.'})), OTHER)).toBe(`Hand search.\n\n${SHORT}`);
  });

  it('the shortcut with both databases there adds the sentence alone; with the sentence there too: present', () => {
    const both = {[DATABASES]: ['medline (via pubmed)', 'EMBASE']};
    const result = inserted(insertion(DATABASES, short, documentWith(both)));
    expect(result.edits).toEqual({[OTHER]: SHORT});
    expect(result.added).toEqual([]);
    expect(insertion(DATABASES, short, documentWith({...both, [OTHER]: SHORT}))).toEqual({kind: 'present'});
    // The sentence is there and a database is not: the database alone, and no blank to go to.
    const items = inserted(insertion(DATABASES, short, documentWith({[DATABASES]: ['Embase'], [OTHER]: SHORT})));
    expect(items.edits).toEqual({[DATABASES]: ['Embase', PUBMED]});
    expect(items.select).toBeUndefined();
  });

  it('over the limit nothing is added: 3,990 characters; 49 databases and two more; a full Other sources stops both', () => {
    expect(insertSelection('x'.repeat(3990))).toEqual({kind: 'refused', reason: 'At most 4000 characters'});
    const many = Array.from({length: 49}, (_, index) => `Database ${index}`);
    expect(insertion(DATABASES, short, documentWith({[DATABASES]: many}))).toEqual({
      kind: 'refused',
      reason: 'At most 50 items',
    });
    expect(insertion(DATABASES, short, documentWith({[OTHER]: 'x'.repeat(3990)}))).toEqual({
      kind: 'refused',
      reason: 'At most 4000 characters',
    });
  });

  it('changes no other field', () => {
    const values = documentWith();
    const before = structuredClone(values);
    for (const {field, entry} of ALL) {
      const result = inserted(insertion(field, entry, values));
      const allowed = entry.items ? [field, OTHER] : [field];
      expect(Object.keys(result.edits)).toEqual(allowed);
    }
    expect(values).toEqual(before);
    expect(readValue(values, DATABASES)).toEqual([]);
  });
});
