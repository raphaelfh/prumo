/** The keys of a full text, with the question and the bar: `E` asks, and only a reason answers. */
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {QuestionHeading, ReasonQuestion} from '@/components/screening/fulltext/ReasonQuestion';
import {AnswerBar} from '@/components/screening/title/AnswerBar';
import {listedReasons} from '@/lib/screening/reasons';
import {setSingleKeys} from '@/lib/singleKeys';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {useAnswerKeys, type AnswerKeysOptions} from '../useAnswerKeys';

stopAnswerClock();

const on = {
  onAnswer: vi.fn(),
  onRetry: vi.fn(),
  onUndo: vi.fn(),
  onNext: vi.fn(),
  onPrevious: vi.fn(),
  onLookAgain: vi.fn(),
  onBack: vi.fn(),
  onKeys: vi.fn(),
  onAsk: vi.fn(),
};
const {onRetry, ...reading} = on;
const CRITERIA = {inclusion: ['Adults'], exclusion: ['Animal study']};
const REASONS = ['Not met: Adults', 'Animal study', 'Other'];
const WITH_PDF = ['exclude', 'include'] as const;

function Screen({reasons = REASONS, ...props}: Partial<AnswerKeysOptions>) {
  const given = props.keepReason ? [{reason: props.keepReason, by: 'Current reason'}] : [];
  const options = {subject: 1, openView: null, offered: WITH_PDF, ...reading, ...props};
  const {give, waits, asked, ask, pick, cancel, askRef} = useAnswerKeys({...options, reasons: listedReasons(reasons, given)});
  return (
    <>
      {asked && <QuestionHeading id="q" criteria={CRITERIA} />}
      <ReasonQuestion criteria={CRITERIA} reasons={reasons} given={given} asked={asked} headingId="q" onPick={pick} />
      <AnswerBar
        answers={{onAnswer: give, offered: options.offered, keep: options.keep}}
        onChangeReason={options.keepReason ? ask : undefined}
        askRef={askRef}
        asking={asked ? {above: false, onCancel: cancel} : undefined}
        waits={waits}
      />
    </>
  );
}

function show(props: Partial<AnswerKeysOptions> = {}) {
  const view = render(<Screen {...props} />);
  quiet();
  return {...view, change: (next: Partial<AnswerKeysOptions>) => view.rerender(<Screen {...props} {...next} />)};
}
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, {key, ...init});
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const question = () => screen.queryByRole('group', {name: 'Which criterion rules it out?'});
const answers = () => on.onAnswer.mock.calls;
const others = [on.onRetry, on.onUndo, on.onNext, on.onPrevious, on.onLookAgain, on.onBack, on.onKeys];

beforeEach(() => vi.clearAllMocks());

