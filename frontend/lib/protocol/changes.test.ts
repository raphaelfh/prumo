import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';

import {changesOf, diffDocuments, removesExclusion} from './changes';
import {PROTOCOL_FIELDS, type ProtocolFieldKey} from './fields';

const doc = (values: Parameters<typeof protocolReadWith>[0]) => protocolReadWith(values).document;
const ORDER = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];

describe('diffDocuments', () => {
  it('lists the changed fields in page order', () => {
    const before = doc({review_title: 'Old'});
    const after = doc({
      'protocol_metadata.funding': 'Own funds',
      review_title: 'New',
      'protocol_metadata.databases': [' PubMed ', '  ', 'Embase'],
      'picots.population.description': '  Adults  ',
    });
    const changes = diffDocuments(before, after);
    expect(changes.map((change) => change.key)).toEqual(
      ORDER.filter((key) =>
        ['review_title', 'picots.population.description', 'protocol_metadata.databases', 'protocol_metadata.funding'].includes(key),
      ),
    );
    // What is stored: stripped, blank rows dropped.
    expect(changes.find((c) => c.key === 'protocol_metadata.databases')).toMatchObject({before: [], after: ['PubMed', 'Embase']});
    expect(changes.find((c) => c.key === 'picots.population.description')?.after).toBe('Adults');
  });

  it('is not a change when only blank rows or the stage key order differ', () => {
    const before = doc({'eligibility_criteria.inclusion': ['a']});
    const after = doc({'eligibility_criteria.inclusion': ['a', '', '  ']});
    expect(diffDocuments(before, after)).toEqual([]);
  });
});

describe('removesExclusion', () => {
  const excl = (items: string[], key = 'eligibility_criteria.exclusion') => doc({[key]: items});

  it('notices an exclusion removed or reworded', () => {
    expect(removesExclusion(excl(['no children']), excl([]))).toBe(true);
    expect(removesExclusion(excl(['no children']), excl(['no kids']))).toBe(true);
    expect(removesExclusion(excl(['x'], 'picots.outcomes.exclusion'), excl([], 'picots.outcomes.exclusion'))).toBe(true);
  });

  it('does not notice one added or moved to another element', () => {
    expect(removesExclusion(excl([]), excl(['no children']))).toBe(false);
    const moved = removesExclusion(
      excl(['no children'], 'picots.population.exclusion'),
      excl(['no children'], 'picots.outcomes.exclusion'),
    );
    expect(moved).toBe(false);
    expect(removesExclusion(excl(['a']), excl(['a', 'b']))).toBe(false);
  });
});

describe('changesOf', () => {
  it('lists every edited field in page order, also one chosen over a stored text that equals the read', () => {
    const document = doc({review_title: 'Old', 'protocol_metadata.funding': 'None'});
    const changes = changesOf(
      {'protocol_metadata.funding': ' Own funds ', review_title: 'Old', 'protocol_metadata.databases': ['a', ' ']},
      document,
    );
    expect(changes.map((change) => change.key)).toEqual(
      ORDER.filter((key) => ['review_title', 'protocol_metadata.databases', 'protocol_metadata.funding'].includes(key)),
    );
    expect(changes[0]).toMatchObject({before: 'Old', after: 'Old'});
    expect(changes[1]).toMatchObject({before: [], after: ['a']});
    expect(changes[2]).toMatchObject({before: 'None', after: ' Own funds '});
  });
});
