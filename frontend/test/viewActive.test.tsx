/** A view that is kept but hidden shows nothing over the page, hears no key and writes nothing in the header. */
import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useRef, useState, type ReactNode} from 'react';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

// pdfjs-dist uses browser APIs that jsdom lacks: the legacy build loads in Node.
import * as legacyPdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
vi.mock('pdfjs-dist', () => legacyPdfjs);
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({select: () => ({eq: () => ({eq: () => ({maybeSingle: async () => ({data: null, error: null})})})})}),
    storage: {from: () => ({createSignedUrl: async () => ({data: null, error: null})})},
  },
}));

import {AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle} from '@/components/ui/alert-dialog';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@/components/ui/dialog';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Sheet, SheetContent, SheetDescription, SheetTitle} from '@/components/ui/sheet';
import {HeaderActionsProvider, useHeaderActions, useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {useViewActive, ViewActive} from '@/contexts/ViewActiveContext';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {useListKeyboardShortcuts} from '@/hooks/useListKeyboardShortcuts';

const {PrumoPdfViewer} = await import('@/pdf-viewer/PrumoPdfViewer');

const view = (shown: boolean, children: ReactNode) => (
  <ViewActive value={shown}>
    <div hidden={!shown}>{children}</div>
  </ViewActive>
);

/** Its text lives above the content, as every form of the two views keeps it. */
function TypedDialog() {
  const [text, setText] = useState('');
  return (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Typed</DialogTitle>
        <DialogDescription>Typed</DialogDescription>
        <input aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      </DialogContent>
    </Dialog>
  );
}

const CONTENTS: [string, string, ReactNode][] = [
  ['dialog', 'dialog', <TypedDialog key="dialog" />],
  [
    'alert dialog',
    'alertdialog',
    <AlertDialog key="alert" open>
      <AlertDialogContent>
        <AlertDialogTitle>Sure?</AlertDialogTitle>
        <AlertDialogDescription>Sure?</AlertDialogDescription>
      </AlertDialogContent>
    </AlertDialog>,
  ],
  [
    'sheet',
    'dialog',
    <Sheet key="sheet" open>
      <SheetContent side="right">
        <SheetTitle>Sheet</SheetTitle>
        <SheetDescription>Sheet</SheetDescription>
      </SheetContent>
    </Sheet>,
  ],
  [
    'popover',
    'dialog',
    <Popover key="popover" open>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent>Filters</PopoverContent>
    </Popover>,
  ],
  [
    'menu',
    'menu',
    <DropdownMenu key="menu" open>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Item</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  ],
];

describe('what stands over the page', () => {
  it.each(CONTENTS)('a hidden view shows no %s, and shows it again', async (_, role, content) => {
    const {rerender} = render(view(true, content));
    await screen.findByRole(role);
    const box = screen.queryByRole('textbox', {name: 'Text'});
    if (box) await userEvent.type(box, 'asthma');
    rerender(view(false, content));
    expect(screen.queryByRole(role, {hidden: true})).toBeNull();
    rerender(view(true, content));
    await screen.findByRole(role);
    if (box) expect(screen.getByRole('textbox', {name: 'Text'})).toHaveValue('asthma');
  });
});

describe('the keyboard', () => {
  const chord = vi.fn();
  const filter = vi.fn();

  function Listeners() {
    const search = useRef<HTMLInputElement>(null);
    useKeyboardShortcuts({bindings: [{type: 'chord', key: 'b', handler: chord}], enabled: true});
    useListKeyboardShortcuts({searchInputRef: search, setFilterPopoverOpen: filter, filterPopoverOpen: false});
    return <input ref={search} aria-label="Search" />;
  }

  const press = () => {
    fireEvent.keyDown(document.body, {key: 'b'});
    fireEvent.keyDown(document.body, {key: 'f'});
    return fireEvent.keyDown(document.body, {key: 'f', ctrlKey: true});
  };

  it('a hidden view hears no shortcut', () => {
    const {rerender} = render(view(false, <Listeners />));
    // `fireEvent` answers true when nobody prevented the key.
    expect(press()).toBe(true);
    expect(chord).not.toHaveBeenCalled();
    expect(filter).not.toHaveBeenCalled();
    rerender(view(true, <Listeners />));
    expect(press()).toBe(false);
    expect(chord).toHaveBeenCalledTimes(1);
    expect(filter).toHaveBeenCalledTimes(1);
  });

  describe('of a document viewer', () => {
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
    beforeAll(() => {
      // jsdom has no layout: as a browser does, null under what is not displayed.
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.closest('[hidden]') ? null : this.parentElement;
        },
      });
    });
    afterAll(() => {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent);
      else Reflect.deleteProperty(HTMLElement.prototype, 'offsetParent');
    });

    it('a hidden document viewer leaves Ctrl+F alone', () => {
      const viewer = <PrumoPdfViewer source={null} />;
      const {rerender} = render(view(true, viewer));
      expect(fireEvent.keyDown(window, {key: 'f', ctrlKey: true})).toBe(false);
      rerender(view(false, viewer));
      expect(fireEvent.keyDown(window, {key: 'f', ctrlKey: true})).toBe(true);
    });
  });
});

describe('the header', () => {
  function Page({name}: {name: string}) {
    useSetHeaderActions(name);
    return null;
  }
  const Bar = () => <header>{useHeaderActions()}</header>;
  const pages = (order: string[], shown: string) => (
    <HeaderActionsProvider>
      <Bar />
      {order.map((name) => (
        <ViewActive key={name} value={name === shown}>
          <Page name={name} />
        </ViewActive>
      ))}
    </HeaderActionsProvider>
  );

  it("the header holds the visible view's actions through a switch, in both orders", () => {
    for (const order of [['First', 'Second'], ['Second', 'First']]) {
      const {rerender, unmount} = render(pages(order, 'First'));
      expect(screen.getByRole('banner')).toHaveTextContent(/^First$/);
      rerender(pages(order, 'Second'));
      expect(screen.getByRole('banner')).toHaveTextContent(/^Second$/);
      rerender(pages(order, 'First'));
      expect(screen.getByRole('banner')).toHaveTextContent(/^First$/);
      unmount();
    }
  });
});

it('without the context everything is on', () => {
  const Says = () => <p>{useViewActive() ? 'on' : 'off'}</p>;
  render(<Says />);
  expect(screen.getByText('on')).toBeInTheDocument();
});
