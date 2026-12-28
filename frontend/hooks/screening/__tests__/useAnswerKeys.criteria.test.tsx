/** The digits of title/abstract: they find a criterion's words, and answer nothing. */
import {fireEvent, renderHook, screen, render} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {setSingleKeys} from '@/lib/singleKeys';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {useAnswerKeys, type AnswerKeysOptions} from '../useAnswerKeys';

stopAnswerClock();
afterEach(() => vi.clearAllMocks());

const on = {onAnswer: vi.fn(), onBack: vi.fn(), onKeys: vi.fn(), onCriterion: vi.fn(), onMarks: vi.fn()};
const show = (props: Partial<AnswerKeysOptions> = {}) =>
  renderHook(() => useAnswerKeys({subject: 'r1', openView: null, ...on, ...props}));
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, {key, ...init});
const lit = () => on.onCriterion.mock.calls.map(([number]) => number);

describe('useAnswerKeys: the digits of the criteria', () => {
  it('1 to 9 name a criterion, once for a held key, and 0 none', () => {
    show();
    press('1');
    press('9');
    press('9', {repeat: true});
    press('0');
    expect(lit()).toEqual([1, 9]);
    expect(on.onAnswer).not.toHaveBeenCalled();
  });

  it('works before the quiet of a record has passed, and does not start another one for I', () => {
    show();
    press('i');
    expect(on.onAnswer).not.toHaveBeenCalled();
    press('2');
    expect(lit()).toEqual([2]);
    quiet();
    press('3');
    press('i');
    expect(on.onAnswer).toHaveBeenCalledTimes(1);
  });

  it('at full text does nothing while reading, and picks the reason while it is asked', () => {
    show({reasons: ['Animal study', 'Other'], offered: ['exclude', 'include']});
    quiet();
    press('2');
    expect(lit()).toEqual([]);
    press('e');
    press('2');
    expect(lit()).toEqual([]);
    expect(on.onAnswer).toHaveBeenCalledExactlyOnceWith('exclude', 'Other');
  });

  it.each(['2', 'h'])('%s does nothing beside another view, under a menu, in a field, or with single keys off', (key) => {
    const {unmount} = show({openView: 'Setup'});
    press(key);
    unmount();

    show();
    const {unmount: closeMenu} = render(<div role="menu" />);
    press(key);
    closeMenu();
    render(<textarea aria-label="Note" />);
    fireEvent.keyDown(screen.getByLabelText('Note'), {key});
    setSingleKeys(false);
    press(key);
    expect(lit()).toEqual([]);
    expect(on.onMarks).not.toHaveBeenCalled();
    setSingleKeys(true);
    press(key);
    expect(lit().length + on.onMarks.mock.calls.length).toBe(1);
  });
});