describe('useAnswerKeys: the reason', () => {
  it('E calls no answer; then 2 answers Exclude with the second reason', () => {
    show();
    press('e');
    expect(answers()).toEqual([]);
    expect(question()).toBeInTheDocument();
    press('2');
    expect(answers()).toEqual([['exclude', 'Animal study']]);
    expect(question()).toBeNull();
  });

  it.each(['mouse', 'touch'] as const)('the same by %s', async (pointer) => {
    const user = userEvent.setup();
    const tap = (target: Element) =>
      pointer === 'mouse' ? user.click(target) : user.pointer({keys: '[TouchA]', target});
    show();
    await tap(button('Exclude'));
    expect(answers()).toEqual([]);
    await tap(within(question()!).getByRole('button', {name: '2 Animal study'}));
    expect(answers()).toEqual([['exclude', 'Animal study']]);
  });

  it('a digit without the question does nothing', () => {
    show();
    for (const key of ['1', '2', '9']) press(key);
    expect(answers()).toEqual([]);
  });

  it('E then Enter picks nothing', async () => {
    const user = userEvent.setup();
    show({keep: 'exclude', keepReason: 'Other'});
    await user.keyboard('e{Enter}');
    expect(question()).toBeInTheDocument();
    expect(answers()).toEqual([]);
  });

  it('a held E, a held digit and a double press answer at most once', () => {
    const {change} = show();
    press('e');
    press('e', {repeat: true});
    press('e');
    expect(question()).toBeInTheDocument();
    press('3');
    press('3', {repeat: true});
    press('3');
    expect(answers()).toEqual([['exclude', 'Other']]);

    // The next record opens: neither the held digit nor the held E does anything there.
    change({subject: 2});
    press('3', {repeat: true});
    press('e', {repeat: true});
    press('e');
    expect(question()).toBeNull();
    // A digit held from before E is no pick either.
    quiet();
    press('e');
    press('3', {repeat: true});
    expect(answers()).toHaveLength(1);
  });

  it('two reasons picked before the page is drawn again are one answer', () => {
    show();
    press('e');
    act(() => {
      press('1');
      press('2');
      fireEvent.click(button('3 Other'));
    });
    expect(answers()).toEqual([['exclude', 'Not met: Adults']]);
  });

  it('a double click on Exclude leaves the question open, though Cancel takes its place', () => {
    show();
    fireEvent.click(button('Exclude'));
    fireEvent.click(button('Cancel'));
    expect(question()).toBeInTheDocument();
    quiet();
    fireEvent.click(button('Cancel'));
    expect(question()).toBeNull();
  });

  it('Esc closes the question and stays on the record', () => {
    show();
    press('e');
    press('Escape');
    expect(question()).toBeNull();
    expect(on.onBack).not.toHaveBeenCalled();
    press('Escape');
    expect(on.onBack).toHaveBeenCalledOnce();
  });

  it.each([
    ['a new record', {subject: 2}],
    ['a refusal', {refusal: 'Refused.'}],
    ['another view', {openView: 'Keys'}],
  ])('%s closes it, for good', (_, next) => {
    const {change} = show();
    press('e');
    change(next);
    expect(question()).toBeNull();
    change({});
    expect(question()).toBeNull();
  });

  // The files read says there is no PDF after all, or the record is only to read now.
  it.each([
    ['no PDF', ['not_retrieved']],
    ['nothing to answer', []],
  ] as const)('Exclude is offered no more, %s: the question closes and no digit answers', (_, offered) => {
    const {change} = show();
    press('e');
    change({offered});
    expect(question()).toBeNull();
    press('1');
    expect(answers()).toEqual([]);
    // Nor does it open by itself when Exclude is back.
    change({});
    expect(question()).toBeNull();
  });

  it('with another view open a click on Exclude asks, and says so to the page, which closes that view', () => {
    const {change} = show({openView: 'Setup'});
    press('e');
    expect(on.onAsk).not.toHaveBeenCalled();
    fireEvent.click(button('Exclude'));
    expect(on.onAsk).toHaveBeenCalledOnce();
    change({openView: null});
    press('1');
    expect(answers()).toEqual([['exclude', 'Not met: Adults']]);
  });

  it('twelve reasons: the tenth by click', () => {
    show({reasons: Array.from({length: 12}, (_, at) => `Reason ${at + 1}`)});
    press('e');
    press('0');
    expect(answers()).toEqual([]);
    fireEvent.click(button('10 Reason 10'));
    expect(answers()).toEqual([['exclude', 'Reason 10']]);
  });

  it.each([
    ['in the queue', {}],
    ['in Look again', {keep: 'exclude', keepReason: 'Other'}],
    ['with an unsaved answer', {onRetry}],
  ] as const)('while asked, %s, the other keys do nothing but ?', (_, props) => {
    show({...props, offered: ['exclude', 'not_retrieved', 'include']});
    press('e');
    for (const key of ['e', 'i', 'n', 'm', 'j', 'k', 'u', 'b', 'Enter']) press(key);
    expect(answers()).toEqual([]);
    for (const call of others) expect(call).not.toHaveBeenCalled();
    expect(question()).toBeInTheDocument();
    press('?', {shiftKey: true});
    expect(on.onKeys).toHaveBeenCalledOnce();
  });

  it('Cancel and Esc give the focus back to Exclude, or to Change reason', () => {
    const {change} = show();
    press('e');
    expect(screen.getByRole('heading', {name: 'Which criterion rules it out?'})).toHaveFocus();
    press('Escape');
    expect(button('Exclude')).toHaveFocus();

    change({keep: 'exclude', keepReason: 'Other'});
    for (const leave of [() => press('Escape'), () => fireEvent.click(button('Cancel'))]) {
      quiet();
      fireEvent.click(button('Change reason'));
      quiet();
      leave();
      expect(button('Change reason')).toHaveFocus();
    }
  });

  it('with single keys off the buttons still work, and Esc', () => {
    setSingleKeys(false);
    show();
    press('e');
    expect(question()).toBeNull();
    fireEvent.click(button('Exclude'));
    press('2');
    expect(answers()).toEqual([]);
    press('Escape');
    expect(question()).toBeNull();
    quiet();
    fireEvent.click(button('Exclude'));
    fireEvent.click(button('2 Animal study'));
    expect(answers()).toEqual([['exclude', 'Animal study']]);
  });
});

describe('useAnswerKeys: Look again and the PDF', () => {
  it('Keep gives the reason that stands; E asks for another, also one that left the protocol', () => {
    show({keep: 'exclude', keepReason: 'Wrong dose'});
    press('Enter');
    expect(answers()).toEqual([['exclude', 'Wrong dose']]);
    quiet();
    fireEvent.click(button('Keep Exclude'));
    expect(answers()).toHaveLength(2);
    quiet();
    press('e');
    expect(button('4 Wrong dose Current reason')).toBeInTheDocument();
    press('4');
    expect(answers()[2]).toEqual(['exclude', 'Wrong dose']);
  });

  it('an Exclude that stands without a reason asks for one', () => {
    show({keep: 'exclude'});
    press('Enter');
    expect(answers()).toEqual([]);
    expect(question()).toBeInTheDocument();
  });

  it('without a PDF E and I do nothing and N answers; with one N does nothing', () => {
    const {change} = show({offered: ['not_retrieved']});
    press('e');
    press('i');
    expect(question()).toBeNull();
    expect(answers()).toEqual([]);
    press('n');
    expect(answers()).toEqual([['not_retrieved']]);
    change({offered: WITH_PDF});
    quiet();
    press('n');
    expect(answers()).toHaveLength(1);
  });

  it('at title/abstract N and digits do nothing, and E answers at once', () => {
    function Title() {
      useAnswerKeys({subject: 1, openView: null, ...reading});
      return null;
    }
    render(<Title />);
    quiet();
    for (const key of ['n', '1', '2']) press(key);
    expect(answers()).toEqual([]);
    press('e');
    expect(answers()).toEqual([['exclude']]);
  });
});
