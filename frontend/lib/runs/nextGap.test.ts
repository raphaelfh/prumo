import { describe, expect, it } from 'vitest';
import { nextGap, type FormQuestion } from './nextGap';

const q = (instanceId: string, fieldId: string, pending = true): FormQuestion =>
  ({ instanceId, fieldId, sectionId: 's', label: fieldId, place: instanceId, pending });
const form = [q('m1', 'a', false), q('m1', 'b'), q('m2', 'a'), q('m2', 'b', false)];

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
    const last = [q('m1', 'a', false), q('m1', 'b')];
    expect(nextGap(last, last[1])).toBe(last[1]);
  });
  it('is null when nothing is missing', () => {
    expect(nextGap([q('m1', 'a', false)], null)).toBeNull();
    expect(nextGap([], null)).toBeNull();
  });
  it('starts at the top when the question it came from left the form', () => {
    expect(nextGap(form, { instanceId: 'gone', fieldId: 'a' })).toBe(form[1]);
  });
  it('looks for something else when the caller says what', () => {
    expect(nextGap(form, null, (question) => question.instanceId === 'm2' && !question.pending)).toBe(form[3]);
  });
});
