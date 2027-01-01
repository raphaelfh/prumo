import { describe, expect, it } from 'vitest';
import { nextGap, type FormQuestion } from './nextGap';

const q = (instanceId: string, fieldId: string, gap: FormQuestion['gap'] = 'required'): FormQuestion =>
  ({ instanceId, fieldId, sectionId: 's', label: fieldId, place: instanceId, gap });
const form = [q('m1', 'a', null), q('m1', 'b'), q('m2', 'a'), q('m2', 'b', null)];

describe('nextGap', () => {
  it('starts at the top when the person has been nowhere', () => {
    expect(nextGap(form, null)).toBe(form[1]);
  });
  it('goes on into the next entry, whichever entry is on screen', () => {
    expect(nextGap(form, form[1])).toBe(form[2]);
  });
  it('goes round to the start', () => {
    expect(nextGap(form, form[3])).toBe(form[1]);
  });
  it('comes back to the question itself when it is the only gap', () => {
    const last = [q('m1', 'a', null), q('m1', 'b')];
    expect(nextGap(last, last[1])).toBe(last[1]);
  });
  it('is null when nothing is missing', () => {
    expect(nextGap([q('m1', 'a', null)], null)).toBeNull();
    expect(nextGap([], null)).toBeNull();
  });
  it('starts at the top when the question it came from left the form', () => {
    expect(nextGap(form, { instanceId: 'gone', fieldId: 'a' })).toBe(form[1]);
  });
  it('visits the optional gaps after every required one', () => {
    const mixed = [q('m1', 'a', 'optional'), q('m1', 'b'), q('m2', 'a', 'optional')];
    expect(nextGap(mixed, null)).toBe(mixed[1]);
    expect(nextGap(mixed, mixed[2])).toBe(mixed[1]);
    const answered = [mixed[0], q('m1', 'b', null), mixed[2]];
    expect(nextGap(answered, answered[1])).toBe(answered[2]);
    expect(nextGap(answered, answered[2])).toBe(answered[0]);
  });
  it('looks for something else when the caller says what', () => {
    expect(nextGap(form, null, (question) => question.instanceId === 'm2' && question.gap === null)).toBe(form[3]);
  });
});
