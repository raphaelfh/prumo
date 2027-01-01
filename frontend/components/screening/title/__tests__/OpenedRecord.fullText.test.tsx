/**
 * One full-text record opened by its address: Look again with the reason of an Exclude, a record that
 * takes nothing, and settling. The addresses are read by the real `screeningPlace`; real copy, queues,
 * panel and lists; the API and the PDF viewer are mocked.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'reviewer'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('@/services/articlesService', async (original) => ({
  ...(await original<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(async () => ({ok: true, data: {doi: null}})),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
  uploadArticleFile: vi.fn(),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <p>The PDF</p>}));

const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

import {config, fail, MANAGER, ok, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {uploadArticleFile} from '@/services/articlesService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {
  address,
  answers,
  backend,
  button,
  client,
  key,
  live,
  mine,
  mount,
  navigate,
  noAnswers,
  notSaved,
  noteField,
  offline,
  outcome,
  pause,
  peer,
  reading,
} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

const CRITERIA = {exclusion_reasons: ['Animal study', 'Wrong dose']};
const ONE = config({
  ...CRITERIA,
  title_abstract_decides: 'one_person',
  full_text_decides: 'one_person',
  reviewer_count: 1,
  full_text_reviewer_count: 1,
});
const TWO = config({
  ...CRITERIA,
  title_abstract_decides: 'two_people',
  full_text_decides: 'two_people',
  reviewer_count: 2,
  full_text_reviewer_count: 2,
});

/** My own Exclude, or another answer, that I may change. */
const changeable = (decision: 'exclude' | 'include' | 'not_retrieved', reason: string | null = null, note: string | null = null) =>
  ({
    status: 'decided',
    my_decision: mine('d1', decision, note, reason),
    can_change: true,
    outcome: outcome('solo', decision, false, reason),
  }) satisfies Partial<ScreeningAssignmentRead>;
/** Two people who both excluded, each for another reason. */
const REASONS_DIFFER = {
  status: 'conflict',
  my_decision: mine('d1', 'exclude', null, 'Animal study'),
  peer_decisions: [peer('d2', 'exclude', 'Ana', 'Rats only', 'Wrong dose')],
  can_resolve: true,
} satisfies Partial<ScreeningAssignmentRead>;
const FILE_DIFFERS = {
  status: 'conflict',
  my_decision: mine('d1', 'not_retrieved'),
  peer_decisions: [peer('d2', 'exclude', 'Ana', null, 'Wrong dose')],
  can_resolve: true,
} satisfies Partial<ScreeningAssignmentRead>;
const SETTLED = {
  ...REASONS_DIFFER,
  status: 'decided',
  ruling_id: 'r1',
  outcome: outcome('arbitrated', 'exclude', false, 'Animal study'),
} satisfies Partial<ScreeningAssignmentRead>;

const QUESTION = {name: 'Which criterion rules it out?'};
const question = () => screen.getByRole('group', QUESTION);
const noQuestion = () => expect(screen.queryByRole('group', QUESTION)).toBeNull();
const listed = () => within(question()).getAllByRole('button').map((one) => one.textContent!.replace(/\s+/g, ' ').trim());
const bar = () => screen.getByRole('group', {name: 'Your answer'}).closest<HTMLElement>('div.border-t')!;
const openDetails = () => userEvent.click(button('Abstract and details'));
/** The question is open and its own quiet has passed. */
const asked = async () => {
  await screen.findByRole('group', QUESTION);
  quiet();
};

