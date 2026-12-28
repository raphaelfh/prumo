import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/hooks/useFeedback', () => ({
  useFeedback: () => ({submitFeedback: vi.fn(), submitting: false, error: null}),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {AboutSection} from './AboutSection';
import {citation} from '@/lib/citation';

const DAY = new Date(2026, 11, 7, 12);

beforeEach(() => {
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(DAY);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AboutSection', () => {
  it.each([
    ['Vancouver', 'vancouver'],
    ['BibTeX', 'bibtex'],
    ['RIS', 'ris'],
  ] as const)('shows and copies the %s text', async (name, format) => {
    const user = userEvent.setup();
    const {container} = render(<AboutSection />);
    const picker = screen.getByRole('radiogroup', {name: 'Citation format'});

    await user.click(within(picker).getByRole('radio', {name}));
    const expected = citation(format, DAY);
    expect(container.textContent).toContain(expected);

    await user.click(screen.getByRole('button', {name: 'Copy citation'}));
    expect(await navigator.clipboard.readText()).toBe(expected);
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
    expect(screen.getByRole('button', {name: 'Copy citation'})).toHaveTextContent('Copied');
  });

  it('keeps a format chosen when its chip is pressed again', async () => {
    const user = userEvent.setup();
    render(<AboutSection />);

    await user.click(screen.getByRole('radio', {name: 'Vancouver'}));

    expect(screen.getByRole('radio', {name: 'Vancouver'})).toBeChecked();
  });

  it.each([
    [/open form.*report a problem/i, 'bug'],
    [/open form.*extraction template/i, 'suggestion'],
  ])('opens the form from %s', async (button, type) => {
    const user = userEvent.setup();
    render(<AboutSection />);

    await user.click(screen.getByRole('button', {name: button}));

    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector(`[role="radio"][value="${type}"]`)).toBeChecked();
  });

  it('starts each form on its own type', async () => {
    const user = userEvent.setup();
    render(<AboutSection />);

    await user.click(screen.getByRole('button', {name: /extraction template/i}));
    await user.click(screen.getByRole('button', {name: 'Cancel'}));
    await user.click(screen.getByRole('button', {name: /report a problem/i}));

    expect(screen.getByRole('dialog').querySelector('[value="bug"]')).toBeChecked();
  });

  it('gives focus back to the button that opened the form', async () => {
    const user = userEvent.setup();
    render(<AboutSection />);
    const button = screen.getByRole('button', {name: /extraction template/i});

    await user.click(button);
    await user.click(screen.getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(button).toHaveFocus());
  });

  it('links out safely and says a new tab opens', () => {
    render(<AboutSection />);
    const repo = 'https://github.com/raphaelfh/prumo';
    const links = screen.getAllByRole('link');

    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      repo,
      `${repo}/blob/main/.github/CONTRIBUTING.md`,
      `${repo}/discussions`,
      repo,
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link).toHaveAccessibleName(/opens in a new tab/);
    }
    expect(links[3]).toHaveAccessibleName(/^a star on GitHub/);
    // Inside muted text, colour alone would not mark it as a link.
    expect(links[3]).toHaveClass('underline');
  });

  it('reads as a page: one title, two sections, two lists', () => {
    render(<AboutSection />);
    const headings = (level: number) =>
      screen.getAllByRole('heading', {level}).map((heading) => heading.textContent);

    expect(headings(1)).toEqual(['About prumo']);
    expect(headings(2)).toEqual(['Cite prumo in your paper', 'Help prumo improve']);
    expect(headings(3)).toEqual(['Here, without a GitHub account', 'On GitHub, with an account']);
    expect(screen.getAllByRole('list')).toHaveLength(2);
  });

  it('warns that GitHub is public before any GitHub action of the list', () => {
    render(<AboutSection />);
    const warning = screen.getByText('GitHub is public.').parentElement!;
    const guide = screen.getByRole('link', {name: /Read the guide/});

    expect(warning).toHaveTextContent(
      'GitHub is public. Never post patient data, article text or unpublished results there.',
    );
    expect(warning.compareDocumentPosition(guide)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('names each action after what it does', () => {
    render(<AboutSection />);

    for (const name of [
      'Copy citation',
      'Open form: Report a problem or idea',
      'Open form: Suggest an extraction template',
    ]) {
      expect(screen.getByRole('button', {name})).toBeInTheDocument();
    }
    for (const name of [
      'View the code, opens in a new tab',
      'Read the guide, opens in a new tab',
      'Discussions, opens in a new tab',
      'a star on GitHub, opens in a new tab',
    ]) {
      expect(screen.getByRole('link', {name})).toBeInTheDocument();
    }
  });
});
