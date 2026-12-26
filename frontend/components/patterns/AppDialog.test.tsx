import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {AppDialog} from './AppDialog';
import {t} from '@/lib/copy';

/** A dialog opened by state: no Radix trigger to give the focus back to. */
function Page({removeOpener, onCloseAutoFocus, mountOnOpen}: {
  removeOpener?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  mountOnOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dialog = (
    <AppDialog open={open} onOpenChange={setOpen} title="Title" onCloseAutoFocus={onCloseAutoFocus}>
      <p>Body</p>
    </AppDialog>
  );
  return (
    <>
      {!(removeOpener && open) && <button onClick={() => setOpen(true)}>Open</button>}
      {(!mountOnOpen || open) && dialog}
    </>
  );
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', {name: 'Open'}));
  await screen.findByRole('dialog');
}

const opener = () => screen.getByRole('button', {name: 'Open'});

describe('AppDialog focus', () => {
  it.each([
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['Cancel', (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', {name: t('common', 'cancel')}))],
  ])('returns to the opener on %s', async (_label, close) => {
    const user = userEvent.setup();
    render(<Page />);
    await openDialog(user);
    await close(user);
    await waitFor(() => expect(opener()).toHaveFocus());
  });

  it('returns to the opener when the dialog is mounted already open', async () => {
    const user = userEvent.setup();
    render(<Page mountOnOpen />);
    await openDialog(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener()).toHaveFocus());
  });

  it('does not throw when the opener is gone', async () => {
    const user = userEvent.setup();
    render(<Page removeOpener />);
    await openDialog(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it("leaves the focus to the caller's own handler", async () => {
    const user = userEvent.setup();
    const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault());
    render(<Page onCloseAutoFocus={onCloseAutoFocus} />);
    await openDialog(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalled());
    expect(opener()).not.toHaveFocus();
  });
});