beforeEach(() => {
  cover.value = false;
  localStorage.clear();
  vi.mocked(uploadArticleFile).mockReset();
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('Full text, look again: the reason of an Exclude', () => {
  it.each(['E', 'a click', 'a tap'])('Change reason by %s stores one new answer with the new reason', async (by) => {
    cover.value = by === 'a tap';
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    mount(ONE, 'full_text&article=art1&show=all&pdf=attached');
    expect(await reading('Barros')).toHaveFocus();
    expect(answers()).toEqual(['Keep Exclude', 'Include']);
    expect(bar()).toHaveTextContent('Your answer: Exclude, Wrong dose');

    if (by === 'E') key('e');
    else if (by === 'a click') await userEvent.click(button('Change reason'));
    else await userEvent.pointer({keys: '[TouchA]', target: button('Change reason')});
    await asked();
    expect(screen.getByRole('heading', QUESTION)).toHaveFocus();
    expect(listed()).toEqual(['1 Not met: Adults', '2 Animal study', '3 Wrong dose Current reason', '4 Other']);
    expect(state.decisions).toEqual([]);
    if (by === 'E') key('2');
    else await userEvent.click(within(question()).getByRole('button', {name: /Animal study/}));
    await waitFor(() => expect(address()).toBe('full_text&show=all&pdf=attached'));
    expect(state.decisions).toMatchObject([{id: 'f1', decision: 'exclude', exclusion_reason: 'Animal study'}]);
    expect(state.rulings).toEqual([]);
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Exclude, Animal study saved'));
  });

  it.each(['Enter', 'the same reason again'])('%s writes nothing and goes back', async (how) => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    if (how === 'Enter') key('Enter');
    else {
      key('e');
      await asked();
      key('3');
    }
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.decisions).toEqual([]);
  });

  it.each(['Esc', 'Cancel'])('%s closes the question, and Change reason has the focus', async (how) => {
    backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    key('e');
    await asked();
    for (const pressed of ['i', 'n', 'u', 'b', 'Enter']) key(pressed);
    expect(question()).toBeInTheDocument();
    if (how === 'Esc') key('Escape');
    else await userEvent.click(button('Cancel'));
    noQuestion();
    expect(button('Change reason')).toHaveFocus();
    expect(address()).toBe('full_text&article=art1');
  });

  it('a settled record: a new ruling with the reason', async () => {
    const {state} = backend({}, {texts: {1: SETTLED}});
    mount(TWO, 'full_text&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Keep Exclude', 'Change to Not retrieved', 'Change to Include']);
    expect(bar()).toHaveTextContent('Settled as Exclude Reason: Animal study');
    expect(bar()).toHaveTextContent('You: Exclude, Animal studyAna: Exclude, Wrong dose');
    await userEvent.click(button('Change reason'));
    await asked();
    expect(listed()).toEqual(['1 Not met: Adults', '2 Animal study You, Current reason', '3 Wrong dose Ana', '4 Other']);
    key('3');
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.rulings).toMatchObject([
      {id: 'f1', decision: 'exclude', exclusion_reason: 'Wrong dose', ruled_on_decision_ids: ['d1', 'd2'], seen_ruling_id: 'r1'},
    ]);
    expect(state.decisions).toEqual([]);
  });

  it.each(['alone', 'with a new note'])('a stored reason that left the list shows, and Keep works %s', async (how) => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Not in English')}});
    mount(ONE, 'full_text&article=art1');
    const heading = await reading('Barros');
    expect(bar()).toHaveTextContent('Exclude, Not in English');
    key('e');
    await asked();
    expect(within(question()).getByRole('heading', {name: 'No longer in the protocol'})).toBeInTheDocument();
    expect(listed().at(-1)).toBe('5 Not in English Current reason');
    key('Escape');
    quiet();
    if (how === 'with a new note') {
      await userEvent.click(button('Note'));
      await userEvent.type(noteField(), 'Read twice');
      act(() => heading.focus());
    }
    await userEvent.click(button('Keep Exclude'));
    await waitFor(() => expect(address()).toBe('full_text'));
    if (how === 'alone') expect(state.decisions).toEqual([]);
    else {
      expect(state.decisions).toMatchObject([
        {decision: 'exclude', exclusion_reason: 'Not in English', rationale: 'Read twice'},
      ]);
    }
  });

  it('a new reason that did not arrive: Retry sends it, and Keep takes it back', async () => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    state.refusals = [offline, offline];
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    key('e');
    await asked();
    key('2');
    await notSaved();
    noQuestion();
    expect(screen.getByRole('main')).toHaveTextContent('Your answer: Exclude, Animal study');
    // The button keeps the reason that stands, which is not the one that was lost.
    expect(button('Keep Exclude')).not.toHaveAttribute('aria-describedby');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.refusals).toEqual([]));
    await notSaved();
    await userEvent.click(button('Keep Exclude'));
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.decisions).toEqual([]);
  });

  it('…and Retry stores the reason that was given', async () => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    state.refusals = [offline];
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    key('e');
    await asked();
    key('2');
    await notSaved();
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.decisions).toMatchObject([{decision: 'exclude', exclusion_reason: 'Animal study'}]);
  });

  it('a reason that left the protocol meanwhile: said, the list is read again, and another is picked', async () => {
    const {state, patch} = backend({}, {texts: {1: changeable('include')}});
    state.refusals = [
      () => {
        patch('f1', {exclusion_reasons: ['Animal study', 'Other']});
        return fail(409, 'SCREENING_UNKNOWN_EXCLUSION_REASON');
      },
    ];
    mount(ONE, 'full_text&article=art1');
    const heading = await reading('Barros');
    expect(screen.queryByRole('button', {name: 'Change reason'})).toBeNull();
    key('e');
    await asked();
    key('3');
    expect(await screen.findByText("The protocol's exclusion reasons changed. Pick again.")).toBeInTheDocument();
    await notSaved(() => heading);
    key('e');
    await asked();
    expect(listed()).toEqual(['1 Animal study', '2 Other']);
    key('1');
    await waitFor(() => expect(state.decisions).toMatchObject([{exclusion_reason: 'Animal study'}]));
  });

  it('the whole reason is in Abstract and details', async () => {
    const long = `Not met: ${'Adults with heart failure '.repeat(15).trim()}`;
    backend({}, {texts: {1: changeable('exclude', long)}});
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    await openDetails();
    expect(screen.getByRole('region', {name: 'Reasons'})).toHaveTextContent(`You${long}`);
  });
});

