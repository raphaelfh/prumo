/** The last page that can be asked for. The hook is mocked: a hundred pages are not walked through here. */
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, expect, it, vi} from 'vitest';

vi.mock('@/hooks/search/usePubmedRecords', async (original) => ({
  ...(await original<typeof import('@/hooks/search/usePubmedRecords')>()),
  usePubmedRecords: vi.fn(),
}));

import {PubmedRecords} from '@/components/search/strategy/PubmedRecords';
import {usePubmedRecords} from '@/hooks/search/usePubmedRecords';
import {wordFinder} from '@/lib/search/conceptWords';
import {checkRead, recordsRead} from '@/test/helpers/searchHarness';

const LAST_PAGE = 'Only the first 1,000 records can be shown here.';
const END = 'Those are all the records.';
const another = vi.fn();

beforeEach(() => another.mockClear());

function renderAtTheEnd(count: number) {
  vi.mocked(usePubmedRecords).mockReturnValue({
    order: 'best',
    page: 99,
    shown: {read: recordsRead({count, page: 99}), askedText: 'asthma', order: 'best', page: 99},
    loading: false,
    failed: null,
    show: vi.fn(),
    another,
    again: vi.fn(),
  });
  const check = {
    result: checkRead({count}),
    askedAt: 0,
    askedText: 'asthma',
    checking: false,
    failed: null,
    checkAgain: vi.fn(),
  };
  render(
    <PubmedRecords
      projectId="p1"
      check={check}
      queryText="asthma"
      outdated={false}
      outdatedId="outdated"
      visible
      find={wordFinder([])}
      signs={[]}
      keySigns={[]}
    />,
  );
}

it.each([
  ['at page 100 Another 10 is off and says only the first 1,000 are shown', 1234, LAST_PAGE, END],
  ['at page 100 of 1,000 records those are all', 1000, END, LAST_PAGE],
])('%s', async (_, count, reason, other) => {
  renderAtTheEnd(count);
  const button = screen.getByRole('button', {name: 'Another 10'});
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveAccessibleDescription(reason);
  expect(within(screen.getByRole('status')).getByText(reason)).toBeInTheDocument();
  expect(screen.queryByText(other)).toBeNull();
  await userEvent.click(button);
  expect(another).not.toHaveBeenCalled();
});
