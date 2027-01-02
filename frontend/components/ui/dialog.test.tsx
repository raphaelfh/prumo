import {useState, type ReactElement} from 'react';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from './dialog';
import {Sheet, SheetContent, SheetDescription, SheetTitle} from './sheet';

function open(content: ReactElement) {
  render(<Dialog open>{content}</Dialog>);
  return screen.getByRole('dialog');
}

const classesOf = (el: Element) => el.className.split(/\s+/);

describe('DialogContent frame', () => {
  it.each([
    [undefined, 'sm:max-w-[560px]', 'sm:max-h-[85dvh]'],
    ['sm', 'sm:max-w-[400px]', 'sm:max-h-[85dvh]'],
    ['md', 'sm:max-w-[560px]', 'sm:max-h-[85dvh]'],
    ['lg', 'sm:max-w-[800px]', 'sm:max-h-[85dvh]'],
  ] as const)('size=%s is %s wide and %s tall', (size, width, height) => {
    const dialog = open(
      <DialogContent size={size}>
        <DialogTitle>T</DialogTitle>
        <DialogDescription>D</DialogDescription>
      </DialogContent>,
    );
    expect(classesOf(dialog)).toEqual(expect.arrayContaining([width, height, 'sm:h-fit']));
    // No size is a fixed height: short content must not leave dead space.
    expect(classesOf(dialog)).not.toContain('sm:h-[85dvh]');
  });

  it('is a bottom sheet below sm and honours reduced motion', () => {
    const dialog = open(
      <DialogContent>
        <DialogTitle>T</DialogTitle>
        <DialogDescription>D</DialogDescription>
      </DialogContent>,
    );
    expect(classesOf(dialog)).toEqual(
      expect.arrayContaining(['bottom-0', 'rounded-t-xl', 'max-sm:data-[state=open]:slide-in-from-bottom', 'motion-reduce:animate-none', 'p-0']),
    );
    expect(classesOf(dialog).some((c) => c.startsWith('translate-') || c.startsWith('-translate-'))).toBe(false);
  });

  it('owns padding in header, body and footer, and the body scrolls', () => {
    open(
      <DialogContent>
        <DialogHeader data-testid="h"><DialogTitle>T</DialogTitle><DialogDescription>D</DialogDescription></DialogHeader>
        <DialogBody data-testid="b">body</DialogBody>
        <DialogFooter data-testid="f">footer</DialogFooter>
      </DialogContent>,
    );
    expect(classesOf(screen.getByTestId('h'))).toEqual(expect.arrayContaining(['px-5', 'pt-5']));
    expect(classesOf(screen.getByTestId('b'))).toEqual(expect.arrayContaining(['min-h-0', 'overflow-y-auto', 'px-5']));
    expect(classesOf(screen.getByTestId('f'))).toEqual(expect.arrayContaining(['px-5', 'pb-[max(1.25rem,env(safe-area-inset-bottom))]', 'sm:justify-end']));
  });

  it('sizes the body from its content, not from a share of a frame that has no height of its own', () => {
    open(
      <DialogContent>
        <DialogTitle>T</DialogTitle>
        <DialogDescription>D</DialogDescription>
        <DialogBody data-testid="b">body</DialogBody>
      </DialogContent>,
    );
    // flex-1 is a basis of 0%: read as zero, it leaves only the body's padding on screen.
    expect(classesOf(screen.getByTestId('b'))).toContain('flex-auto');
    expect(classesOf(screen.getByTestId('b'))).not.toContain('flex-1');
  });

  it('gives the body last-of-type:pb-5 when there is no footer, and still renders the close button', () => {
    const dialog = open(
      <DialogContent>
        <DialogHeader data-testid="h"><DialogTitle>T</DialogTitle><DialogDescription>D</DialogDescription></DialogHeader>
        <DialogBody data-testid="b">body</DialogBody>
      </DialogContent>,
    );
    expect(classesOf(screen.getByTestId('b'))).toEqual(expect.arrayContaining(['last-of-type:pb-5']));
    expect(screen.getByRole('button', {name: 'Close'})).toBeInTheDocument();
    expect(dialog).toContainElement(screen.getByRole('button', {name: 'Close'}));
  });

  it('has a named close button that can be turned off', () => {
    const {unmount} = render(
      <Dialog open>
        <DialogContent><DialogTitle>T</DialogTitle><DialogDescription>D</DialogDescription></DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('button', {name: 'Close'})).toBeInTheDocument();
    unmount();
    open(
      <DialogContent showCloseButton={false}>
        <DialogTitle>T</DialogTitle>
        <DialogDescription>D</DialogDescription>
      </DialogContent>,
    );
    expect(screen.queryByRole('button', {name: 'Close'})).toBeNull();
  });
});

describe.each([
  ['dialog', {Root: Dialog, Content: DialogContent, Title: DialogTitle, Description: DialogDescription}],
  ['sheet', {Root: Sheet, Content: SheetContent, Title: SheetTitle, Description: SheetDescription}],
])('typed text and a %s that closes', (_kind, {Root, Content, Title, Description}) => {
  function Typing({keepsText, was = ''}: {keepsText?: boolean; was?: string}) {
    const [shown, setShown] = useState(true);
    const [text, setText] = useState(was);
    return (
      <Root open={shown} onOpenChange={setShown}>
        <Content keepsText={keepsText}>
          <Title>New section</Title>
          <Description>D</Description>
          <input aria-label="name" value={text} onChange={(event) => setText(event.target.value)} />
          <input aria-label="find" type="search" />
        </Content>
      </Root>
    );
  }
  const dialog = () => screen.queryByRole('dialog', {name: 'New section', hidden: true});
  const question = () => screen.queryByRole('alertdialog', {name: 'Close and lose what you typed?'});
  // Radix turns the pointer off on the page beneath.
  const person = userEvent.setup({pointerEventsCheck: 0});
  const outside = () => person.click(document.body);

  it.each([
    ['Escape', () => person.keyboard('{Escape}')],
    ['a click outside', outside],
  ])('%s asks first, and both answers hold', async (_what, close) => {
    render(<Typing />);
    // Radix listens outside from the next tick on.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await person.type(screen.getByLabelText('name'), 'Outcomes');
    await close();
    await person.click(within(question()!).getByRole('button', {name: 'Keep editing'}));
    expect(question()).toBeNull();
    expect(screen.getByLabelText('name')).toHaveValue('Outcomes');

    await close();
    await person.click(within(question()!).getByRole('button', {name: 'Close without saving'}));
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it('asks nothing when no text was typed, only cleared or searched for', async () => {
    render(<Typing was="Kept" />);
    await person.clear(screen.getByLabelText('name'));
    await person.type(screen.getByLabelText('find'), 'pain');
    await person.keyboard('{Escape}');
    expect(question()).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('asks nothing where the text is kept, or for the button that says Close', async () => {
    const {unmount} = render(<Typing keepsText />);
    await person.type(screen.getByLabelText('name'), 'Outcomes{Escape}');
    expect(dialog()).toBeNull();
    unmount();
    render(<Typing />);
    await person.type(screen.getByLabelText('name'), 'Outcomes');
    await person.click(screen.getByRole('button', {name: 'Close'}));
    expect(question()).toBeNull();
    expect(dialog()).toBeNull();
  });
});
