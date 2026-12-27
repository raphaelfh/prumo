import {describe, expect, it} from 'vitest';

import {sameQuery, searchState} from '@/lib/protocol/searchState';
import {protocolQueryRead} from '@/test/helpers/protocolFixtures';

const saved = (query_text: string) => protocolQueryRead({origin: 'saved', protocol_text: query_text, query_text});
const typed = protocolQueryRead({origin: 'typed', protocol_text: 'asthma'});

describe('searchState', () => {
  it.each([
    ['none', 'an empty query', protocolQueryRead(), '', 'none'],
    ['none', 'a query', protocolQueryRead(), 'asthma', 'none'],
    ['typed', 'the equal text', typed, 'asthma', 'typed'],
    ['typed', 'another text', typed, 'wheeze', 'typed'],
    ['saved', 'the equal text', saved('asthma'), 'asthma', 'same'],
    ['saved', 'another text', saved('asthma'), 'wheeze', 'different'],
  ])('%s, with %s', (_, __, read, working, state) => {
    expect(searchState(read, working)).toBe(state);
  });

  it.each(['\r\nasthma\r\n', '\nasthma', 'asthma\n\n'])('line breaks around the query are no part of it: %j', (text) => {
    expect(searchState(saved(text), 'asthma')).toBe('same');
    expect(searchState(saved('asthma'), text)).toBe('same');
  });

  it.each([' asthma', 'asthma ', '\n asthma\n'])('a space around it is: %j', (text) => {
    expect(searchState(saved(text), 'asthma')).toBe('different');
  });

  it('a line break inside the query counts', () => {
    expect(sameQuery('asthma\nAND wheeze', 'asthma AND wheeze')).toBe(false);
  });
});
