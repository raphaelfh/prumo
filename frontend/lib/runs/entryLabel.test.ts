import { describe, expect, it } from 'vitest';

import { entryLabel } from './entryLabel';

describe('entryLabel', () => {
  it('names the entry of a repeating section', () => {
    expect(entryLabel({ label: 'Prediction Models' }, { label: 'Model 2' })).toBe('Prediction Models · Model 2');
  });

  it('says the section once when its only entry carries the same name', () => {
    expect(entryLabel({ label: 'Participants' }, { label: 'Participants' })).toBe('Participants');
    expect(entryLabel({ name: 'participants' }, { label: null })).toBe('participants');
  });
});