describe('Full text: the change of another record that was not saved', () => {
  it('it stays in sight in the queue, and E asks for no reason that would not be taken', async () => {
    const {state} = backend({}, {texts: {1: changeable('include'), 2: {}}});
    state.refusals = [offline];
    mount(ONE, 'full_text&article=art1&read=1');
    await reading('Barros');
    key('e');
    await asked();
    key('2');
    await notSaved();
    await userEvent.click(button('Back to reading'));
    await reading('Costa');
    key('e');
    await userEvent.click(button('Exclude'));
    noQuestion();
    expect(screen.getByText('Not saved:').parentElement).toHaveTextContent('Barros 2020');
    expect(button('Retry')).toBeInTheDocument();
  });

  it('an Exclude that had to wait for it is sent with its reason', async () => {
    const {state} = backend({}, {texts: {1: {}, 2: changeable('exclude', 'Wrong dose'), 3: {}}});
    state.refusals = [offline];
    mount(ONE, 'full_text&read=1');
    await reading('Barros');
    key('e');
    await asked();
    key('4');
    await screen.findByRole('button', {name: 'Retry'});
    cleanup();
    mount(ONE, 'full_text&show=all&article=art2');
    await reading('Costa');
    key('e');
    await asked();
    key('2');
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    await userEvent.click(button('Retry'));
    expect(await screen.findByText('Another answer had to be saved first. Send this one again.')).toBeInTheDocument();
    expect(state.decisions).toMatchObject([{id: 'f1', exclusion_reason: 'Other'}]);
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.decisions).toHaveLength(2));
    expect(state.decisions[1]).toMatchObject({id: 'f2', decision: 'exclude', exclusion_reason: 'Animal study'});
  });

  it('a question that is open when it fails closes, and Retry has the focus', async () => {
    let release = () => {};
    const {state} = backend({}, {texts: {1: changeable('include'), 2: {}}});
    state.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.refusals = [offline];
    mount(ONE, 'full_text&article=art1&read=1');
    await reading('Barros');
    key('e');
    await asked();
    key('2');
    await userEvent.click(button('Back to reading'));
    await reading('Costa');
    key('e');
    await asked();
    release();
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    noQuestion();
    expect(screen.getByText('Not saved:').parentElement).toHaveTextContent('Barros 2020');
  });
});

