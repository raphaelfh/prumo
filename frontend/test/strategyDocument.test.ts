import {describe, expect, it} from 'vitest';

import {
  addConcept,
  addTerm,
  canBeNearby,
  documentToSave,
  hasTerm,
  newBlocksStrategy,
  removeConcept,
  removeTerm,
  renameConcept,
  replaceTerm,
  restoreConcept,
  sameDocument,
  sameFigures,
  termProblem,
  withPeerReview,
  type BlocksStrategy,
  type StrategyDocument,
} from '@/lib/search/strategyDocument';

const blocks = (over: object = {}) =>
  ({version: 1, mode: 'blocks', concepts: [], known_articles: [], reused: [], ...over}) as unknown as StrategyDocument;
const text = (over: object = {}) =>
  ({version: 1, mode: 'text', query_text: 'asthma', known_articles: [], reused: [], ...over}) as unknown as StrategyDocument;
const concept = (terms: object[], name = 'P') => ({id: 'c1', name, terms});

describe('documentToSave', () => {
  it('trims a name and keeps its inner spaces', () => {
    const saved = documentToSave(blocks({concepts: [concept([], '  Heart   failure ')]}));
    expect(saved).toMatchObject({concepts: [{name: 'Heart   failure', element: null}]});
  });

  it('collapses the spaces of term and heading text', () => {
    const terms = [
      {kind: 'word', text: '  heart \u00a0 failure '},
      {kind: 'nearby', text: 'heart   failure'},
      {kind: 'mesh', heading: ' Heart   Failure ', descriptor: 'D006333'},
    ];
    expect(documentToSave(blocks({concepts: [concept(terms)]}))).toMatchObject({
      concepts: [
        {
          terms: [
            {kind: 'word', text: 'heart failure'},
            {kind: 'nearby', text: 'heart failure'},
            {kind: 'mesh', heading: 'Heart Failure', narrower: true},
          ],
        },
      ],
    });
  });

  it('only trims the notes and reasons', () => {
    const saved = documentToSave(
      blocks({
        limits: {humans: {reason: ' adults  only '}},
        reused: [{kind: 'filter', note: ' a  note ', reference: ' a  ref '}],
      }),
    );
    expect(saved).toMatchObject({
      limits: {humans: {reason: 'adults  only'}},
      reused: [{note: 'a  note', reference: 'a  ref'}],
    });
    expect(documentToSave(text({limits_note: '  two  spaces '}))).toMatchObject({limits_note: 'two  spaces'});
  });

  it('writes every optional field', () => {
    expect(documentToSave(blocks())).toMatchObject({limits: {dates: null, languages: null, types: null, humans: null}});
    expect(documentToSave(blocks({limits: {dates: {from_date: '2020-01-01', reason: 'r'}}}))).toMatchObject({
      limits: {dates: {from_date: '2020-01-01', to_date: null}},
    });
    expect(documentToSave(text())).toHaveProperty('limits_note', null);
  });

  it('stores a blank limits note as null and a DOI in lower case', () => {
    expect(documentToSave(text({limits_note: '  '}))).toHaveProperty('limits_note', null);
    const saved = documentToSave(text({known_articles: [{kind: 'doi', value: '10.1000/ABC'}]}));
    expect(saved.known_articles).toEqual([{kind: 'doi', value: '10.1000/abc'}]);
  });

  it('leaves the query as it was typed', () => {
    expect(documentToSave(text({query_text: ' a  AND b '}))).toHaveProperty('query_text', ' a  AND b ');
  });
});

describe('sameDocument', () => {
  it('ignores the order of the keys and what the server would trim', () => {
    const reordered = {reused: [], known_articles: [], query_text: 'asthma', mode: 'text', version: 1, limits_note: null};
    expect(sameDocument(text(), reordered as unknown as StrategyDocument)).toBe(true);
  });

  it('sees a real difference', () => {
    expect(sameDocument(text(), text({query_text: 'asthma '}))).toBe(false);
  });

  it('counts the order of the terms', () => {
    const a = {kind: 'word', text: 'a'};
    const b = {kind: 'word', text: 'b'};
    expect(sameDocument(blocks({concepts: [concept([a, b])]}), blocks({concepts: [concept([b, a])]}))).toBe(false);
  });
});

