import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunHeader } from '@/components/runs/header';
import * as mobile from '@/hooks/use-mobile';
import { Utility } from '../Utility';
import { makeRunHeaderValue } from './_headerTestUtils';
import type { RunHeaderValue } from '../RunHeaderContext';
vi.mock('@/lib/copy', () => ({ t: (_n: string, k: string) => k }));
// Its import graph reaches the supabase client (see Utility.test).
vi.mock('@/components/navigation/NotificationCenter', () => ({ NotificationCenter: () => null }));

function setHeaderWidth(width: number) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect);
}

async function openHelp(value?: Partial<RunHeaderValue>, item = 'helpButton') {
  render(
    <RunHeader value={makeRunHeaderValue(value)}>
      <RunHeader.Right><Utility moreRef={createRef()} /></RunHeader.Right>
    </RunHeader>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'more' }));
  await userEvent.click(screen.getByRole('menuitem', { name: item }));
  return screen.findByRole('dialog', { name: 'helpTitle' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([1200, 400])('run header help, header %ipx wide', (width) => {
  it('opens a dialog listing shortcuts and glossary', async () => {
    setHeaderWidth(width);
    await openHelp();
    expect(screen.getByText('shortcutsHeading')).toBeInTheDocument();
    expect(screen.getByText('glossaryHeading')).toBeInTheDocument();
    // Every shortcut label and combo.
    [
      'shortcutPalette', 'shortcutNextPrev', 'shortcutJumpNext', 'shortcutTogglePdf',
      'shortcutSectionNav', 'shortcutSidebar', 'shortcutEsc',
    ].forEach((k) => expect(screen.getByText(k)).toBeInTheDocument());
    ['⌘K', '[ / ]', '⌘↵', '⌘⇧B', '⌘\\', '⌘B', 'Esc'].forEach((combo) =>
      expect(screen.getByText(combo)).toBeInTheDocument());
    // All five glossary entries.
    ['glossaryExtract', 'glossaryConsensus', 'glossaryFinalize', 'glossaryBlind', 'glossaryDiffer'].forEach((k) =>
      expect(screen.getByText(k)).toBeInTheDocument());
  });

  it('QA runs swap the extraction glossary entry for Assessment', async () => {
    setHeaderWidth(width);
    await openHelp({ kind: 'qa' });
    expect(screen.getByText('glossaryAssessment')).toBeInTheDocument();
    expect(screen.queryByText('glossaryExtract')).toBeNull();
  });

  it('closing gives the focus back to "More options"', async () => {
    setHeaderWidth(width);
    await openHelp();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'more' })).toHaveFocus());
  });
});

it('on touch, without a keyboard, help names and lists no shortcut', async () => {
  vi.spyOn(mobile, 'useIsCoarsePointer').mockReturnValue(true);
  await openHelp({}, 'helpTitle');
  expect(screen.queryByText('shortcutsHeading')).toBeNull();
  expect(screen.queryByText('shortcutPalette')).toBeNull();
  expect(screen.getByText('glossaryHeading')).toBeInTheDocument();
});
