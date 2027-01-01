import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {singleKeysOn} from '@/lib/singleKeys';
import {KeysView} from '../KeysView';

const rows = () =>
  // The badge is silent: a screen reader hears the text beside it.
  screen
    .getAllByRole('term')
    .map((term) => `${term.textContent}: ${term.nextElementSibling?.querySelector('.sr-only')?.textContent}`);

describe('KeysView', () => {
  it('lists every key of the reading screen, and none that it does not have', () => {
    render(<KeysView phase="title_abstract" />);
    expect(rows()).toEqual([
      'Exclude: E',
      'Maybe: M',
      'Include: I',
      'Undo: U',
      'Look again at the last article: B',
      'Next article, no answer: J',
      'Previous article, no answer: K',
      'Find the words of a criterion: 1 to 9',
      'Show or hide the lines under key terms: H',
      'Key terms: W',
      'Search the list: /',
      'Check or uncheck a row of the list: Space',
      'The main button: Enter',
      'Leave this view, then go back: Esc',
      'Show the keys: ?',
    ]);
  });

  it('at full text lists its own keys, those of the question and of the PDF', () => {
    render(<KeysView phase="full_text" />);
    expect(rows()).toEqual([
      'Exclude, then its reason: E',
      'The reason, while it is asked: 1 to 9',
      'Not retrieved, without a PDF: N',
      'Include: I',
      'Undo: U',
      'Look again at the last article: B',
      'Skip to the next article: J',
      'Previous article, no answer: K',
      'Show or hide the lines under key terms: H',
      'Key terms: W',
      'Scroll the text: Space, Shift+Space, Page Up, Page Down, Up, Down, Home, End',
      'Turn the page, with the pointer over the PDF: R',
      'Search the PDF: Ctrl+F',
      'Search the list: /',
      'Check or uncheck a row of the list: Space',
      'The main button: Enter',
      'Close the question or this view, then go back: Esc',
      'Show the keys: ?',
    ]);
  });

  it('turns single keys off and on, at once and in this browser', async () => {
    render(<KeysView phase="title_abstract" />);
    const single = screen.getByRole('switch', {name: 'Single-key shortcuts'});
    expect(single).toBeChecked();
    expect(single).toHaveAccessibleDescription('Off, only Enter, Space, Esc, the arrows and keys with ⌘ or Ctrl work. Saved in this browser.');

    await userEvent.click(single);
    expect(single).not.toBeChecked();
    expect(singleKeysOn()).toBe(false);
    expect(localStorage.getItem('prumo:single-keys')).toBe('off');
    expect(rows()).toEqual([
      'Check or uncheck a row of the list: Space',
      'The main button: Enter',
      'Leave this view, then go back: Esc',
    ]);

    await userEvent.click(single);
    expect(singleKeysOn()).toBe(true);
    expect(rows()).toHaveLength(15);
  });
});
