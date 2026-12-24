/**
 * ListDetailSplitShell: only what is new over the Articles shell — maximize,
 * the Escape chain, the code-matched chord and the list staying mounted.
 * Layout (dock/stack, pinned panel toggle, ⌘⇧B) stays asserted in
 * ArticlesSplitShell.test.tsx, which runs through this shell.
 *
 * matchMedia: frontend/test/setup.ts stubs `matches: false` for every query,
 * so each test picks desktop or narrow explicitly.
 */
import {act, createEvent, fireEvent, render, screen} from '@testing-library/react';
import {type ReactNode, useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {ListDetailSplitShell, type ListDetailSplitShellProps} from '@/components/layout/ListDetailSplitShell';
import {HeaderActionsProvider, useHeaderActions, usePanelToggle} from '@/contexts/HeaderActionsContext';

function setMatches(matches: boolean) {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
            // Desktop satisfies min-width only; a max-width (phone) query never matches there.
            matches: matches && query.includes('min-width'),
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => {},
        }),
    });
}

/** Phone: (max-width: 639px) matches, (min-width: 1024px) does not ⇒ one pane at a time. */
function setPhone() {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
            matches: query.includes('max-width'),
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => {},
        }),
    });
}

/** (min-width: 1024px) matches ⇒ desktop ⇒ docked split. */
const setDesktop = () => setMatches(true);
const setNarrow = () => setMatches(false);

function PanelToggleOutlet() {
    return <>{usePanelToggle()}</>;
}

function ActionsSlot() {
    return <div data-testid="actions-slot">{useHeaderActions()}</div>;
}

const spy = vi.fn();
const onClearSelection = vi.fn();
const onClearChecked = vi.fn();

type HarnessProps = Partial<Omit<ListDetailSplitShellProps, 'panelOpen' | 'onPanelOpenChange'>> & {
    initialOpen?: boolean;
    initialSelection?: boolean;
    initialChecked?: number;
    sibling?: ReactNode;
};

/** Owns open state, and makes selection and checked rows clearable, as a caller would. */
function Harness({initialOpen = true, initialSelection = false, initialChecked = 0, sibling, ...rest}: HarnessProps) {
    const [open, setOpen] = useState(initialOpen);
    const [hasSelection, setHasSelection] = useState(initialSelection);
    const [checkedCount, setCheckedCount] = useState(initialChecked);
    return (
        <HeaderActionsProvider>
            <ListDetailSplitShell
                list={<input aria-label="search"/>}
                panel={<div data-testid="panel-body"><input aria-label="field"/></div>}
                panelOpen={open}
                onPanelOpenChange={(o) => {
                    spy(o);
                    setOpen(o);
                }}
                idPrefix="t-shell"
                toggleLabel="Toggle panel"
                hasSelection={hasSelection}
                onClearSelection={() => {
                    onClearSelection();
                    setHasSelection(false);
                }}
                checkedCount={checkedCount}
                onClearChecked={() => {
                    onClearChecked();
                    setCheckedCount(0);
                }}
                {...rest}
            />
            <PanelToggleOutlet/>
            <ActionsSlot/>
            {sibling}
        </HeaderActionsProvider>
    );
}

function Counter() {
    const [n, setN] = useState(0);
    return <button type="button" onClick={() => setN(n + 1)}>{`count ${n}`}</button>;
}

const list = () => document.querySelector('[data-testid="t-shell-list"]');
const panelEl = () => document.querySelector('[data-testid="t-shell-panel"]');

