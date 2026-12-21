import {render, screen} from '@testing-library/react';
import {expect, it} from 'vitest';

import {PageHeader} from './PageHeader';

it('shows the section description in one bar', () => {
  const {container} = render(<PageHeader description="About this section" />);
  expect(container.querySelector('[data-slot="page-header"]')).toContainElement(screen.getByText('About this section'));
});
