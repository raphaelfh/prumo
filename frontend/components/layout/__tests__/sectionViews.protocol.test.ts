import {describe, expect, it} from 'vitest';
import {getSectionViews, viewFromUrl} from '@/components/layout/sectionViews';

const views = getSectionViews('protocol');
const at = (search: string) => viewFromUrl(views, new URLSearchParams(search)).value;

describe('the protocol views', () => {
  it('offers Document, the default, and Board', () => {
    expect(views.map((v) => v.label)).toEqual(['Document', 'Board']);
    expect(views.map((v) => v.urlParam)).toEqual(['protocolTab', 'protocolTab']);
    expect(at('?protocolTab=board')).toBe('board');
  });

  it('reads an unknown or missing view as the default', () => {
    expect(at('')).toBe('document');
    expect(at('?protocolTab=nonsense')).toBe('document');
  });
});