describe('sameFigures', () => {
  const word = (term: string) => ({kind: 'word', text: term});
  const dates = (from_date: string, reason = 'r') => ({dates: {from_date, reason}});
  const other = (terms: object[]) => ({...concept(terms), id: 'c2'});
  const two = (over: object = {}) => blocks({concepts: [concept([word('a')]), other([word('b')])], ...over});

  it.each<[string, StrategyDocument, boolean, boolean]>([
    ['its own terms', two({concepts: [concept([word('a'), word('x')]), other([word('b')])]}), false, true],
    ['the terms of another', two({concepts: [concept([word('a')]), other([word('x')])]}), true, false],
    ['a limit', two({limits: dates('2020-01-01')}), true, false],
    ['a name', two({concepts: [concept([word('a')], 'New'), other([word('b')])]}), true, true],
    ['an empty concept', two({concepts: [concept([word('a')]), other([word('b')]), {...other([]), id: 'c3'}]}), true, true],
  ])('a change of %s', (_, changed, count, without) => {
    expect(sameFigures(two(), changed, 'c1')).toEqual({count, without});
  });

  it('the reason of a limit is no part of the query', () => {
    const [a, b] = ['why', 'because'].map((reason) => two({limits: dates('2020-01-01', reason)}));
    expect(sameFigures(a, b, 'c1')).toEqual({count: true, without: true});
  });
});

describe('a version 2 document', () => {
  const review = {name: 'Ana Souza', reviewed_on: '2026-01-10', note: null, query_text: 'asthma[tiab]'};

  it('a version 2 document keeps its review', () => {
    const document = blocks({version: 2, peer_review: review, concepts: [concept([])]});
    const changed = renameConcept(document as BlocksStrategy, 'c1', 'Population');

    expect(documentToSave(changed)).toHaveProperty('version', 2);
    expect((documentToSave(changed) as BlocksStrategy).peer_review).toEqual(review);
  });

  it('sameDocument counts the review', () => {
    const reviewed = (over: object = {}) => blocks({version: 2, peer_review: {...review, ...over}});

    expect(sameDocument(reviewed(), reviewed())).toBe(true);
    expect(sameDocument(reviewed(), reviewed({name: 'Rui Lima'}))).toBe(false);
    expect(sameDocument(reviewed(), blocks({version: 2, peer_review: null}))).toBe(false);
  });
});

describe('the peer review of a document', () => {
  const review = {name: 'Ana Souza', reviewed_on: '2026-01-10', note: null, query_text: ' asthma[tiab] '};
  const saved = (over: object) => documentToSave(blocks({version: 2, peer_review: {...review, ...over}})).peer_review;

  it('without a review the document is version 1 and has no key', () => {
    for (const document of [blocks(), blocks({version: 2, peer_review: review})]) {
      const without = withPeerReview(document, null);
      expect(without.version).toBe(1);
      expect('peer_review' in without).toBe(false);
    }
  });

  it('with one it is version 2', () => {
    const before = blocks();
    expect(withPeerReview(before, review)).toEqual({...before, version: 2, peer_review: review});
    expect(before).toEqual(blocks());
  });

  it('a text strategy too', () => {
    const reviewed = withPeerReview(text(), review);
    expect(reviewed).toEqual({...text(), version: 2, peer_review: review});
    expect(withPeerReview(reviewed, null)).toEqual(text());
  });

  it('writes a review as the server stores it', () => {
    expect(saved({name: '  Ana  Souza \n', note: '\n One\n\n two  \n'})).toEqual({
      ...review,
      name: 'Ana  Souza',
      note: 'One\n\n two',
    });
    expect(saved({note: ' \n\u0085 '})).toEqual(review);
    expect(saved({note: undefined})).toEqual(review);
  });

  it('without a review there is no key', () => {
    for (const over of [{peer_review: null}, {peer_review: undefined}, {}]) {
      expect('peer_review' in documentToSave(blocks(over))).toBe(false);
      expect('peer_review' in documentToSave(text(over))).toBe(false);
    }
  });

  it.each([
    [
      'a reused note',
      blocks({reused: [{kind: 'filter', note: 'read\u0085', reference: 'r'}]}),
      (document: StrategyDocument) => document.reused[0].note,
    ],
    [
      'a limits note',
      text({limits_note: 'read\u0085'}),
      (document: StrategyDocument) => document.mode === 'text' && document.limits_note,
    ],
    [
      'the note of a review',
      blocks({version: 2, peer_review: {...review, note: 'read\u0085'}}),
      (document: StrategyDocument) => document.peer_review?.note,
    ],
  ])('strips what the server strips: %s', (_, document, read) => {
    expect(read(documentToSave(document))).toBe('read');
  });
});

