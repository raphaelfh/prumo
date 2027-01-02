/** The limits of a strategy whose view is hidden and shown again: the dialog goes and comes back, what is written stays. */
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {LimitsSection} from '@/components/search/strategy/LimitsSection';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';

const DOCUMENT = {
  version: 1,
  mode: 'blocks',
  concepts: [],
  limits: {dates: null, languages: null, types: null, humans: null},
  known_articles: [],
  reused: [],
} as unknown as BlocksStrategy;

/** `counted`: how many boxes hold a text that cannot be saved yet. */
function mount() {
  const heard = {counted: 0, edits: [] as StrategyDocument[]};
  const onUnfinished = (change: 1 | -1) => (heard.counted += change);
  const onEdit = vi.fn((next: StrategyDocument) => heard.edits.push(next) > 0);
  const section = (visible: boolean) => (
    <LimitsSection
      document={DOCUMENT}
      saved={null}
      revision={0}
      canReview
      locked={false}
      visible={visible}
      onEdit={onEdit}
      onUnfinished={onUnfinished}
    />
  );
  const {rerender} = render(section(true));
  return {heard, show: (visible: boolean) => rerender(section(visible))};
}

const dialog = () => within(screen.getByRole('dialog'));
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
async function open(name: string) {
  await userEvent.click(screen.getByRole('button', {name: 'Add a limit'}));
  await userEvent.click(await screen.findByRole('menuitem', {name}));
  await screen.findByRole('dialog');
}
async function writeHalf() {
  await open('Publication type');
  await userEvent.click(dialog().getByRole('checkbox', {name: 'Review'}));
  await userEvent.type(dialog().getByRole('textbox', {name: 'Reason'}), 'Only');
}

describe('LimitsSection, hidden', () => {
  it('takes its dialog off the page, still counts what is written in it, and shows it again', async () => {
    const {heard, show} = mount();
    await writeHalf();
    show(false);
    await gone();
    expect(heard.counted).toBe(1);
    show(true);
    expect(await screen.findByRole('dialog', {name: 'Publication type'})).toBeInTheDocument();
    expect(dialog().getByRole('checkbox', {name: 'Review'})).toBeChecked();
    expect(dialog().getByRole('textbox', {name: 'Reason'})).toHaveValue('Only');
    await userEvent.type(dialog().getByRole('textbox', {name: 'Reason'}), ' reviews');
    await userEvent.click(dialog().getByRole('button', {name: 'Add'}));
    await gone();
    expect(heard.edits).toMatchObject([{limits: {types: {types: ['Review'], reason: 'Only reviews'}}}]);
    expect(heard.counted).toBe(0);
  });

  it.each([
    ['Cancel', () => userEvent.click(dialog().getByRole('button', {name: 'Cancel'}))],
    ['Close', () => userEvent.click(dialog().getByRole('button', {name: 'Close'}))],
    [
      'Escape, which asks,',
      async () => {
        await userEvent.keyboard('{Escape}');
        await userEvent.click(await screen.findByRole('button', {name: 'Close without saving'}));
      },
    ],
  ])('%s drops what was written, and the next limit starts empty', async (_, close) => {
    const {heard} = mount();
    await writeHalf();
    await close();
    await gone();
    expect(heard.counted).toBe(0);
    await open('Publication type');
    expect(dialog().getByRole('checkbox', {name: 'Review'})).not.toBeChecked();
    expect(dialog().getByRole('textbox', {name: 'Reason'})).toHaveValue('');
  });
});
