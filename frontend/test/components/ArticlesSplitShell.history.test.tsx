/**
 * The article form and the history: Back out of unsaved edits asks through the one guard, so the entry of
 * the list is still the list once the person keeps editing.
 */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useImperativeHandle} from 'react';
import {BrowserRouter, useSearchParams} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));
vi.mock('@/components/articles/ArticleSidePanel', () => ({
    ArticleSidePanel: function Panel({articleId, onDirtyChange, onDismiss, onComplete, formRef}: ArticleSidePanelProps) {
        const save = async () => {
            onDirtyChange(false);
            onComplete();
            return 'saved' as const;
        };
        useImperativeHandle(formRef, () => ({save}));
        return (
            <>
                <button onClick={() => onDirtyChange(true)}>{`type in ${articleId ?? 'a new article'}`}</button>
                <button onClick={onDismiss}>Cancel</button>
                <button onClick={() => void save()}>Save</button>
            </>
        );
    },
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
    useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));

import {ArticlesSplitShell} from '@/components/articles/ArticlesSplitShell';
import type {ArticleSidePanelProps} from '@/components/articles/ArticleSidePanel';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {ViewActive} from '@/contexts/ViewActiveContext';
import type {ArticleSelection} from '@/lib/articleSelection';
import {layout} from '@/lib/copy/layout';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

const LIST = '?tab=articles';
const A1 = '?tab=articles&articleEditor=edit&articleId=a1';
const SOURCES = '?tab=articles&articlesTab=sources';

/** The address as ProjectView writes it. */
function Page() {
    const [params, setParams] = useSearchParams();
    const open = (id: string | null, replace: boolean) =>
        setParams(id ? {tab: 'articles', articleEditor: 'edit', articleId: id} : {tab: 'articles'}, {replace});
    const id = params.get('articleId');
    if (params.get('tab') !== 'articles') return <p>Overview</p>;
    return (
        <ViewActive value={params.get('articlesTab') !== 'sources'}>
            <button onClick={() => setParams({tab: 'articles', articlesTab: 'sources'})}>to Sources</button>
            <button onClick={() => open(null, false)}>Articles</button>
            <ArticlesSplitShell
                projectId="p1"
                mode={id ? 'edit' : null}
                articleId={id}
                view="details"
                onViewChange={vi.fn()}
                onSelectArticle={(next) => open(next, false)}
                onDismiss={() => open(null, true)}
                onRestore={({articleId}: ArticleSelection) => open(articleId, true)}
                list={({onArticleClick}) => (
                    <>
                        <button onClick={() => onArticleClick('a1')}>row a1</button>
                        <button onClick={() => onArticleClick('a2')}>row a2</button>
                    </>
                )}
            />
        </ViewActive>
    );
}

const address = () => window.location.search;
const click = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const back = () => act(async () => window.history.back());
const answer = async (name: string) =>
    userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name}));

/** Overview, the list, and a1 with something typed in it. */
async function typeInA1() {
    window.history.pushState(null, '', '/projects/p1?tab=overview');
    window.history.pushState(null, '', `/projects/p1${LIST}`);
    render(
        <BrowserRouter>
            <HeaderActionsProvider>
                <LeaveGuardDialog />
                <Page />
            </HeaderActionsProvider>
        </BrowserRouter>,
    );
    await click('row a1');
    await click('type in a1');
}

beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (media: string) => ({
            matches: media.includes('min-width'),
            media,
            addEventListener: () => {},
            removeEventListener: () => {},
        }),
    });
    useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
});

describe('the article form and the history', () => {
    it('Back, then Keep editing, then Back again and leaving: the list is there', async () => {
        await typeInA1();
        for (const choice of [layout.leaveStay, layout.leaveConfirm]) {
            await back();
            await answer(choice);
            await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
            if (choice === layout.leaveStay) {
                await waitFor(() => expect(address()).toBe(A1));
                expect(screen.getByRole('button', {name: 'type in a1'})).toBeInTheDocument();
            }
        }
        await waitFor(() => expect(address()).toBe(LIST));
        await waitFor(() => expect(screen.queryByRole('button', {name: /^type in/})).toBeNull());
        expect(useLeaveGuardStore.getState().pages).toEqual([]);
        await act(async () => window.history.forward());
        await waitFor(() => expect(address()).toBe(A1));
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('Sources and back keep the form and ask nothing, by Back and by an address without an article', async () => {
        await typeInA1();
        await click('to Sources');
        expect(address()).toBe(SOURCES);
        await back();
        await waitFor(() => expect(address()).toBe(A1));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(useLeaveGuardStore.getState().pages).toHaveLength(1);
        expect(screen.getByRole('button', {name: 'type in a1'})).toBeInTheDocument();
    });

    it('Back with Save and leave keeps the entry of the article: Forward opens it again', async () => {
        await typeInA1();
        await back();
        await answer(layout.leaveSave);
        await waitFor(() => expect(address()).toBe(LIST));
        await act(async () => window.history.forward());
        await waitFor(() => expect(address()).toBe(A1));
        expect(screen.getByRole('button', {name: 'type in a1'})).toBeInTheDocument();
    });

    it('Cancel asks when there is something to lose, and closes at once when there is not', async () => {
        await typeInA1();
        await click('Cancel');
        await answer(layout.leaveStay);
        expect(address()).toBe(A1);
        await click('Cancel');
        await answer(layout.leaveConfirm);
        await waitFor(() => expect(address()).toBe(LIST));
        await click('row a2');
        await click('Cancel');
        await waitFor(() => expect(address()).toBe(LIST));
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('a save closes the form', async () => {
        await typeInA1();
        await click('Save');
        await waitFor(() => expect(address()).toBe(LIST));
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('under Sources the form stays at any address without an article, and is written back there', async () => {
        await typeInA1();
        await click('to Sources');
        await click('Articles');
        await waitFor(() => expect(address()).toBe(A1));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(useLeaveGuardStore.getState().pages).toHaveLength(1);
    });

    it('Back to another article asks, and leaving opens that one without the edits', async () => {
        await typeInA1();
        await click('row a2');
        await answer(layout.leaveConfirm);
        await click('type in a2');
        await back();
        await answer(layout.leaveConfirm);
        expect(await screen.findByRole('button', {name: 'type in a1'})).toBeInTheDocument();
        expect(address()).toBe(A1);
        await waitFor(() => expect(useLeaveGuardStore.getState().pages).toEqual([]));
    });
});
