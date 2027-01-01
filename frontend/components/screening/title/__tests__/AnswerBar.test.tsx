/** What the bar shows. Its height and what is cut need a layout: that was measured in a browser. */
import {fireEvent, render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {setSingleKeys} from '@/lib/singleKeys';
import {AnswerBar, type AnswerBarProps} from '../AnswerBar';
import {LastRecord} from '../LastRecord';

const LONG = 'The effect of supervised walking on quality of life in adults with chronic heart failure';
const onAnswer = vi.fn();

function show(props: Partial<AnswerBarProps> = {}, record = 'Barros 2022') {
  return render(
    <AnswerBar answers={{onAnswer}} {...props}>
      <LastRecord record={record} answer="exclude" onLookAgain={() => {}} onUndo={() => {}} />
    </AnswerBar>,
  );
}
const button = (name: string) => screen.getByRole('button', {name});
const names = () => within(screen.getByRole('group', {name: 'Your answer'})).getAllByRole('button').map((one) => one.textContent);

describe('AnswerBar: the answers', () => {
  it('stand always in one order, with the key in the text colour and the hue on icon and border', () => {
    show();
    expect(names()).toEqual(['ExcludeE', 'MaybeM', 'IncludeI']);
    for (const [name, answer, key] of [['Exclude', 'exclude', 'E'], ['Maybe', 'maybe', 'M'], ['Include', 'include', 'I']]) {
      expect(button(name)).toHaveClass('text-foreground', `border-answer-${answer}`, `bg-answer-${answer}/8`);
      expect(button(name).querySelector('svg')).toHaveClass(`text-answer-${answer}`);
      expect(within(button(name)).getByText(key)).toHaveClass('text-foreground');
      fireEvent.click(button(name));
      expect(onAnswer).toHaveBeenLastCalledWith(answer);
    }
  });

  it('a held Enter on a button is one press', () => {
    show();
    // The browser clicks a focused button at each repeat of Enter, unless the key is refused.
    for (const name of ['Exclude', 'Undo']) {
      expect(fireEvent.keyDown(button(name), {key: 'Enter'})).toBe(true);
      expect(fireEvent.keyDown(button(name), {key: 'Enter', repeat: true})).toBe(false);
    }
  });

  it('Keep Exclude stands in the place of Exclude and has Enter', () => {
    show({answers: {onAnswer, keep: 'exclude'}});
    expect(names()).toEqual(['Keep Exclude↵', 'MaybeM', 'IncludeI']);
    expect(button('Keep Exclude')).toHaveClass('border-2', 'bg-answer-exclude/16');
    fireEvent.click(button('Keep Exclude'));
    expect(onAnswer).toHaveBeenLastCalledWith('exclude');
  });

  it('the kept answer has room for its Enter sign inside the border', () => {
    show({answers: {onAnswer, keep: 'exclude'}});
    expect(button('Keep Exclude')).not.toHaveClass('px-0');
  });

  it('an answer that is not offered leaves its place empty', () => {
    show({answers: {onAnswer, offered: ['exclude', 'include']}});
    expect(names()).toEqual(['ExcludeE', 'IncludeI']);
    expect(button('Include')).toHaveClass('col-start-3');
  });

  it('the unsaved answer is marked in its place, by more than a colour', () => {
    show({answers: {onAnswer, unsaved: 'maybe'}, notSaved: {onRetry: () => {}}});
    expect(button('Maybe')).toHaveClass('border-2', 'border-dashed');
    expect(button('Maybe')).toHaveAccessibleDescription('Not saved.');
    expect(button('Include')).not.toHaveAccessibleDescription();
  });

  it('single keys off takes the hints away; Enter still works and stays', () => {
    setSingleKeys(false);
    show({answers: {onAnswer, keep: 'exclude'}});
    expect(names()).toEqual(['Keep Exclude↵', 'Maybe', 'Include']);
  });

  it('a record that takes no answer has only the line', () => {
    show({answers: undefined});
    expect(screen.queryByRole('button', {name: 'Exclude'})).toBeNull();
    expect(button('Look again')).toBeInTheDocument();
  });
});

describe('AnswerBar: the line', () => {
  const all = {
    notSaved: {record: 'Costa 2020', onRetry: () => {}},
    refusal: 'This article already has all its reviewers.',
    waits: 'Answer keys wait while Setup is open. Esc closes it.',
    saving: true,
  };
  const shown = () => ({
    notSaved: screen.queryByText('Not saved:') !== null,
    refusal: screen.queryByText(all.refusal) !== null,
    waits: screen.queryByText(all.waits) !== null,
    saving: screen.queryByText('Saving…') !== null,
    last: screen.queryByText('Barros 2022.') !== null,
  });
  const only = (key: string) => ({notSaved: false, refusal: false, waits: false, saving: false, last: false, [key]: true});

  it('Not saved wins over a refusal, a refusal over why the keys wait, that over Saving, Saving over the last record', () => {
    const {rerender} = render(<div />);
    const last = <LastRecord record="Barros 2022" answer="exclude" onLookAgain={() => {}} />;
    const at = (props: Partial<AnswerBarProps>) => {
      rerender(<AnswerBar {...props}>{last}</AnswerBar>);
      return shown();
    };
    expect(at(all)).toEqual(only('notSaved'));
    expect(at({...all, notSaved: undefined})).toEqual(only('refusal'));
    expect(at({waits: all.waits, saving: true})).toEqual(only('waits'));
    expect(at({saving: true})).toEqual(only('saving'));
    expect(at({})).toEqual(only('last'));
  });

  it('with reasons the line keeps its own row until there is room for one beside the answers', () => {
    const {rerender} = render(<AnswerBar><p>line</p></AnswerBar>);
    const row = () => screen.getByText('line').parentElement!.parentElement!;
    expect(row()).toHaveClass('@[50rem]/answerbar:flex-nowrap');
    rerender(<AnswerBar hasReasons><p>line</p></AnswerBar>);
    expect(row()).toHaveClass('@[64rem]/answerbar:flex-nowrap');
    expect(row().outerHTML).not.toContain('@[50rem]');
  });

  it('a long name is cut, Retry and Undo are not', () => {
    const {unmount} = show({}, LONG);
    expect(screen.getByText(`${LONG}.`)).toHaveClass('truncate');
    expect(button('Undo')).toHaveClass('shrink-0');
    unmount();

    show({notSaved: {record: LONG, onRetry: () => {}}});
    expect(screen.getByText(LONG)).toHaveClass('truncate');
    expect(button('Retry')).toHaveClass('shrink-0');
  });

  it('Not saved has Retry, its reason above the bar, and Open Setup where it is given', () => {
    const onRetry = vi.fn();
    const onOpenSetup = vi.fn();
    const reason = '12 articles already have extraction or quality data. A manager confirms the start in Who decides.';
    const {rerender} = render(<AnswerBar notSaved={{reason, onRetry, onOpenSetup}} />);
    expect(screen.getByText('Not saved.')).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    fireEvent.click(button('Retry'));
    fireEvent.click(button('Open Setup'));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onOpenSetup).toHaveBeenCalledOnce();

    // What the answer was given on changed: it has to be given again.
    rerender(<AnswerBar notSaved={{reason}} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('AnswerBar: Criteria and Note', () => {
  it('under 35rem there is a button named Criteria, where the caller gives one', () => {
    const onCriteria = vi.fn();
    const {rerender} = render(<AnswerBar onCriteria={onCriteria} />);
    expect(button('Criteria')).toHaveClass('@[35rem]/answerbar:hidden');
    fireEvent.click(button('Criteria'));
    expect(onCriteria).toHaveBeenCalledOnce();
    rerender(<AnswerBar />);
    expect(screen.queryByRole('button', {name: 'Criteria'})).toBeNull();
  });

  it('Note says whether its field is open', () => {
    const onToggle = vi.fn();
    const {rerender} = render(<AnswerBar note={{open: false, onToggle}} />);
    expect(button('Note')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button('Note'));
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<AnswerBar note={{open: true, onToggle}} />);
    expect(button('Note')).toHaveAttribute('aria-expanded', 'true');
  });
});