describe('Full text, look again: Back, Undo and the PDF', () => {
  it.each([
    ['full_text&article=art1&read=1', 'Back to reading', 'full_text&read=1'],
    ['full_text&article=art1&show=all&pdf=missing', 'Full text', 'full_text&show=all&pdf=missing'],
    ['full_text&article=art1', 'Full text', 'full_text'],
    ['second_look&article=art1&phase=full_text', 'To resolve', 'second_look'],
  ])('%s: Back reads "%s"', async (path, label, back) => {
    backend({}, {texts: {1: changeable('include'), 2: {}}});
    mount(ONE, path);
    await reading('Barros');
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: label}));
    expect(address()).toBe(back);
  });

  it('my last answer can be taken back, and opens in the full-text queue', async () => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    state.undoable = {assignment_id: 'f1', decision_id: 'd1'};
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(address()).toBe('full_text&read=1'));
    expect(state.undone).toMatchObject([{decision_id: 'd1'}]);
    expect(await reading('Barros')).toBeInTheDocument();
    noQuestion();
  });

  it('U takes nothing back where another record holds my last answer: the line does not name it', async () => {
    const {state} = backend({}, {
      texts: {
        1: changeable('exclude', 'Wrong dose'),
        2: {...changeable('include'), my_decision: {...mine('d2', 'include'), created_at: '2026-01-02T00:00:00Z'}},
      },
    });
    state.undoable = {assignment_id: 'f2', decision_id: 'd2'};
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
    key('u');
    await pause(100);
    expect(state.undone).toEqual([]);
  });

  it('my Exclude without a PDF: Keep and Change reason work, Include waits for a PDF', async () => {
    const {state} = backend({}, {texts: {1: changeable('exclude', 'Wrong dose')}});
    state.withoutPdf.add('art1');
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Keep Exclude', 'Not retrieved']);
    // Add PDF stands under the sentence, not in the bar.
    const sentence = screen.getByText('There is no PDF for this article yet.');
    expect(sentence.parentElement).toContainElement(button('Add PDF'));
    key('i');
    key('e');
    await asked();
    key('2');
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.decisions).toMatchObject([{decision: 'exclude', exclusion_reason: 'Animal study'}]);
  });

  it('Not retrieved whose PDF arrives: it says so and offers Exclude and Include', async () => {
    const {state} = backend({}, {texts: {1: changeable('not_retrieved')}});
    state.withoutPdf.add('art1');
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      state.withoutPdf.clear();
      return {ok: true, data: {parseQueued: true}} as never;
    });
    mount(ONE, 'full_text&article=art1');
    const heading = await reading('Barros');
    expect(answers()).toEqual(['Keep Not retrieved']);

    await userEvent.click(button('Add PDF'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button('Add PDF')).toHaveFocus());

    await userEvent.click(button('Add PDF'));
    await userEvent.upload(await screen.findByLabelText(/Select Files/), new File(['%PDF'], 'late.pdf', {type: 'application/pdf'}));
    await userEvent.click(screen.getByRole('button', {name: /^Upload 1 file/}));
    expect(await screen.findByText('The PDF')).toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
    expect(answers()).toEqual(['Exclude', 'Keep Not retrieved', 'Include']);
    expect(screen.getByText('This article has a PDF. The outcome stays Not retrieved until a reviewer changes it.')).toBeInTheDocument();
    expect(state.decisions).toEqual([]);
  });

  it('a record that waits for me takes a first answer, with its reason, and the list shows again', async () => {
    const {state} = backend({}, {texts: {1: {}, 2: {}}});
    mount(ONE, 'full_text&article=art2');
    await reading('Costa');
    expect(answers()).toEqual(['Exclude', 'Include']);
    key('e');
    await asked();
    key('1');
    await waitFor(() => expect(address()).toBe('full_text'));
    expect(state.decisions).toMatchObject([{id: 'f2', decision: 'exclude', exclusion_reason: 'Not met: Adults'}]);
  });
});

