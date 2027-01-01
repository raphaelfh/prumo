/** Recording an amendment: the changes since the mark, the reason, and what takes the dialog away. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {previousRead, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import {type Fake, ROUTE, type Values, closed, dialog, hideFolded, markButton, mount, mountMarked, openMenu, slot, versions, wordsFrom} from '@/test/helpers/protocolPage';

const RECORD = 'Record amendment';
const REASON = 'Why did the plan change?';
const CHANGED = 'Someone changed the protocol or its mark meanwhile, so nothing was recorded. The page now shows the latest.';
const recordButton = () => slot().queryByRole('button', {name: RECORD});
const reasonField = () => within(dialog()).getByRole('textbox', {name: REASON});
const confirmRecord = () => within(dialog()).getByRole('button', {name: RECORD});
const recordNow = () => userEvent.click(confirmRecord());
/** The list of changes in the dialog: the label of each field. */
const listed = () =>
  Array.from(within(dialog()).getByRole('list', {name: 'Changes since the mark'}).children).map((row) => row.querySelector('p')?.textContent);
const openAmend = async () => {
  await userEvent.click(slot().getByRole('button', {name: RECORD}));
  await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
  return within(dialog());
};
const markBodies = (fake: Fake) => fake.requests.filter((entry) => entry.path === 'marks').map((entry) => entry.body);
/** Marked, and then changed: there is something to amend. */
async function mountAmendable(over: Values = {review_title: 'A new title'}) {
  const view = await mount();
  view.fake.externalMark('final');
  view.fake.externalWrite(over);
  await view.reread();
  return view;
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
});

