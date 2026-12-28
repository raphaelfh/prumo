/**
 * ListDetailSplitShell: the panel-toggle slot and the one pane of a phone.
 * Layout (dock/stack, pinned panel toggle, ⌘⇧B) stays asserted in
 * ArticlesSplitShell.test.tsx, which runs through this shell.
 *
 * matchMedia: frontend/test/setup.ts stubs `matches: false` for every query,
 * so each test picks desktop or narrow explicitly.
 */
import {act, fireEvent, render, screen} from '@testing-library/react';
import {type ReactNode, useState} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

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

type HarnessProps = Partial<Omit<ListDetailSplitShellProps, 'panelOpen' | 'onPanelOpenChange'>> & {
    initialOpen?: boolean;
    sibling?: ReactNode;
};

/** Owns open state, as a caller would. */
function Harness({initialOpen = true, sibling, ...rest}: HarnessProps) {
    const [open, setOpen] = useState(initialOpen);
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
                {...rest}
            />
            <PanelToggleOutlet/>
            <ActionsSlot/>
            {sibling}
        </HeaderActionsProvider>
    );
}

const list = () => document.querySelector('[data-testid="t-shell-list"]');
const panelEl = () => document.querySelector('[data-testid="t-shell-panel"]');

const pressToggle = () => fireEvent.keyDown(window, {key: 'B', ctrlKey: true, metaKey: true, shiftKey: true});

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
