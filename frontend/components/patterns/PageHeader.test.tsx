import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {PageHeader} from './PageHeader';

const bar = (container: HTMLElement) => container.querySelector('[data-slot="page-header"]')!;

describe('PageHeader', () => {
  it('takes no height below lg when it has nothing to show', () => {
    const {container} = render(<PageHeader actions={false} />);
    expect(bar(container).className).toContain('hidden');
    expect(bar(container).className).toContain('lg:flex');
  });

  it.each([
    ['a title', {title: 'Title'}],
    ['a description', {description: 'About'}],
    ['an action', {actions: <button type="button">Save</button>}],
    ['a leading slot', {leading: <span>Back</span>}],
  ])('stays a flex bar with %s', (_label, props) => {
    const {container} = render(<PageHeader {...props} />);
    expect(bar(container).className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(bar(container).className).toContain('flex');
  });
});