describe('recording an amendment', () => {
  it('shows each changed field, before and now, and no other', async () => {
    const {fake} = await mountAmendable({
      review_title: 'A new title',
      'study_design.types': ['cohort'],
      // Differs between the two texts, and the server does not count it.
      'protocol_metadata.funding': 'A grant',
    });
    const inside = await openAmend();
    expect(inside.getByText('Record an amendment')).toBeInTheDocument();
    expect(inside.getByText('What changed since v3:')).toBeInTheDocument();
    expect(inside.getByText('An amendment cannot be changed or withdrawn later.')).toBeInTheDocument();
    expect(listed()).toEqual(['Title', 'Study designs']);
    expect(inside.getByText(String(sampleValue('review_title'))).tagName).toBe('DEL');
    expect(inside.getByText('A new title').tagName).toBe('INS');
    expect(inside.getByText('cohort').tagName).toBe('INS');
    expect(inside.queryByText('A grant')).toBeNull();
    expect(markBodies(fake)).toEqual([]);
  });

  it.each([
    ['A reviewer found a gap.', 'A reviewer found a gap.'],
    ['   ', null],
  ])('sends the reason %j as %j, says it is recorded and moves the focus on', async (typed, sent) => {
    const {fake} = await mountAmendable();
    const inside = await openAmend();
    expect(inside.getByText('Optional. Left empty, it reads "Reason not given".')).toBeInTheDocument();
    await userEvent.type(reasonField(), typed);
    await recordNow();
    await closed();
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: sent, base_version: 4, last_mark: 1}]);
    expect(toast.success).toHaveBeenCalledWith('The amendment is recorded.');
    await waitFor(() => expect(versions()).toHaveFocus());
  });

  it('a cancelled dialog records nothing and gives focus back to its button', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
    await closed();
    await waitFor(() => expect(recordButton()).toHaveFocus());
    expect(markBodies(fake)).toEqual([]);
  });

  it('then reads Amendment 1 and the version, with no changes; the second starts from the first', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    await recordNow();
    await closed();
    expect(slot().getByText('Amendment 1 · v4')).toBeInTheDocument();
    expect(recordButton()).toBeNull();
    fake.externalWrite({review_title: 'A third title'});
    await reread();
    const inside = await openAmend();
    expect(inside.getByText('What changed since v4:')).toBeInTheDocument();
    expect(inside.getByText('A new title').tagName).toBe('DEL');
    expect(inside.getByText('A third title').tagName).toBe('INS');
  });

  it('says when screening has already begun, and that unsaved edits are not covered', async () => {
    const unsaved = 'You have unsaved edits. This covers the saved text, not those edits.';
    const begun = 'Screening has already begun. The record will say so.';
    const {fake, reread} = await mountAmendable();
    await openAmend();
    expect(screen.queryByText(unsaved)).toBeNull();
    expect(screen.queryByText(begun)).toBeNull();
    await userEvent.keyboard('{Escape}');
    await closed();
    fake.beginScreening();
    await reread();
    await userEvent.type(screen.getByLabelText('Rationale'), ' typed');
    await openAmend();
    expect(screen.getByText(unsaved)).toBeInTheDocument();
    expect(screen.getByText(begun)).toBeInTheDocument();
    // The list is of the saved text.
    expect(listed()).toEqual(['Title']);
  });

  it('loading, and failed with a retry; nothing can be recorded meanwhile', async () => {
    const {fake} = await mountAmendable();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${ROUTE}/versions/:number`, async () => {
        await held;
        return HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'no'}}, {status: 500});
      }),
    );
    await userEvent.click(slot().getByRole('button', {name: RECORD}));
    expect(within(dialog()).getByRole('status')).toHaveTextContent('Loading');
    expect(confirmRecord()).toBeDisabled();
    await userEvent.type(reasonField(), 'Too soon{Meta>}{Enter}{/Meta}');
    expect(markBodies(fake)).toEqual([]);
    await act(async () => release());
    expect(await within(dialog()).findByText('The earlier text could not be loaded.')).toBeInTheDocument();
    expect(confirmRecord()).toBeDisabled();
    await userEvent.type(reasonField(), 'Why{Meta>}{Enter}{/Meta}');
    expect(markBodies(fake)).toEqual([]);
    server.use(fake.versionRead);
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Try again'}));
    await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
    expect(confirmRecord()).toBeEnabled();
  });

  const TOO_LONG = 'Shorten the reason to 2,000 characters.';
  const HINT = 'Optional. Left empty, it reads "Reason not given".';

  it('keeps every character over 2,000, says so and records nothing; one fewer is recorded', async () => {
    const {fake} = await mountAmendable();
    const inside = await openAmend();
    expect(inside.getByText('0 / 2000')).toBeInTheDocument();
    await userEvent.click(reasonField());
    await userEvent.paste('x'.repeat(2000));
    expect(confirmRecord()).toBeEnabled();
    expect(reasonField()).not.toHaveAttribute('aria-invalid');
    await userEvent.keyboard('y');
    expect(reasonField()).toHaveValue('x'.repeat(2000) + 'y');
    expect(inside.getByText('2001 / 2000')).toHaveClass('text-destructive');
    expect(inside.getByRole('alert')).toHaveTextContent(TOO_LONG);
    expect(reasonField()).toHaveAttribute('aria-invalid', 'true');
    expect(reasonField()).toHaveAccessibleDescription(TOO_LONG);
    expect(inside.queryByText(HINT)).toBeNull();
    expect(confirmRecord()).toBeDisabled();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(markBodies(fake)).toEqual([]);
    await userEvent.keyboard('{Backspace}');
    expect(inside.queryByRole('alert')).toBeNull();
    expect(reasonField()).toHaveAccessibleDescription(HINT);
    expect(inside.getByText('2000 / 2000')).not.toHaveClass('text-destructive');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await closed();
    expect(fake.marks()).toEqual(['final', 'amendment']);
  });

  it('failed, or refused with the new changes listed: the reason is still there', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'Kept words');
    fake.failSaves('network');
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    expect(reasonField()).toHaveValue('Kept words');
    fake.failSaves(null);
    fake.externalWrite({review_rationale: 'A colleague'});
    await waitFor(() => expect(confirmRecord()).not.toHaveAttribute('aria-disabled', 'true'));
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    await waitFor(() => expect(listed()).toEqual(['Title', 'Rationale']));
    expect(reasonField()).toHaveValue('Kept words');
    await recordNow();
    await closed();
    expect(fake.marks()).toEqual(['final', 'amendment']);
    expect(markBodies(fake).at(-1)).toMatchObject({reason: 'Kept words', base_version: 5});
  });

  it('refused and nothing left to record: it closes and says so', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    fake.externalMark('amendment');
    await recordNow();
    await closed();
    expect(toast.error).toHaveBeenCalledWith(CHANGED);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a newer read while it is open: the list and the request follow', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    fake.externalWrite({review_rationale: 'A colleague'});
    await reread();
    await waitFor(() => expect(listed()).toEqual(['Title', 'Rationale']));
    await recordNow();
    await closed();
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: null, base_version: 5, last_mark: 1}]);
  });

  it('with unsaved edits the newer read waits, and the request names what is shown', async () => {
    const {fake, reread} = await mountAmendable();
    await userEvent.type(screen.getByLabelText('Keywords'), 'typed');
    await openAmend();
    fake.externalWrite({review_rationale: 'A colleague'});
    await reread();
    expect(listed()).toEqual(['Title']);
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: null, base_version: 4, last_mark: 1}]);
  });

  it.each([
    ['the text is put back', (fake: Fake) => fake.externalWrite({review_title: sampleValue('review_title')})],
    ['a colleague amends', (fake: Fake) => fake.externalMark('amendment')],
    ['the member may no longer edit', (fake: Fake) => server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: {...fake.read(), can_edit: false}})))],
  ])('under the open dialog, %s: it closes', async (_why, happen) => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    happen(fake);
    await reread();
    await closed();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(versions()).toHaveFocus());
  });

  it.each([
    ['the button', () => recordNow()],
    ['Cmd+Enter', () => userEvent.type(reasonField(), '{Meta>}{Enter}{/Meta}')],
  ])('refused by %s with a field to choose: it closes, goes to the choice and keeps the reason', async (_how, press) => {
    const {fake} = await mountAmendable();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await openAmend();
    await userEvent.type(reasonField(), 'Kept words');
    fake.externalWrite({review_title: 'theirs'});
    await press();
    await closed();
    expect(toast.error).toHaveBeenCalledWith(CHANGED);
    await waitFor(() => expect(screen.getByRole('button', {name: 'Load latest'})).toHaveFocus());
    expect(screen.getByLabelText('Title')).toHaveValue('A new title mine');
    expect(recordButton()).toBeDisabled();
    expect(fake.marks()).toEqual(['final']);
    await userEvent.click(screen.getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(recordButton()).toBeEnabled());
    await openAmend();
    expect(reasonField()).toHaveValue('Kept words');
    await recordNow();
    await closed();
    expect(markBodies(fake).at(-1)).toMatchObject({reason: 'Kept words'});
  });

  it.each([
    ['Cancel', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}))],
    [
      'Escape, which asks',
      async () => {
        await userEvent.keyboard('{Escape}');
        await userEvent.click(await screen.findByRole('button', {name: 'Close without saving'}));
      },
    ],
    ['the X', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Close'}))],
  ])('closed by %s, it starts empty the next time', async (_how, leave) => {
    await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'Dropped words');
    await leave();
    await closed();
    await openAmend();
    expect(reasonField()).toHaveValue('');
  });

  it('closed because there is nothing left to amend, it starts empty the next time', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'Dropped words');
    fake.externalMark('amendment');
    await reread();
    await closed();
    fake.externalWrite({review_title: 'A third title'});
    await reread();
    await openAmend();
    expect(reasonField()).toHaveValue('');
  });

  /** A reason typed, then the dialog gives way to a title to choose. */
  async function closedByAClash() {
    const view = await mountAmendable();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await openAmend();
    await userEvent.type(reasonField(), 'Kept words');
    view.fake.externalWrite({review_title: 'theirs'});
    await recordNow();
    await closed();
    return view;
  }
  const loadLatest = async () => {
    await userEvent.click(screen.getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Load latest'})).toBeNull());
  };
  const later = (fake: Fake) => fake.externalWrite({review_rationale: 'A later change'});

  it.each<[string, (fake: Fake) => void, (fake: Fake) => void, string]>([
    ['only the text moved', () => {}, () => {}, 'Kept words'],
    ['a colleague amended', (fake) => fake.externalMark('amendment'), later, ''],
    // With the later change already there, something is amendable the whole time.
    ['a colleague amended and the text moved again', (fake) => (fake.externalMark('amendment'), later(fake)), () => {}, ''],
    [
      'a colleague withdrew the mark and marked again',
      (fake) => (fake.externalMark('withdrawn'), fake.externalMark('final'), later(fake)),
      () => {},
      '',
    ],
    ['the marked text was put back', (fake) => fake.externalWrite({review_title: sampleValue('review_title')}), later, ''],
  ])('after a clash close, %s', async (_what, meanwhile, afterwards, expected) => {
    const {fake, reread} = await closedByAClash();
    meanwhile(fake);
    await loadLatest();
    afterwards(fake);
    await reread();
    await openAmend();
    expect(reasonField()).toHaveValue(expected);
  });

  /** Record, then leave the dialog while the request is held; `answer` is what it then gets. */
  async function leftWhileSending(leave: () => Promise<void>, answer?: () => Response) {
    const view = await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'On its way');
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // With no answer of its own, the fake server gives it.
    server.use(http.post(`${ROUTE}/marks`, async () => (await held, answer?.())));
    await recordNow();
    await leave();
    await closed();
    const arrive = async () => {
      await act(async () => release());
      await waitFor(() => expect(recordButton() ?? versions()).toBeEnabled());
    };
    return {...view, arrive};
  }
  const escape = async () => void (await userEvent.keyboard('{Escape}'));

  it.each([
    ['Cancel', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}))],
    ['Escape', escape],
    ['the X', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Close'}))],
  ])('closed by %s while it is sent, a send that then fails keeps the reason', async (_how, leave) => {
    const {arrive} = await leftWhileSending(leave, () => HttpResponse.error());
    await arrive();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    await openAmend();
    expect(reasonField()).toHaveValue('On its way');
    // Closed with nothing on its way, it is dropped as ever.
    await escape();
    await closed();
    await openAmend();
    expect(reasonField()).toHaveValue('');
  });

  it('closed while it is sent, a refusal with something still to amend keeps the reason', async () => {
    const {fake, arrive} = await leftWhileSending(escape);
    fake.externalWrite({review_rationale: 'A colleague'});
    await arrive();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    await openAmend();
    expect(reasonField()).toHaveValue('On its way');
  });

  it('closed while it is sent, once recorded the next one starts empty', async () => {
    const {fake, reread, arrive} = await leftWhileSending(escape);
    await arrive();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The amendment is recorded.'));
    fake.externalWrite({review_title: 'A third title'});
    await reread();
    await openAmend();
    expect(reasonField()).toHaveValue('');
  });

  /** A phone: the mark's buttons are in More actions (under 492px of bar), Versions is still in the bar. */
  function phoneBar() {
    const style = document.createElement('style');
    style.textContent = '[class*="@[30.75rem]/headerbar:inline-flex"] { display: none; }';
    document.head.append(style);
    onTestFinished(() => style.remove());
  }
  const more = () => slot().getByRole('button', {name: 'More actions'});
  const openFromMore = async () => {
    await userEvent.click(more());
    await userEvent.click(screen.getByRole('menuitem', {name: RECORD}));
    await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
  };

  it.each([
    ['Cancel', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}))],
    ['Escape', escape],
    ['the X', () => userEvent.click(within(dialog()).getByRole('button', {name: 'Close'}))],
  ])('opened from More actions on a phone and left by %s: the focus returns there', async (_how, leave) => {
    phoneBar();
    await mountAmendable();
    await openFromMore();
    await leave();
    await closed();
    await waitFor(() => expect(more()).toHaveFocus());
  });

  it('on a phone, recorded: nothing of it is left, so Versions; with a field to choose, the choice', async () => {
    phoneBar();
    const {fake} = await mountAmendable();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await openFromMore();
    fake.externalWrite({review_title: 'theirs'});
    await recordNow();
    await closed();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Load latest'})).toHaveFocus());
    await userEvent.click(screen.getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Keep mine'})).toBeNull());
    await openFromMore();
    await recordNow();
    await closed();
    await waitFor(() => expect(versions()).toHaveFocus());
  });

  const changesRegion = () => within(dialog()).getByRole('region', {name: 'Changes since the mark'});

  it('opens on the list of changes, which scrolls by keyboard; Tab goes on to the reason', async () => {
    await mountAmendable();
    await openAmend();
    await waitFor(() => expect(changesRegion()).toHaveFocus());
    expect(changesRegion()).toHaveAttribute('tabindex', '0');
    expect(changesRegion()).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-inset');
    expect(changesRegion()).toContainElement(within(dialog()).getByRole('list', {name: 'Changes since the mark'}));
    // In a short window its parent scrolls, and shows the ring around what is in sight.
    expect(changesRegion()).toHaveClass('[@media(max-height:500px)]:focus-visible:ring-0');
    expect(changesRegion().parentElement).toHaveClass('[@media(max-height:500px)]:has-[>[role=region]:focus-visible]:ring-2');
    await userEvent.tab();
    expect(reasonField()).toHaveFocus();
  });

  it('the earlier text unread: the focus is on the same region, the retry is a Tab away', async () => {
    const {fake} = await mountAmendable();
    server.use(http.get(`${ROUTE}/versions/:number`, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'no'}}, {status: 500})));
    await userEvent.click(slot().getByRole('button', {name: RECORD}));
    await waitFor(() => expect(changesRegion()).toHaveFocus());
    await within(dialog()).findByText('The earlier text could not be loaded.');
    await userEvent.tab();
    expect(within(dialog()).getByRole('button', {name: 'Try again'})).toHaveFocus();
    server.use(fake.versionRead);
  });

  it('recorded, the next one starts empty', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'Once');
    await recordNow();
    await closed();
    fake.externalWrite({review_title: 'A third title'});
    await reread();
    await openAmend();
    expect(reasonField()).toHaveValue('');
  });

  it.each([
    ['the button', () => userEvent.dblClick(confirmRecord())],
    ['Cmd+Enter', () => userEvent.type(reasonField(), '{Meta>}{Enter}{Enter}{/Meta}')],
  ])('pressed twice by %s while it is being recorded, records one amendment', async (_how, press) => {
    const {fake} = await mountAmendable();
    await openAmend();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // Answers nothing itself: the fake server does, once released.
    server.use(http.post(`${ROUTE}/marks`, async () => void (await held)));
    await press();
    await act(async () => release());
    await closed();
    expect(markBodies(fake)).toHaveLength(1);
    expect(fake.marks()).toEqual(['final', 'amendment']);
  });

  it.each([
    ['a key it does not know', ['a_field_from_later'], 0],
    ['one beside a key it knows', ['review_title', 'a_field_from_later'], 1],
  ])('cannot show %s: it says so and records nothing', async (_why, changed, shown) => {
    const {fake, reread} = await mountAmendable();
    const newer = () => {
      const read = fake.read();
      const marks = read.marks!;
      return {...read, marks: {...marks, final: {...marks.final!, changed}}};
    };
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: newer()})));
    await reread();
    await userEvent.click(slot().getByRole('button', {name: RECORD}));
    expect(await within(dialog()).findByText('This page cannot show every change. Reload it before you record.')).toBeInTheDocument();
    expect(within(dialog()).queryAllByRole('listitem')).toHaveLength(shown);
    expect(confirmRecord()).toBeDisabled();
    await waitFor(() => expect(changesRegion()).toHaveFocus());
    await userEvent.type(reasonField(), 'Why{Meta>}{Enter}{/Meta}');
    expect(markBodies(fake)).toEqual([]);
  });

  it('in a short window the reason scrolls with the list, which it would push out of sight', async () => {
    await mountAmendable();
    await openAmend();
    // Classes only: what is in sight at 740x360 is measured in e2e/flows/protocol-final.
    const scroller = reasonField().closest('[class*="max-height:500px"]:not(textarea)');
    expect(scroller).toHaveClass('[@media(max-height:500px)]:block', '[@media(max-height:500px)]:overflow-y-auto');
    expect(scroller).toContainElement(within(dialog()).getByRole('list', {name: 'Changes since the mark'}));
    expect(scroller).not.toContainElement(confirmRecord());
  });

  it('counts in code points: 2,000 beyond the basic plane fit, 2,001 do not', async () => {
    await mountAmendable();
    const inside = await openAmend();
    await userEvent.click(reasonField());
    await userEvent.paste('😀'.repeat(2000));
    expect(inside.getByText('2000 / 2000')).toBeInTheDocument();
    expect(confirmRecord()).toBeEnabled();
    await userEvent.paste('😀');
    expect(reasonField()).toHaveValue('😀'.repeat(2001));
    expect(inside.getByText('2001 / 2000')).toBeInTheDocument();
    expect(confirmRecord()).toBeDisabled();
  });

  it('is off while a field waits for a choice', async () => {
    const {fake} = await mountAmendable();
    fake.externalWrite({review_title: 'theirs'});
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    expect(recordButton()).toBeEnabled();
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Save'}));
    await closed();
    await screen.findByRole('button', {name: 'Keep mine'});
    expect(recordButton()).toBeDisabled();
  });

  it('takes the place of Mark as final, words from the wider bar, and folds into the menu', async () => {
    await mountAmendable();
    expect(markButton()).toBeNull();
    wordsFrom('70rem', [RECORD]);
    hideFolded();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: RECORD}));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Record an amendment');
  });

  it('no changes, a reader, or the previous API: no button', async () => {
    const {reread, fake} = await mountMarked();
    expect(recordButton()).toBeNull();
    fake.externalWrite({review_title: 'Another'});
    await reread();
    expect(recordButton()).toBeInTheDocument();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: {...fake.read(), can_edit: false}})));
    await reread();
    expect(recordButton()).toBeNull();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: previousRead({document: fake.read().document})})));
    await reread();
    expect(recordButton()).toBeNull();
  });
});
