/** The criteria of a full text, numbered, and the question they become. */
import {fireEvent, render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {QuestionHeading, ReasonQuestion, type ReasonQuestionProps} from '../ReasonQuestion';

const CRITERIA = {inclusion: ['Adults', 'Heart failure'], exclusion: ['Animal study']};
const REASONS = ['Not met: Adults', 'Not met: Heart failure', 'Animal study', 'Other'];
const SEVEN = [
  'Wrong population',
  'Wrong intervention or exposure',
  'Wrong comparator',
  'Wrong outcome',
  'Wrong study design',
  'Wrong publication type',
  'Other',
];
const onPick = vi.fn();
/** With the one heading over it, as the panel and the list above the bar have it. */
const ui = (props: Partial<ReasonQuestionProps> = {}) => (
  <>
    {props.asked ? <QuestionHeading id="q" criteria={props.criteria ?? CRITERIA} /> : <h2>Criteria</h2>}
    <ReasonQuestion criteria={CRITERIA} reasons={REASONS} asked={false} headingId="q" onPick={onPick} {...props} />
  </>
);
/** What the eye reads: every heading and row in order. */
const seen = () =>
  [...document.querySelectorAll('h2, h3, li')].map((one) => {
    const copy = one.cloneNode(true) as Element;
    copy.querySelectorAll('.sr-only').forEach((silent) => silent.remove());
    return copy.textContent.replace(/\s+/g, ' ').trim();
  });

describe('ReasonQuestion', () => {
  it('the numbers and rows are the same before and after E; only the heading and the buttons change', () => {
    const {rerender} = render(ui());
    const rows = ['Include if', '1 Adults', '2 Heart failure', 'Exclude if', '3 Animal study', '4 Other'];
    expect(seen()).toEqual(['Criteria', ...rows]);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(ui({asked: true}));
    expect(seen()).toEqual(['Which criterion rules it out?', ...rows]);
    expect(screen.getAllByRole('button')).toHaveLength(4);
  });

  it('without exclusion criteria the seven show before E, under the inclusion criteria as plain lines', () => {
    const criteria = {inclusion: ['Adults'], exclusion: []};
    const {rerender} = render(ui({criteria, reasons: SEVEN}));
    const rows = ['Include if', 'Adults', 'Reasons to exclude', ...SEVEN.map((reason, at) => `${at + 1} ${reason}`)];
    expect(seen()).toEqual(['Criteria', ...rows]);
    rerender(ui({criteria, reasons: SEVEN, asked: true}));
    expect(seen()).toEqual(['What is the main reason?', ...rows]);
    expect(screen.getAllByRole('button')).toHaveLength(7);
  });

  it('a "Not met" row shows the criterion, is named whole, and sends the text of the server', () => {
    render(ui({asked: true}));
    fireEvent.click(screen.getByRole('button', {name: '1 Not met: Adults'}));
    expect(onPick).toHaveBeenLastCalledWith('Not met: Adults');
  });

  it('an inclusion criterion that is not in the reasons is a plain line', () => {
    render(ui({reasons: ['Animal study'], asked: true}));
    expect(seen().slice(1)).toEqual(['Include if', 'Adults', 'Heart failure', 'Exclude if', '1 Animal study']);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('a criterion whose reason was cut to the limit of an answer is not listed twice', () => {
    const long = 'a'.repeat(1200);
    render(ui({criteria: {inclusion: [long], exclusion: ['Animal study']}, reasons: [`Not met: ${long}`.slice(0, 1000), 'Animal study', 'Other']}));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('a reason that left the protocol comes last, with the next number', () => {
    render(ui({asked: true, given: [{reason: 'Wrong dose', by: 'Current reason'}]}));
    expect(seen().slice(-2)).toEqual(['No longer in the protocol', '5 Wrong dose Current reason']);
    fireEvent.click(screen.getByRole('button', {name: /Wrong dose/}));
    expect(onPick).toHaveBeenLastCalledWith('Wrong dose');
  });

  it('is a named group of buttons that takes the focus, and marks what was given in words', () => {
    const {rerender} = render(ui());
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.body).toHaveFocus();
    const given = [
      {reason: 'Animal study', by: 'You'},
      {reason: 'Other', by: 'Ana'},
      {reason: 'Other', by: 'Rui'},
    ];
    rerender(ui({asked: true, given}));
    const group = screen.getByRole('group', {name: 'Which criterion rules it out?'});
    expect(screen.getByRole('heading', {level: 2})).toHaveFocus();
    expect(within(group).getByRole('button', {name: '3 Animal study You'})).toBeInTheDocument();
    expect(within(group).getByRole('button', {name: '4 Other Ana, Rui'})).toBeInTheDocument();
    // On a line of its own, so that the reason has the whole width.
    expect(within(group).getByText('Ana, Rui')).toHaveClass('block');
  });

  it('a held Enter on a row is one press', () => {
    render(ui({asked: true}));
    const row = screen.getByRole('button', {name: '4 Other'});
    expect(fireEvent.keyDown(row, {key: 'Enter', repeat: true})).toBe(false);
  });
});
