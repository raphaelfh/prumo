import {describe, expect, it} from 'vitest';

import {articlesViewOf, oldSearchLink, searchViewLink, sourcesLink, viewOf} from './view';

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

describe('articlesViewOf', () => {
  it.each([
    ['tab=articles', 'articles'],
    ['tab=articles&articlesTab=articles', 'articles'],
    ['tab=articles&articlesTab=sources', 'sources'],
    ['tab=articles&articlesTab=x', 'articles'],
  ])('%s is the view %s', (query, view) => {
    expect(articlesViewOf(params(query))).toBe(view);
  });

  it('the link to Sources opens it', () => {
    const link = new URL(sourcesLink('p1'), 'https://prumo.test');
    expect(link.pathname + link.search).toBe('/projects/p1?tab=articles&articlesTab=sources');
    expect(articlesViewOf(link.searchParams)).toBe('sources');
  });
});

describe('oldSearchLink', () => {
  const SOURCES = 'tab=articles&articlesTab=sources';
  it.each([
    ['tab=search&searchTab=strategy', 'tab=protocol&protocolTab=search'],
    ['tab=search&searchTab=strategy&searchPanel=log&section=methods&x=1', 'tab=protocol&protocolTab=search&x=1'],
    ['tab=search', SOURCES],
    ['tab=search&searchPanel=paste', `${SOURCES}&searchPanel=paste`],
    ['tab=search&searchPanel=log', `${SOURCES}&searchPanel=log`],
    ['tab=search&searchPanel=register&x=1', `${SOURCES}&searchPanel=register&x=1`],
    ['tab=search&articleId=a1&articleEditor=edit&articleView=related', SOURCES],
    ['tab=search&searchTab=sources&searchPanel=paste', `${SOURCES}&searchPanel=paste`],
    ['tab=search&searchTab=x', SOURCES],
    ['tab=protocol&searchTab=strategy', null],
    ['tab=articles&searchPanel=paste', null],
    ['searchTab=strategy', null],
  ])('%s leads to %s', (query, next) => {
    const found = oldSearchLink(params(query));
    expect(found && Object.fromEntries(found)).toEqual(next && Object.fromEntries(params(next)));
  });

  it.each(['tab=search&searchTab=strategy', 'tab=search&articleId=a1'])('leaves %s as it was given', (query) => {
    const given = params(query);
    oldSearchLink(given);
    expect(given.toString()).toBe(query);
  });
});