const pressMaximize = () =>
    fireEvent.keyDown(window, {key: '\\', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
const pressToggle = () => fireEvent.keyDown(window, {key: 'B', ctrlKey: true, metaKey: true, shiftKey: true});
const pressEscape = () => fireEvent.keyDown(window, {key: 'Escape'});

beforeEach(() => {
    vi.clearAllMocks();
    setDesktop();
});

describe('ListDetailSplitShell panel toggle', () => {
    it('fills the panel-toggle slot and leaves the header actions empty', () => {
        render(<Harness/>);

        expect(screen.getByRole('button', {name: 'Toggle panel'})).toBeInTheDocument();
        expect(screen.getByTestId('actions-slot')).toBeEmptyDOMElement();
    });
});

describe('ListDetailSplitShell maximize', () => {
    it('maximizes on ⇧⌘\\ and restores on the second press', () => {
        render(<Harness maximizable/>);
        const body = screen.getByTestId('panel-body');

        pressMaximize();
        expect(list()).not.toBeNull();
        expect(list()).not.toBeVisible();
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(screen.getByTestId('panel-body')).toBe(body);

        pressMaximize();
        expect(list()).toBeVisible();
        expect(panelEl()).not.toHaveAttribute('data-maximized');
        expect(screen.getByTestId('panel-body')).toBe(body);
    });

    it('keeps list state across maximize and restore', () => {
        render(<Harness maximizable list={<Counter/>}/>);
        fireEvent.click(screen.getByRole('button', {name: 'count 0'}));
        fireEvent.click(screen.getByRole('button', {name: 'count 1'}));

        pressMaximize();
        pressMaximize();
        expect(screen.getByRole('button', {name: 'count 2'})).toBeVisible();
    });

    it('matches the chord by code, as real keyboards send it', () => {
        render(<Harness maximizable/>);
        fireEvent.keyDown(window, {key: '|', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
    });

    it('opens and maximizes a closed panel on ⇧⌘\\', () => {
        render(<Harness maximizable initialOpen={false}/>);
        expect(panelEl()).toBeNull();

        pressMaximize();
        expect(spy).toHaveBeenCalledWith(true);
        expect(list()).not.toBeVisible();
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
    });

    it('ignores ⇧⌘\\ when not maximizable', () => {
        render(<Harness/>);
        pressMaximize();
        expect(list()).toBeVisible();
        expect(panelEl()).not.toHaveAttribute('data-maximized');
    });

    it('reopens docked after a close while maximized', () => {
        render(<Harness maximizable/>);
        pressMaximize();
        expect(list()).not.toBeVisible();

        pressToggle();
        expect(spy).toHaveBeenLastCalledWith(false);
        expect(panelEl()).toBeNull();
        pressToggle();
        expect(spy).toHaveBeenLastCalledWith(true);
        expect(list()).toBeVisible();
        expect(panelEl()).not.toHaveAttribute('data-maximized');
    });

    it('maximizes below lg too, hiding the stacked list', () => {
        setNarrow();
        render(<Harness maximizable/>);
        pressMaximize();
        expect(list()).not.toBeVisible();
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
    });
});

describe('ListDetailSplitShell Escape chain', () => {
    const chainProps = {maximizable: true, escapeCloses: true} as const;
    let bubble: ReturnType<typeof vi.fn<(e: KeyboardEvent) => void>>;

    beforeEach(() => {
        bubble = vi.fn<(e: KeyboardEvent) => void>();
    });
    afterEach(() => {
        window.removeEventListener('keydown', bubble);
    });

    it('undoes one step per press: maximize, panel, selection, checked rows', () => {
        render(<Harness {...chainProps} initialSelection initialChecked={2}/>);
        pressMaximize();
        expect(list()).not.toBeVisible();

        pressEscape();
        expect(list()).toBeVisible();
        expect(spy).not.toHaveBeenCalledWith(false);
        expect(onClearSelection).not.toHaveBeenCalled();
        expect(onClearChecked).not.toHaveBeenCalled();

        pressEscape();
        expect(spy).toHaveBeenCalledWith(false);
        expect(panelEl()).toBeNull();
        expect(onClearSelection).not.toHaveBeenCalled();
        expect(onClearChecked).not.toHaveBeenCalled();

        pressEscape();
        expect(onClearSelection).toHaveBeenCalledTimes(1);
        expect(onClearChecked).not.toHaveBeenCalled();

        pressEscape();
        expect(onClearChecked).toHaveBeenCalledTimes(1);
    });

    it('handles Escape in the capture phase, ahead of bubble-phase handlers', () => {
        // Stands in for useListKeyboardShortcuts' bubble-phase Escape.
        window.addEventListener('keydown', bubble);
        render(<Harness {...chainProps}/>);

        pressEscape();
        expect(spy).toHaveBeenCalledWith(false);
        expect(bubble).not.toHaveBeenCalled();

        pressEscape();
        expect(bubble).toHaveBeenCalledTimes(1);
    });

    it('leaves an idle Escape untouched', () => {
        render(<Harness {...chainProps} initialOpen={false}/>);
        const ev = createEvent.keyDown(window, {key: 'Escape'});
        fireEvent(window, ev);
        expect(ev.defaultPrevented).toBe(false);
        expect(spy).not.toHaveBeenCalled();
    });

    it('honours an Escape something else already handled', () => {
        render(<Harness {...chainProps}/>);
        const ev = createEvent.keyDown(window, {key: 'Escape'});
        ev.preventDefault();
        fireEvent(window, ev);
        expect(spy).not.toHaveBeenCalled();
        expect(panelEl()).not.toBeNull();
    });

    it('ignores Escape in a text field', () => {
        render(<Harness {...chainProps}/>);
        fireEvent.keyDown(screen.getByLabelText('field'), {key: 'Escape'});
        expect(spy).not.toHaveBeenCalled();
        expect(panelEl()).not.toBeNull();
    });

    it('yields Escape to an open overlay', () => {
        for (const role of ['menu', 'dialog']) {
            const {unmount} = render(<Harness {...chainProps} sibling={<div role={role}/>}/>);
            const ev = createEvent.keyDown(window, {key: 'Escape'});
            fireEvent(window, ev);
            expect(spy).not.toHaveBeenCalled();
            expect(panelEl()).not.toBeNull();
            expect(ev.defaultPrevented).toBe(false);
            unmount();
        }
    });

    it('does nothing on Escape when escapeCloses is off', () => {
        render(<Harness maximizable/>);
        pressMaximize();
        pressEscape();
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(spy).not.toHaveBeenCalled();
    });
});

const onMaximizedChange = vi.fn();

/** Controlled maximize: the caller owns both flags and clears `maximized` when it closes the panel. */
function ControlledHarness({initialOpen = false, sibling}: {initialOpen?: boolean; sibling?: ReactNode}) {
    const [open, setOpen] = useState(initialOpen);
    const [maximized, setMaximized] = useState(false);
    return (
        <HeaderActionsProvider>
            <ListDetailSplitShell
                list={<input aria-label="search"/>}
                panel={<div data-testid="panel-body"><input aria-label="field"/></div>}
                panelOpen={open}
                onPanelOpenChange={(o) => {
                    spy(o);
                    setOpen(o);
                    if (!o) setMaximized(false);
                }}
                maximized={maximized}
                onMaximizedChange={(m) => {
                    onMaximizedChange(m);
                    setMaximized(m);
                }}
                idPrefix="t-shell"
                toggleLabel="Toggle panel"
                maximizable
                escapeCloses
            />
            <button
                type="button"
                onClick={() => {
                    setMaximized(true);
                    setOpen(true);
                }}
            >
                start
            </button>
            {sibling}
        </HeaderActionsProvider>
    );
}

const handle = () => document.querySelector('[role="separator"]');

describe('ListDetailSplitShell controlled maximize', () => {
    it('opens maximized when the caller sets both in one update', () => {
        render(<ControlledHarness/>);
        fireEvent.click(screen.getByRole('button', {name: 'start'}));
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(list()).not.toBeVisible();
    });

    it('opens maximized from ⇧⌘\\ on a closed panel in controlled mode', () => {
        render(<ControlledHarness/>);
        pressMaximize();
        expect(onMaximizedChange).toHaveBeenCalledWith(true);
        expect(spy).toHaveBeenCalledWith(true);
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(list()).not.toBeVisible();
    });

    it('toggles through onMaximizedChange on an open panel', () => {
        render(<ControlledHarness initialOpen/>);
        pressMaximize();
        expect(onMaximizedChange).toHaveBeenLastCalledWith(true);
        pressMaximize();
        expect(onMaximizedChange).toHaveBeenLastCalledWith(false);
        expect(list()).toBeVisible();
    });

    it('restores on Escape through onMaximizedChange(false)', () => {
        render(<ControlledHarness initialOpen/>);
        pressMaximize();
        pressEscape();
        expect(onMaximizedChange).toHaveBeenLastCalledWith(false);
        expect(spy).not.toHaveBeenCalledWith(false);
        expect(list()).toBeVisible();
        expect(panelEl()).not.toHaveAttribute('data-maximized');
    });

    it('hides the resize handle while maximized', () => {
        render(<ControlledHarness initialOpen/>);
        expect(handle()).toBeVisible();
        pressMaximize();
        expect(handle()).not.toBeVisible();
        pressMaximize();
        expect(handle()).toBeVisible();
    });
});

describe('ListDetailSplitShell Escape and focus', () => {
    it('yields Escape to an open tooltip', () => {
        const {rerender} = render(<ControlledHarness initialOpen sibling={<div role="tooltip"/>}/>);
        const ev = createEvent.keyDown(window, {key: 'Escape'});
        fireEvent(window, ev);
        expect(spy).not.toHaveBeenCalled();
        expect(ev.defaultPrevented).toBe(false);

        rerender(<ControlledHarness initialOpen/>);
        pressEscape();
        expect(spy).toHaveBeenCalledWith(false);
    });

    it('moves focus into the panel when maximizing from the list', () => {
        render(<ControlledHarness initialOpen/>);
        const search = screen.getByLabelText('search');
        search.focus();
        fireEvent.keyDown(search, {key: '\\', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(document.activeElement).not.toBe(document.body);
        expect(panelEl()?.contains(document.activeElement)).toBe(true);
    });

    it('moves focus into the panel when maximizing from the list, uncontrolled', () => {
        render(<Harness maximizable/>);
        const search = screen.getByLabelText('search');
        search.focus();
        fireEvent.keyDown(search, {key: '\\', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
        expect(panelEl()?.contains(document.activeElement)).toBe(true);
    });

    it('leaves focus alone when maximizing from the panel', () => {
        render(<ControlledHarness initialOpen/>);
        const field = screen.getByLabelText('field');
        field.focus();
        fireEvent.keyDown(field, {key: '\\', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
        expect(panelEl()).toHaveAttribute('data-maximized', 'true');
        expect(document.activeElement).toBe(field);
    });
});

describe('ListDetailSplitShell one pane on a phone', () => {
    it('shows the record alone under a Back bar: list hidden and inert, no resize handle', () => {
        setPhone();
        render(<Harness initialOpen/>);
        expect(panelEl()).not.toBeNull();
        expect(screen.getByRole('button', {name: 'Back to list'})).toBeInTheDocument();
        expect(document.querySelector('[role="separator"]')).toBeNull();
        expect(list()).toHaveAttribute('inert');
        expect(list()).toHaveClass('invisible');
    });

    it('turning the phone on its side keeps the same pane mounted, so an unsaved edit survives', () => {
        let landscape = false;
        const listeners = new Set<() => void>();
        // Evaluates the real query: 390x844 upright, 844x390 on its side, coarse pointer.
        const evaluate = (query: string) => {
            const [w, h] = landscape ? [844, 390] : [390, 844];
            return query.split(',').some((part) => part.split(' and ').every((term) => {
                const m = /\((max|min)-(width|height): (\d+)px\)/.exec(term);
                if (!m) return term.includes('pointer: coarse');
                const value = m[2] === 'width' ? w : h;
                return m[1] === 'max' ? value <= Number(m[3]) : value >= Number(m[3]);
            }));
        };
        Object.defineProperty(window, 'matchMedia', {
            writable: true,
            value: (query: string) => ({
                get matches() { return evaluate(query); },
                media: query,
                addEventListener: (_: string, cb: () => void) => listeners.add(cb),
                removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
            }),
        });
        render(<Harness initialOpen/>);
        const before = panelEl();
        expect(before).not.toBeNull();

        act(() => { landscape = true; listeners.forEach((cb) => cb()); });

        expect(panelEl()).toBe(before);
        expect(screen.getByRole('button', {name: 'Back to list'})).toBeInTheDocument();
    });

    it('shows only the list while no record is open', () => {
        setPhone();
        render(<Harness initialOpen={false}/>);
        expect(panelEl()).toBeNull();
        expect(screen.queryByRole('button', {name: 'Back to list'})).toBeNull();
        expect(list()).not.toHaveAttribute('inert');
    });

    it('Back closes the record, restores the list and keeps what was typed in it', () => {
        setPhone();
        render(<Harness initialOpen={false} sibling={<OpenButton/>}/>);
        fireEvent.change(screen.getByLabelText('search'), {target: {value: 'sepsis'}});
        fireEvent.click(screen.getByRole('button', {name: 'open record'}));
        expect(panelEl()).not.toBeNull();
        fireEvent.click(screen.getByRole('button', {name: 'Back to list'}));
        expect(spy).toHaveBeenLastCalledWith(false);
        expect(panelEl()).toBeNull();
        expect(list()).not.toHaveAttribute('inert');
        expect(screen.getByLabelText('search')).toHaveValue('sepsis');
    });

    it('Escape goes back when the shell owns Escape', () => {
        setPhone();
        render(<Harness escapeCloses/>);
        pressEscape();
        expect(spy).toHaveBeenLastCalledWith(false);
        expect(panelEl()).toBeNull();
    });

    it('Back returns focus to the cursor row', () => {
        setPhone();
        render(
            <Harness
                initialOpen={false}
                list={
                    <div data-record-row="a" data-cursor="true">
                        <button type="button">row a</button>
                    </div>
                }
                sibling={<OpenButton/>}
            />,
        );
        fireEvent.click(screen.getByRole('button', {name: 'open record'}));
        fireEvent.click(screen.getByRole('button', {name: 'Back to list'}));
        expect(screen.getByRole('button', {name: 'row a'})).toHaveFocus();
    });

    it('a tablet keeps the stacked, resizable split', () => {
        setNarrow();
        render(<Harness initialOpen/>);
        expect(screen.queryByRole('button', {name: 'Back to list'})).toBeNull();
        expect(document.querySelector('[role="separator"]')).not.toBeNull();
    });

    it('desktop keeps the docked split with no Back bar', () => {
        setDesktop();
        render(<Harness initialOpen/>);
        expect(screen.queryByRole('button', {name: 'Back to list'})).toBeNull();
        expect(document.querySelector('[role="separator"]')).not.toBeNull();
    });
});

/** Opens the record through the shell's own toggle, as a row click would via the caller. */
function OpenButton() {
    return <button type="button" onClick={pressToggle}>open record</button>;
}
