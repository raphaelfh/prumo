import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {ResizablePanel} from './resizable-panel';
import {TooltipProvider} from './tooltip';

const STORAGE_KEY = 'prumo:test-panel:width';

describe('ResizablePanel', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders children with default width', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const aside = screen.getByTestId('content').parentElement!;
    expect(aside.style.width).toBe('280px');
  });

  it('reads persisted width from localStorage', () => {
    localStorage.setItem(STORAGE_KEY, '320');
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const aside = screen.getByTestId('content').parentElement!;
    expect(aside.style.width).toBe('320px');
  });

  it('falls back to default when stored value is invalid', () => {
    localStorage.setItem(STORAGE_KEY, 'garbage');
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const aside = screen.getByTestId('content').parentElement!;
    expect(aside.style.width).toBe('280px');
  });

  it('clamps width within min and max during drag', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const handle = screen.getByRole('separator');

    act(() => {
      fireEvent.mouseDown(handle, {clientX: 280});
    });
    act(() => {
      fireEvent.mouseMove(document, {clientX: 1000});
    });
    act(() => {
      fireEvent.mouseUp(document, {clientX: 1000});
    });

    const aside = screen.getByTestId('content').parentElement!;
    expect(aside.style.width).toBe('400px');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('400');
  });

  it('calls onCollapse when released below snap threshold', () => {
    const onCollapse = vi.fn();
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right" onCollapse={onCollapse}>
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const handle = screen.getByRole('separator');

    act(() => {
      fireEvent.mouseDown(handle, {clientX: 280});
    });
    act(() => {
      fireEvent.mouseMove(document, {clientX: 100});
    });
    act(() => {
      fireEvent.mouseUp(document, {clientX: 100});
    });

    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('toggles collapse on handle click without drag', () => {
    const onCollapse = vi.fn();
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right" onCollapse={onCollapse}>
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const handle = screen.getByRole('separator');

    act(() => {
      fireEvent.mouseDown(handle, {clientX: 280});
    });
    act(() => {
      fireEvent.mouseUp(document, {clientX: 280});
    });

    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('returns null when collapsed', () => {
    const {container} = render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right" collapsed>
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    expect(container.querySelector('aside')).toBeNull();
  });

  it('exposes ARIA separator attributes', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div data-testid="content">child</div>
      </ResizablePanel>,
    );
    const handle = screen.getByRole('separator');
    expect(handle).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle).toHaveAttribute('aria-valuemin', '240');
    expect(handle).toHaveAttribute('aria-valuemax', '400');
    expect(handle).toHaveAttribute('aria-valuenow', '280');
  });

  it('the handle points at the panel it resizes', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div>content</div>
      </ResizablePanel>,
    );
    const controlled = screen.getByRole('separator').getAttribute('aria-controls')!;
    expect(document.getElementById(controlled)).toBe(screen.getByRole('complementary'));
  });

  it('animates in on expand: mounts at width 0 then widens (no instant pop)', () => {
    let rafCb: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCb = cb;
      return 1;
    });

    const props = {
      id: 'test-panel',
      defaultWidth: 280,
      minWidth: 240,
      maxWidth: 400,
      snapCollapseAt: 200,
      side: 'right' as const,
    };
    const {container, rerender} = render(
      <ResizablePanel {...props} collapsed>
        <div>content</div>
      </ResizablePanel>,
    );
    expect(container.querySelector('aside')).toBeNull();

    rerender(
      <ResizablePanel {...props} collapsed={false}>
        <div>content</div>
      </ResizablePanel>,
    );
    const aside = container.querySelector('aside') as HTMLElement;
    expect(aside).toBeTruthy();
    expect(aside.style.width).toBe('0px');

    act(() => {
      rafCb?.(0);
    });
    expect(aside.style.width).toBe('280px');
  });

  it('keeps inner content at a fixed width so it does not squish during the slide', () => {
    const {container} = render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div>content</div>
      </ResizablePanel>,
    );
    const inner = container.querySelector('[data-resizable-content]') as HTMLElement;
    expect(inner).toBeTruthy();
    expect(inner.style.width).toBe('280px');
  });

  it('is width-led: the panel itself does not fade (opacity lives on the content)', () => {
    const {container} = render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div>content</div>
      </ResizablePanel>,
    );
    const aside = container.querySelector('aside') as HTMLElement;
    expect(aside.className).not.toContain('opacity');
    expect(aside.style.opacity).toBe('');
  });

  it('shows its bar on keyboard focus', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div>content</div>
      </ResizablePanel>,
    );
    expect(screen.getByRole('separator').firstElementChild).toHaveClass('group-focus-visible/handle:opacity-100');
  });

  it('does not set a native title on the drag handle (uses the shared tooltip)', () => {
    render(
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right">
        <div>content</div>
      </ResizablePanel>,
    );
    expect(screen.getByRole('separator')).not.toHaveAttribute('title');
  });

  it('renders the handle as a tooltip trigger when a label is provided', () => {
    render(
      <TooltipProvider>
        <ResizablePanel
          id="test-panel"
          defaultWidth={280}
          minWidth={240}
          maxWidth={400}
          snapCollapseAt={200}
          side="right"
          tooltipLabel="Collapse"
          shortcut={['mod', 'B']}
        >
          <div>content</div>
        </ResizablePanel>
      </TooltipProvider>,
    );
    const handle = screen.getByRole('separator');
    expect(handle).toBeInTheDocument();
    expect(handle).not.toHaveAttribute('title');
  });
});

