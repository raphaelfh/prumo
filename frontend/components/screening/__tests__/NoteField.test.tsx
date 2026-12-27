import {render, screen} from '@testing-library/react';
import {expect, it} from 'vitest';

import {NoteField, useDecisionNoteForm} from '../DecisionNote';

function Harness() {
  return <NoteField form={useDecisionNoteForm('Adults only')} autoFocus />;
}

it('has the note it was given, and takes as much as the server does', () => {
  render(<Harness />);
  const note = screen.getByLabelText('Note (optional)');
  expect(note).toHaveFocus();
  expect(note).toHaveValue('Adults only');
  expect(note).toHaveAttribute('maxLength', '2000');
});
