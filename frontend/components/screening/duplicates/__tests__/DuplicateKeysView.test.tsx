import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {singleKeysOn} from '@/lib/singleKeys';
import {DuplicateKeysView} from '../DuplicateKeysView';

describe('DuplicateKeysView', () => {
  it('has the switch for single keys, and lists none of them while it is off', async () => {
    render(<DuplicateKeysView />);
    expect(screen.getAllByRole('term')).toHaveLength(7);
    const single = screen.getByRole('switch', {name: 'Single-key shortcuts'});
    await userEvent.click(single);
    expect(singleKeysOn()).toBe(false);
    expect(screen.queryAllByRole('term')).toEqual([]);
    await userEvent.click(single);
    expect(screen.getAllByRole('term')).toHaveLength(7);
  });
});
