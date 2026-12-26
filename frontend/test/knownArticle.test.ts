import {describe, expect, it} from 'vitest';

import {parseKnownArticle} from '@/lib/search/knownArticle';

describe('parseKnownArticle', () => {
  it.each([
    ['31452104', {kind: 'pmid', value: '31452104'}],
    ['  7  ', {kind: 'pmid', value: '7'}],
    ['https://pubmed.ncbi.nlm.nih.gov/31452104/', {kind: 'pmid', value: '31452104'}],
    ['https://pubmed.ncbi.nlm.nih.gov/31452104', {kind: 'pmid', value: '31452104'}],
    ['https://pubmed.ncbi.nlm.nih.gov/31452104/?from=x#abstract', {kind: 'pmid', value: '31452104'}],
    ['10.1056/NEJMoa1911303', {kind: 'doi', value: '10.1056/nejmoa1911303'}],
    ['https://doi.org/10.1056/NEJMoa1911303', {kind: 'doi', value: '10.1056/nejmoa1911303'}],
    ['https://doi.org/10.1002/(SICI)1097%3C1%3E', {kind: 'doi', value: '10.1002/(sici)1097<1>'}],
  ])('reads %s', (text, article) => {
    expect(parseKnownArticle(text)).toEqual(article);
  });

  it.each([
    '',
    'heart failure',
    '0123',
    '1234567890',
    '10.12/short-registrant',
    '10.1056/has space',
    '10.1056/has"quote',
    '10.1056/has[bracket]',
    `10.1056/${'a'.repeat(201)}`,
    // Longer in lower case, as the server measures it.
    `10.1056/${'\u0130'.repeat(150)}`,
    'https://example.org/31452104',
    'https://doi.org/heart',
    'https://doi.org/10.1056/%E0%A4%A',
    'https://pubmed.ncbi.nlm.nih.gov/?term=asthma',
  ])('refuses %s', (text) => {
    expect(parseKnownArticle(text)).toBeNull();
  });
});