describe('newBlocksStrategy', () => {
  const proposal = (element: 'population' | 'outcomes', suggested: boolean) => ({
    element,
    name: element === 'population' ? 'Population' : 'Outcomes',
    description: '',
    suggested,
  });

  it('starts the suggested concepts with no term', () => {
    const document = newBlocksStrategy([proposal('population', true), proposal('outcomes', false)]);
    expect(document.concepts).toMatchObject([{name: 'Population', element: 'population', terms: []}]);
    expect(document.concepts[0].id).toMatch(/^[a-z0-9-]{1,36}$/);
  });

  it('starts Concept 1 with an empty protocol', () => {
    expect(newBlocksStrategy([]).concepts).toMatchObject([{name: 'Concept 1', element: null, terms: []}]);
  });
});

describe('edits of a blocks strategy', () => {
  const word = (value: string) => ({kind: 'word' as const, text: value});
  const nearby = (value: string) => ({kind: 'nearby' as const, text: value});
  const mesh = {kind: 'mesh' as const, heading: 'Heart Failure', descriptor: 'D006333', narrower: true};
  const start = (...terms: object[]) => blocks({concepts: [concept(terms)]}) as BlocksStrategy;
  const terms = (document: BlocksStrategy) => document.concepts[0].terms;
  /** Runs an edit and fails when it changed what it was given. */
  const applied = (document: BlocksStrategy, edit: (d: BlocksStrategy) => BlocksStrategy) => {
    const before = structuredClone(document);
    const next = edit(document);
    expect(document).toEqual(before);
    return next;
  };

  it('addConcept takes the proposal, or the number of its place, or the next that is free', () => {
    const one = applied(start(), (d) => addConcept(d, {element: 'outcomes', name: 'Outcomes', description: '', suggested: false}));
    expect(one.concepts[1]).toMatchObject({name: 'Outcomes', element: 'outcomes', terms: []});
    const two = addConcept(addConcept(one, null), null);
    expect(two.concepts.map((c) => c.name)).toEqual(['P', 'Outcomes', 'Concept 3', 'Concept 4']);
    expect(new Set(two.concepts.map((c) => c.id)).size).toBe(4);
    expect(addConcept(removeConcept(two, two.concepts[2].id), null).concepts.at(-1)?.name).toBe('Concept 5');
  });

  it('addConcept stops at ten', () => {
    let document = start();
    for (let i = 0; i < 12; i += 1) document = addConcept(document, null);
    expect(document.concepts).toHaveLength(10);
  });

  it('renameConcept and removeConcept touch only their concept', () => {
    const two = addConcept(start(), null);
    expect(applied(two, (d) => renameConcept(d, 'c1', 'People')).concepts.map((c) => c.name)).toEqual(['People', 'Concept 2']);
    expect(applied(two, (d) => removeConcept(d, 'c1')).concepts.map((c) => c.name)).toEqual(['Concept 2']);
    expect(renameConcept(two, 'c1', 'P')).toBe(two);
  });

  it('the same term twice stays once', () => {
    const one = applied(start(), (d) => addTerm(d, 'c1', word('heart failure')));
    expect(terms(one)).toEqual([word('heart failure')]);
    expect(addTerm(one, 'c1', word('Heart  Failure'))).toBe(one);
    expect(terms(addTerm(one, 'c1', nearby('heart failure')))).toHaveLength(2);
    const headed = addTerm(one, 'c1', mesh);
    expect(addTerm(headed, 'c1', {...mesh, narrower: false})).toBe(headed);
  });

  it('a concept holds 100 terms', () => {
    let document = start();
    for (let i = 0; i < 101; i += 1) document = addTerm(document, 'c1', word(`w${i}`));
    expect(terms(document)).toHaveLength(100);
  });

  it('replaceTerm changes one term, and with a term already there one stays', () => {
    const two = start(word('heart failure'), nearby('heart failure'), mesh);
    expect(terms(applied(two, (d) => replaceTerm(d, 'c1', 0, nearby('heart failure'))))).toEqual([nearby('heart failure'), mesh]);
    expect(terms(replaceTerm(two, 'c1', 2, {...mesh, narrower: false}))[2]).toEqual({...mesh, narrower: false});
  });

  it('removeTerm takes the one at the index', () => {
    const two = start(word('a'), word('b'));
    expect(terms(applied(two, (d) => removeTerm(d, 'c1', 0)))).toEqual([word('b')]);
  });
});