describe('Full text: a record that takes no answer', () => {
  const nothingIsSent = async (state: ReturnType<typeof backend>['state']) => {
    noAnswers();
    expect(screen.queryByRole('button', {name: 'Change reason'})).toBeNull();
    for (const pressed of ['e', 'i', 'n', '1', 'Enter']) key(pressed);
    noQuestion();
    await pause(50);
    expect([state.decisions, state.rulings]).toEqual([[], []]);
  };

  it('two people, waiting: no Change reason, and Undo of my last answer', async () => {
    const {state} = backend({}, {texts: {1: {status: 'awaiting_others', my_decision: mine('d1', 'exclude', null, 'Wrong dose')}}});
    state.undoable = {assignment_id: 'f1', decision_id: 'd1'};
    mount(TWO, 'full_text&article=art1');
    await reading('Barros');
    expect(screen.getByText('Two people decide, so only your last answer can be taken back.')).toBeInTheDocument();
    await nothingIsSent(state);
    key('u');
    await waitFor(() => expect(address()).toBe('full_text&read=1'));
    expect(state.undone).toMatchObject([{decision_id: 'd1'}]);
  });

  it('two people agreed: closed, with why', async () => {
    const {state} = backend({}, {
      texts: {
        1: {
          status: 'decided',
          my_decision: mine('d1', 'exclude', null, 'Wrong dose'),
          peer_decisions: [peer('d2', 'exclude', 'Ana', 'Hers alone', 'Wrong dose')],
          outcome: outcome('consensus', 'exclude', false, 'Wrong dose'),
        },
      },
    });
    mount(TWO, 'full_text&article=art1');
    await reading('Barros');
    expect(screen.getByText('Excluded')).toBeInTheDocument();
    expect(screen.getByText('Two people agreed, so this article is closed. Reason: Wrong dose')).toBeInTheDocument();
    await nothingIsSent(state);
    await openDetails();
    expect(screen.getByRole('region', {name: 'Reasons'})).toHaveTextContent('YouWrong doseAnaWrong dose');
    expect(screen.queryByText('Hers alone')).toBeNull();
  });

  it('two answers that differ, for who may not settle them', async () => {
    const {state} = backend({}, {texts: {1: {...REASONS_DIFFER, my_decision: null, can_resolve: false}}});
    mount(TWO, 'full_text&article=art1');
    await reading('Barros');
    await nothingIsSent(state);
  });

  it.each([true, false])('a viewer has no bar and no Add PDF, and reads the outcome (a PDF: %s)', async (hasPdf) => {
    const {state} = backend({}, {
      texts: {1: {status: 'decided', outcome: outcome('solo', 'exclude', false, 'Wrong dose')}},
    });
    if (!hasPdf) state.withoutPdf.add('art1');
    mount({...ONE, ...VIEWER}, 'full_text&article=art1');
    await reading('Barros');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText('Excluded')).toBeInTheDocument();
    expect(screen.getByText('Only reviewers can answer. Reason: Wrong dose')).toBeInTheDocument();
    if (hasPdf) await openDetails();
    expect(screen.getByRole('region', {name: 'Reasons'})).toHaveTextContent('OutcomeWrong dose');
    for (const name of ['Add PDF', 'Note', 'Undo']) expect(screen.queryByRole('button', {name})).toBeNull();
    await nothingIsSent(state);
  });
});

