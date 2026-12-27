import {describe, expect, it} from 'vitest';

import {oldStrategyLink, searchViewLink, viewOf} from './view';

const params = (query: string) => new URLSearchParams(query);

describe('viewOf', () => {
  it.each([
    ['tab=protocol', 'document'],
    ['tab=protocol&protocolTab=board', 'board'],
    ['tab=protocol&protocolTab=search', 'search'],
    ['tab=protocol&protocolTab=x', 'document'],
  ])('%s is the view %s', (query, view) => {
    expect(viewOf(params(query))).toBe(view);
  });

  it('the link to the Search view opens it', () => {
    const link = new URL(searchViewLink('p1'), 'https://prumo.test');
    expect(link.pathname + link.search).toBe('/projects/p1?tab=protocol&protocolTab=search');
    expect(viewOf(link.searchParams)).toBe('search');
  });
});

describe('oldStrategyLink', () => {
  it.each([
    ['tab=search&searchTab=strategy', 'tab=protocol&protocolTab=search'],
    ['tab=search&searchTab=strategy&searchPanel=log&section=methods&x=1', 'tab=protocol&protocolTab=search&x=1'],
    ['tab=search', null],
    ['tab=search&searchTab=sources&searchPanel=paste', null],
    ['tab=protocol&searchTab=strategy', null],
    ['searchTab=strategy', null],
  ])('%s leads to %s', (query, next) => {
    const found = oldStrategyLink(params(query));
    expect(found && Object.fromEntries(found)).toEqual(next && Object.fromEntries(params(next)));
  });

  it('leaves the address it was given as it is', () => {
    const given = params('tab=search&searchTab=strategy');
    oldStrategyLink(given);
    expect(given.toString()).toBe('tab=search&searchTab=strategy');
  });
});
