/** One status region: empty at first, the same node for good, and every news read once. */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {DuplicateAnnouncer, type Announcement} from '@/components/screening/duplicates/DuplicateAnnouncer';
import type {DuplicateStatusRead} from '@/services/duplicateGroupsService';

type Status = DuplicateStatusRead['check']['status'];
const read = (status: Status, groups = 0): DuplicateStatusRead => ({
  check: {status, finished_at: status === 'done' ? '2026-10-02T10:00:00Z' : null, records: 8, outdated: false},
  groups,
  removed: 0,
});
const CHECK = {requestFailed: false, stopped: false};

function setup(status?: DuplicateStatusRead) {
  const props = {check: {...CHECK, status}, announcement: null as Announcement | null};
  const view = render(<DuplicateAnnouncer {...props} />);
  const update = (next: Partial<typeof props>) => {
    Object.assign(props, next);
    view.rerender(<DuplicateAnnouncer {...props} />);
  };
  return {update, region: screen.getByRole('status')};
}

describe('DuplicateAnnouncer', () => {
  it('is empty at first, and stays one node', () => {
    const {update, region} = setup();
    expect(region).toBeEmptyDOMElement();
    update({check: {...CHECK, status: read('running')}});
    expect(region).toBeEmptyDOMElement();
    update({check: {...CHECK, status: read('done', 12)}});
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Check finished. 12 groups to compare.');
  });

  it.each([
    [1, 'Check finished. 1 group to compare.'],
    [0, 'Check finished. No duplicates to compare.'],
  ])('words %s groups', (groups, text) => {
    const {update, region} = setup(read('pending'));
    update({check: {...CHECK, status: read('done', groups)}});
    expect(region).toHaveTextContent(text);
  });

  it('says nothing of a check that was already done', () => {
    const {region} = setup(read('done', 3));
    expect(region).toBeEmptyDOMElement();
  });

  it('says that the check failed, was refused, or cannot be read', () => {
    const {update, region} = setup(read('running'));
    update({check: {...CHECK, status: read('failed')}});
    expect(region).toHaveTextContent('The duplicate check did not finish.');
    update({check: {...CHECK, status: read('running'), stopped: true}});
    expect(region).toHaveTextContent('Could not read the duplicate check.');
    update({check: {...CHECK, status: read('never'), requestFailed: true}});
    expect(region).toHaveTextContent('The duplicate check did not finish.');
  });

  it('says the same text twice as two news', () => {
    const {update, region} = setup();
    update({announcement: {text: 'Restored.'}});
    const first = region.firstChild;
    expect(region).toHaveTextContent('Restored.');
    update({announcement: {text: 'Restored.'}});
    expect(region).toHaveTextContent('Restored.');
    expect(region.firstChild).not.toBe(first);
  });
});
