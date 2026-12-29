import { createRef, type ComponentProps, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunHeader } from '@/components/runs/header';
import { Utility } from '../Utility';
import { useBackgroundJobs } from '@/stores/useBackgroundJobs';
import { makeRunHeaderValue } from './_headerTestUtils';

// Copy stub: t(namespace, key) -> key (same convention as the other header tests).
vi.mock('@/lib/copy', () => ({ t: (_n: string, k: string) => k }));

// NotificationCenter reaches the supabase client through its export services; in
// the env-less CI test run that client throws at module load. Stub the boundary
// (it has its own test) so Utility's fold logic is what's under test here.
vi.mock('@/components/navigation/NotificationCenter', () => ({
  NotificationCenter: ({ folded }: { folded?: { open: boolean } }) =>
    folded ? <span data-testid="bell-anchor" data-open={folded.open} /> : <button type="button" aria-label="notif-stub" />,
}));

// useHeaderCompact measures the nearest <header>'s width via getBoundingClientRect.
// Drive that width to exercise the wide (inline) and narrow (folded) tiers.
function setHeaderWidth(width: number) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width, height: 48, top: 0, bottom: 48, left: 0, right: width, x: 0, y: 0, toJSON: () => {},
  } as DOMRect);
}

function renderUtility(children?: ReactNode, props?: Partial<ComponentProps<typeof Utility>>) {
  // RunHeader supplies the <header> ancestor that useHeaderCompact measures.
  return render(
    <RunHeader value={makeRunHeaderValue()}>
      <RunHeader.Right>
        <Utility moreRef={createRef()} {...props}>{children}</Utility>
      </RunHeader.Right>
    </RunHeader>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('run header Utility', () => {
  it('keeps the notification bell inline on a wide header', () => {
    setHeaderWidth(1200);
    renderUtility();
    expect(screen.getByLabelText('notif-stub')).toBeInTheDocument();
  });

  it('folds the bell into the kebab on a narrow header: no inline bell, a Notifications item', async () => {
    setHeaderWidth(400);
    renderUtility();
    expect(screen.queryByLabelText('notif-stub')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'more' }));
    expect(screen.getByRole('menuitem', { name: 'notifications' })).toBeInTheDocument();
  });

  it('opens the notification list from the kebab item', async () => {
    setHeaderWidth(400);
    renderUtility();
    expect(screen.getByTestId('bell-anchor')).toHaveAttribute('data-open', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'more' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'notifications' }));
    expect(screen.getByTestId('bell-anchor')).toHaveAttribute('data-open', 'true');
  });

  it('shows the unread count in the item and a dot on the kebab only when something is unread', async () => {
    setHeaderWidth(400);
    useBackgroundJobs.setState({
      lastReadAt: 0,
      jobs: [{ id: 'j1', status: 'completed', completedAt: 5 }, { id: 'j2', status: 'failed', completedAt: 6 }] as never,
    });
    renderUtility();
    expect(screen.getByTestId('kebab-attention')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'more' }));
    expect(screen.getByRole('menuitem', { name: 'notifications (2)' })).toBeInTheDocument();
  });

  it('shows no kebab dot with nothing unread', () => {
    setHeaderWidth(400);
    useBackgroundJobs.setState({ lastReadAt: 100, jobs: [] });
    renderUtility();
    expect(screen.queryByTestId('kebab-attention')).not.toBeInTheDocument();
  });

  describe('what the menu holds, by width', () => {
    const business = <RunHeader.MenuItem onSelect={() => {}}>reopen</RunHeader.MenuItem>;
    /** The menu in order, a separator as "---". */
    async function menuRows() {
      await userEvent.click(screen.getByRole('button', { name: 'more' }));
      return [...screen.getByRole('menu').querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) =>
        el.getAttribute('role') === 'separator' ? '---' : el.textContent,
      );
    }

    it.each([
      [1200, ['reopen', '---', 'helpButton']],
      [400, ['reopen', '---', 'notifications', 'togglePanel', 'helpButton']],
    ])('%ipx: business items, a separator, the rest', async (width, rows) => {
      setHeaderWidth(width);
      renderUtility(business, { onTogglePanel: vi.fn() });
      expect(await menuRows()).toEqual(rows);
    });

    it.each([
      [1200, ['helpButton']],
      [400, ['notifications', 'togglePanel', 'helpButton']],
    ])('%ipx: no separator without business items', async (width, rows) => {
      setHeaderWidth(width);
      renderUtility(undefined, { onTogglePanel: vi.fn() });
      expect(await menuRows()).toEqual(rows);
    });

    it.each([
      [1200, ['reopen', '---', 'commandGoToArticle', 'helpButton']],
      [400, ['reopen', '---', 'commandGoToArticle', 'notifications', 'togglePanel', 'helpButton']],
    ])('%ipx: "Go to article…" comes right after the separator', async (width, rows) => {
      setHeaderWidth(width);
      const onGoToArticle = vi.fn();
      renderUtility(business, { onTogglePanel: vi.fn(), onGoToArticle });
      expect(await menuRows()).toEqual(rows);
      await userEvent.click(screen.getByRole('menuitem', { name: 'commandGoToArticle' }));
      expect(onGoToArticle).toHaveBeenCalledOnce();
    });

    it.each([1200, 400])('%ipx: help is never inline, nor is the bug report', (width) => {
      setHeaderWidth(width);
      renderUtility();
      expect(screen.queryByRole('button', { name: 'helpButton' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'sendFeedback' })).not.toBeInTheDocument();
    });
  });
});
