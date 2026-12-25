import {describe, expect, it} from 'vitest';

import {documentToSave, newBlocksStrategy, sameDocument, type StrategyDocument} from '@/lib/search/strategyDocument';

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