describe('Full text: a PDF whose text was not read', () => {
  const notRead = () =>
    server.use(
      http.get('*/api/v1/articles/:articleId/files', () =>
        ok([
          {
            id: 'f1',
            fileRole: 'MAIN',
            fileType: 'PDF',
            originalFilename: 'main.pdf',
            extractionStatus: 'parse_failed',
            extractionError: 'bad xref table',
            bytes: 1,
            storageKey: 'art1',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
      ),
    );
  const NOT_READ = /text of this PDF could not be read/;

  it('Not retrieved with such a PDF: both are said, with Try again', async () => {
    backend({}, {texts: {1: changeable('not_retrieved')}});
    notRead();
    mount(ONE, 'full_text&article=art1');
    await reading('Barros');
    expect(await screen.findByText(NOT_READ)).toBeInTheDocument();
    expect(screen.getByText(/The outcome stays Not retrieved/)).toBeInTheDocument();
    expect(button('Try again')).toBeInTheDocument();
  });

  it('a viewer reads it too, without Try again', async () => {
    backend({}, {texts: {1: {status: 'awaiting_others'}}});
    notRead();
    mount({...ONE, ...VIEWER}, 'full_text&article=art1');
    await reading('Barros');
    expect(await screen.findByText(NOT_READ)).toBeInTheDocument();
    expect(screen.queryByText(/bad xref table/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });
});

describe('Full text: settling', () => {
  it('different reasons: both named, both marked in the question, and sent on what was seen', async () => {
    const {state} = backend({}, {texts: {1: REASONS_DIFFER, 2: REASONS_DIFFER}});
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    expect(screen.getByText('You and Ana chose different reasons')).toBeInTheDocument();
    expect(bar()).toHaveTextContent('You: Exclude, Animal study');
    expect(bar()).toHaveTextContent('Ana: Exclude, Wrong dose');
    expect(answers()).toEqual(['Exclude', 'Not retrieved', 'Include']);
    expect(screen.queryByRole('button', {name: 'Skip'})).toBeNull();
    await openDetails();
    expect(screen.getByRole('region', {name: 'Reasons'})).toHaveTextContent('YouAnimal studyAnaWrong dose');
    expect(screen.getByRole('region', {name: 'Notes'})).toHaveTextContent('AnaRats only');

    (await reading('Barros')).focus();
    key('e');
    await asked();
    expect(listed()).toEqual(['1 Not met: Adults', '2 Animal study You', '3 Wrong dose Ana', '4 Other']);
    key('3');
    await waitFor(() => expect(address()).toBe('second_look&article=art2&phase=full_text'));
    expect(state.rulings).toMatchObject([
      {id: 'f1', decision: 'exclude', exclusion_reason: 'Wrong dose', ruled_on_decision_ids: ['d1', 'd2'], seen_ruling_id: null},
    ]);
    expect(state.decisions).toEqual([]);
    expect(await reading('Costa')).toHaveFocus();
    noQuestion();
  });

  it('…also when both left the protocol', async () => {
    const {state} = backend({}, {texts: {1: {...REASONS_DIFFER, exclusion_reasons: ['Not in English', 'Other']}}});
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    key('e');
    await asked();
    expect(listed()).toEqual(['1 Not in English', '2 Other', '3 Animal study You', '4 Wrong dose Ana']);
    key('4');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toMatchObject([{decision: 'exclude', exclusion_reason: 'Wrong dose'}]);
  });

  it.each([true, false])('Not retrieved against Exclude: three answers, Not retrieved in the middle (a PDF: %s)', async (hasPdf) => {
    const {state} = backend({}, {texts: {1: FILE_DIFFERS}});
    if (!hasPdf) state.withoutPdf.add('art1');
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(answers()).toEqual(['Exclude', 'Not retrieved', 'Include']);
    expect(screen.queryByText(/chose different reasons/)).toBeNull();
    // Nothing is agreed yet, so no outcome "stays".
    expect(screen.queryByText(/The outcome stays/)).toBeNull();
    expect(screen.queryAllByRole('button', {name: 'Add PDF'})).toHaveLength(hasPdf ? 0 : 1);
    key('n');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toMatchObject([{decision: 'not_retrieved'}]);
    expect(state.rulings[0].exclusion_reason ?? null).toBeNull();
  });

  it('a colleague settled it since: not saved, read again, decided again', async () => {
    const {state, patch} = backend({}, {texts: {1: REASONS_DIFFER}});
    mount(TWO, 'second_look&article=art1&phase=full_text');
    const heading = await reading('Barros');
    patch('f1', {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'exclude', false, 'Wrong dose')});
    key('e');
    await asked();
    key('2');
    expect(
      await screen.findByText('A colleague settled this article as Exclude, Wrong dose, meanwhile.'),
    ).toBeInTheDocument();
    await notSaved(() => heading);
    noQuestion();
    expect(state.rulings).toEqual([]);
    expect(address()).toBe('second_look&article=art1&phase=full_text');
    expect(screen.getByRole('main')).toHaveTextContent('Settled as Exclude Reason: Wrong dose');

    await userEvent.click(button('Change reason'));
    await asked();
    key('2');
    await waitFor(() =>
      expect(state.rulings).toMatchObject([{decision: 'exclude', exclusion_reason: 'Animal study', seen_ruling_id: 'r9'}]),
    );
  });

  it('a ruling refused because the record left full text says so', async () => {
    const {state} = backend({}, {texts: {1: FILE_DIFFERS}});
    state.refusals = [() => fail(404, 'NOT_FOUND')];
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    key('n');
    expect(await screen.findByText('It is no longer at full text.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/no longer exists/);
    expect(state.rulings).toEqual([]);
  });

  it('after a ruling the bar names no older answer of mine while the next record loads', async () => {
    const older = {...changeable('include'), my_decision: {...mine('d9', 'include'), created_at: '2026-01-03T00:00:00Z'}};
    const {state} = backend({}, {texts: {1: FILE_DIFFERS, 2: FILE_DIFFERS, 3: older}});
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    key('n');
    // The next one is not there yet.
    state.unreadable = 500;
    await waitFor(() => expect(address()).toBe('second_look&article=art2&phase=full_text'));
    expect(screen.getByRole('main')).not.toHaveTextContent('Dias 2020');
    await screen.findByText('This article did not load.');
    expect(screen.getByRole('main')).not.toHaveTextContent('Dias 2020');
  });

  it('a merged copy answered differently says so and never what it was', async () => {
    backend({}, {
      texts: {1: {status: 'conflict', my_decision: mine('d1', 'include'), can_resolve: true, copies_differ: true}},
    });
    mount(TWO, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    expect(screen.getByText('A removed copy of this article was answered differently.')).toBeVisible();
    expect(bar()).toHaveTextContent('You: Include');
    expect(bar()).not.toHaveTextContent(/You: Exclude|another reviewer/);
  });

  it('a manager who never answered settles it too, with both named', async () => {
    const {state} = backend({}, {
      texts: {1: {...REASONS_DIFFER, my_decision: null, peer_decisions: [peer('d1', 'exclude', 'Bo', null, 'Other'), peer('d2', 'exclude', 'Ana', null, 'Wrong dose')]}},
    });
    mount({...TWO, ...MANAGER}, 'second_look&article=art1&phase=full_text');
    await reading('Barros');
    expect(screen.getByText('Bo and Ana chose different reasons')).toBeInTheDocument();
    key('i');
    await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'include', ruled_on_decision_ids: ['d1', 'd2']}]));
  });
});

describe('One article opened in one phase, then in the other', () => {
  it('starts with a closed note, and takes an answer', async () => {
    const {state} = backend({1: {}}, {texts: {1: {}}});
    mount(ONE, 'title_abstract&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'dose unclear');
    act(() => void navigate('?tab=screening&screeningTab=full_text&article=art1'));
    expect(await screen.findByText('The PDF')).toBeInTheDocument();
    await reading('Barros');
    expect(screen.queryByLabelText('Note (optional)')).toBeNull();
    key('e');
    await asked();
    key('2');
    await waitFor(() => expect(state.decisions).toMatchObject([{id: 'f1', decision: 'exclude', exclusion_reason: 'Animal study'}]));
  });
});

describe('To resolve holds both phases', () => {
  it('goes from a title/abstract record to a full-text one and back', async () => {
    const {state} = backend(
      {1: {status: 'conflict', my_decision: mine('t1', 'exclude'), peer_decisions: [peer('t2', 'include')], can_resolve: true}},
      {texts: {2: REASONS_DIFFER}},
    );
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await waitFor(() => expect(client.isFetching()).toBe(0)); // what comes next is in the full-text list
    key('i');
    await waitFor(() => expect(address()).toBe('second_look&article=art2&phase=full_text'));
    expect(await reading('Costa')).toHaveFocus();
    expect(await screen.findByText('The PDF')).toBeInTheDocument();
    key('Escape');
    await waitFor(() => expect(address()).toBe('second_look'));
    await userEvent.click(await screen.findByRole('button', {name: 'Costa title'}));
    expect(address()).toBe('second_look&article=art2&phase=full_text');
    expect(state.rulings).toMatchObject([{id: 'a1'}]);
  });

  it('an open title/abstract conflict stays when its article gets a full-text row, and no key reaches that one', async () => {
    const {state, patch} = backend(
      {1: {status: 'conflict', my_decision: mine('t1', 'exclude'), peer_decisions: [peer('t2', 'include')], can_resolve: true}},
      {texts: {}},
    );
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    // A colleague settles it as Include.
    const read = patch('a1', {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'include')});
    state.reads.set('f1', {...read, id: 'f1', status: 'awaiting_me', my_decision: null, peer_decisions: [], outcome: null, ruling_id: null, can_resolve: false});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(answers()).toEqual(['Change to Exclude', 'Change to Maybe', 'Keep Include']));
    expect(screen.queryByText('The PDF')).toBeNull();
    expect(address()).toBe('second_look&article=art1');
    quiet();
    for (const pressed of ['n', '1', 'e']) key(pressed);
    await waitFor(() => expect(state.rulings).toMatchObject([{id: 'a1', decision: 'exclude'}]));
    expect(state.rulings).toHaveLength(1);
    expect(state.decisions).toEqual([]);
  });
});
