import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';

vi.mock('@/contexts/ProjectContext', () => ({useProject: () => ({project: {name: 'Yoga for pain'}})}));

import {ExportExcludedReportsButton} from './ScreeningToolbarActions';

it('names the excluded reports file after the project', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<ExportExcludedReportsButton rows={[]} />);
  await userEvent.click(screen.getByRole('button'));
  expect(click.mock.contexts[0]).toHaveProperty('download', 'yoga-for-pain-excluded-reports.csv');
});