describe('what a term may be', () => {
  it('canBeNearby needs two words and no wildcard', () => {
    expect(canBeNearby('heart failure')).toBe(true);
    for (const value of ['sepsis', 'heart fail*', 'heart -', '  ']) expect(canBeNearby(value)).toBe(false);
  });

  it('termProblem holds the bounds of the server', () => {
    expect(termProblem('sepsis')).toBeNull();
    expect(termProblem('  - ')).toBe('empty');
    expect(termProblem('a'.repeat(200))).toBeNull();
    expect(termProblem('a'.repeat(201))).toBe('long');
    for (const value of ['"heart"', 'heart [mh]']) expect(termProblem(value)).toBe('characters');
  });
});

describe('restoreConcept', () => {
  const named = (...ids: string[]) =>
    blocks({concepts: ids.map((id) => ({id, name: id, terms: []}))}) as BlocksStrategy;
  const ids = (document: BlocksStrategy) => document.concepts.map((c) => c.id);
  const gone = named('b').concepts[0];

  it('goes before what followed it, whatever else was removed or added', () => {
    expect(ids(restoreConcept(named('a', 'c'), gone, 1, ['c']))).toEqual(['a', 'b', 'c']);
    expect(ids(restoreConcept(named('c', 'd'), gone, 1, ['c']))).toEqual(['b', 'c', 'd']);
  });

  it('with its followers gone it takes the place it had', () => {
    expect(ids(restoreConcept(named('a', 'd'), gone, 1, ['c']))).toEqual(['a', 'b', 'd']);
    expect(ids(restoreConcept(named('a'), gone, 5, []))).toEqual(['a', 'b']);
  });

  it('changes nothing when it is there or there is no room', () => {
    const there = named('a', 'b');
    expect(restoreConcept(there, gone, 0, [])).toBe(there);
    const full = named(...Array.from({length: 10}, (_, i) => `x${i}`));
    expect(restoreConcept(full, gone, 0, [])).toBe(full);
  });
});

describe('hasTerm', () => {
  const mesh = {kind: 'mesh', heading: 'Asthma', descriptor: 'D001249', narrower: false} as const;
  const held = concept([{kind: 'nearby', text: 'Heart  failure'}, mesh]) as BlocksStrategy['concepts'][number];

  it('a word and nearby words are the same text', () => {
    expect(hasTerm(held, {kind: 'word', text: 'heart failure'})).toBe(true);
    expect(hasTerm(held, {kind: 'word', text: 'heart'})).toBe(false);
  });

  it('a heading is its descriptor, and never a word', () => {
    expect(hasTerm(held, {...mesh, narrower: true})).toBe(true);
    expect(hasTerm(held, {...mesh, descriptor: 'D000001'})).toBe(false);
    expect(hasTerm(held, {kind: 'word', text: 'asthma'})).toBe(false);
  });
});