describe('ResizablePanel options', () => {
  const base = {id: 'test-panel', defaultWidth: 360, minWidth: 320, maxWidth: 640, snapCollapseAt: 300, side: 'left' as const};
  const handle = () => screen.getByRole('separator');
  const aside = () => document.getElementById('test-panel')!;
  const drag = (from: number, to: number) => {
    act(() => {
      fireEvent.mouseDown(handle(), {clientX: from});
    });
    act(() => {
      fireEvent.mouseMove(document, {clientX: to});
    });
    act(() => {
      fireEvent.mouseUp(document, {clientX: to});
    });
  };

  beforeEach(() => localStorage.clear());

  it('keeps the content mounted while collapsed', () => {
    const view = (collapsed: boolean) => (
      <ResizablePanel {...base} keepMounted collapsed={collapsed}>
        <input aria-label="Note" />
      </ResizablePanel>
    );
    const {rerender} = render(view(true));
    const input = screen.getByLabelText('Note');
    expect(aside()).not.toBeVisible();

    rerender(view(false));
    expect(aside()).toBeVisible();
    expect(screen.getByLabelText('Note')).toBe(input);
  });

  it('never collapses when it is not collapsible', () => {
    const onCollapse = vi.fn();
    render(
      <ResizablePanel {...base} collapsible={false} onCollapse={onCollapse}>
        <div>content</div>
      </ResizablePanel>,
    );
    drag(100, 100);
    fireEvent.keyDown(handle(), {key: 'Enter'});
    fireEvent.keyDown(handle(), {key: ' '});
    drag(100, 900);

    expect(onCollapse).not.toHaveBeenCalled();
    expect(aside().style.width).toBe('320px');
  });

  it('moves the handle the way the arrow points', () => {
    render(
      <ResizablePanel {...base} arrowsFollowSide>
        <div>content</div>
      </ResizablePanel>,
    );
    fireEvent.keyDown(handle(), {key: 'ArrowLeft'});
    expect(aside().style.width).toBe('376px');
    fireEvent.keyDown(handle(), {key: 'ArrowRight'});
    expect(aside().style.width).toBe('360px');
  });

  it('jumps to the ends with Home and End, and a double-click resets', () => {
    render(
      <ResizablePanel {...base} homeEndKeys resetOnDoubleClick handleLabel="Resize it">
        <div>content</div>
      </ResizablePanel>,
    );
    expect(screen.getByRole('separator', {name: 'Resize it'})).toBeInTheDocument();
    fireEvent.keyDown(handle(), {key: 'End'});
    expect(aside().style.width).toBe('640px');
    fireEvent.keyDown(handle(), {key: 'Home'});
    expect(aside().style.width).toBe('320px');
    fireEvent.doubleClick(handle());
    expect(aside().style.width).toBe('360px');
    expect(localStorage.getItem('prumo:test-panel:width')).toBe('360');
  });

  it('follows a maximum that changes, and keeps the chosen width for later', () => {
    localStorage.setItem('prumo:test-panel:width', '600');
    const view = (maxWidth: number) => (
      <ResizablePanel {...base} maxWidth={maxWidth}>
        <div>content</div>
      </ResizablePanel>
    );
    const {rerender} = render(view(400));
    expect(aside().style.width).toBe('400px');
    expect(handle()).toHaveAttribute('aria-valuenow', '400');
    rerender(view(640));
    expect(aside().style.width).toBe('600px');
  });

  it('resets to the default even when a small window shows less', () => {
    localStorage.setItem('prumo:test-panel:width', '600');
    render(
      <ResizablePanel {...base} maxWidth={330} resetOnDoubleClick>
        <div>content</div>
      </ResizablePanel>,
    );
    fireEvent.doubleClick(handle());
    expect(aside().style.width).toBe('330px');
    expect(localStorage.getItem('prumo:test-panel:width')).toBe('360');
  });

  it('has a 44px target on a coarse pointer when asked, and covers without a handle', () => {
    const {rerender} = render(
      <ResizablePanel {...base} coarseTarget ariaLabel="Named">
        <div data-testid="content">content</div>
      </ResizablePanel>,
    );
    expect(screen.getByRole('complementary', {name: 'Named'})).toBeInTheDocument();
    expect(handle().className).toContain('[@media(pointer:coarse)]:w-11');
    expect(handle().className).toContain('[@media(pointer:coarse)]:h-11');
    const content = screen.getByTestId('content');

    rerender(
      <ResizablePanel {...base} cover ariaLabel="Named">
        <div data-testid="content">content</div>
      </ResizablePanel>,
    );
    expect(screen.queryByRole('separator')).toBeNull();
    expect(aside().style.width).toBe('');
    expect(screen.getByTestId('content')).toBe(content);
  });

  it('with reduced motion the panel has its full width in its first frame', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === '(prefers-reduced-motion: reduce)',
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const panel = (collapsed: boolean) => (
      <ResizablePanel id="test-panel" defaultWidth={280} minWidth={240} maxWidth={400} snapCollapseAt={200} side="right" collapsed={collapsed}>
        <div data-testid="content">child</div>
      </ResizablePanel>
    );
    const {rerender} = render(panel(true));

    rerender(panel(false));

    expect(screen.getByTestId('content').closest('aside')!.style.width).toBe('280px');
  });
});
