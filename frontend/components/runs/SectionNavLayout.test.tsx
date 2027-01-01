import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key }));
// jsdom has no width.
vi.mock('@/hooks/shared/useContainerNarrow', () => ({ useContainerNarrow: vi.fn(() => false) }));

import { SectionNavLayout, type SectionNavHandle } from './SectionNavLayout';
import { questionRowId } from '@/lib/runs/questionRow';
import type { FormQuestion } from '@/lib/runs/nextGap';
import { RunEditabilityProvider } from './RunEditabilityContext';
import { useSectionOpen } from './SectionOpenContext';
import { useContainerNarrow } from '@/hooks/shared/useContainerNarrow';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { SectionNavItem } from '@/lib/extraction/sectionRegistry';
import { progressOf } from '@/test/helpers/formProgress';

const items: SectionNavItem[] = [
  { id: 's1', label: 'Source of data', progress: progressOf(1, 2), state: 'in_progress', level: 0 },
];

const question = (sectionId: string, fieldId: string, gap: FormQuestion['gap'] = 'required'): FormQuestion => ({
  instanceId: 'i', fieldId, sectionId, label: fieldId, place: sectionId, gap,
});
const rowId = (fieldId: string) => questionRowId({ instanceId: 'i', fieldId });

function Layout() {
  return (
    <SectionNavLayout items={items} activeId="s1" onSelect={vi.fn()} questions={[question('s1', 'answered', null), question('s1', 'pending')]}>
      <div id={rowId('pending')} tabIndex={-1} data-field-row>
        <input aria-label="pending" />
      </div>
      <input aria-label="answered" />
    </SectionNavLayout>
  );
}

/** A section accordion in miniature: closed by default, rows mounted only while open. */
function Section({ id }: { id: string }) {
  const [open] = useSectionOpen(id, false);
  return (
    <div data-section-id={id}>
      {open && (
        <div id={rowId(id)} tabIndex={-1} data-field-row>
          <input aria-label={`${id} field`} />
        </div>
      )}
    </div>
  );
}

const rail = () => screen.queryByRole('navigation', { name: 'sectionNavAria' });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

describe('SectionNavLayout', () => {
  it('shows the section rail by default, with a toggle that says it collapses it', () => {
    render(<Layout />);
    expect(rail()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sectionNavHide' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('collapses to a left-aligned dot strip and remembers the choice', async () => {
    const { unmount } = render(<Layout />);
    await userEvent.click(screen.getByRole('button', { name: 'sectionNavHide' }));
    expect(rail()).toBeInTheDocument();
    expect(screen.queryByText('Source of data')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Source of data 1/2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sectionNavShow' })).toHaveAttribute('aria-expanded', 'false');

    unmount();
    render(<Layout />);
    expect(screen.queryByText('Source of data')).not.toBeInTheDocument();
    expect(rail()).toBeInTheDocument();
  });

  it('the collapsed strip is the compact w-8 rail', async () => {
    render(<Layout />);
    const strip = () => rail()?.parentElement;
    expect(strip()).toHaveClass('w-[184px]');
    expect(strip()).not.toHaveClass('w-8');
    await userEvent.click(screen.getByRole('button', { name: 'sectionNavHide' }));
    expect(strip()).toHaveClass('w-8');
    expect(strip()).not.toHaveClass('w-[184px]');
  });

  it('mod+\\ toggles the rail between labels and dots', async () => {
    render(<Layout />);
    await userEvent.keyboard('{Control>}\\{/Control}');
    expect(screen.queryByText('Source of data')).not.toBeInTheDocument();
    expect(rail()).toBeInTheDocument();
    await userEvent.keyboard('{Control>}\\{/Control}');
    expect(screen.getByText('Source of data')).toBeInTheDocument();
  });

  it('mod+Enter jumps to the next required field, even from inside a field', async () => {
    render(<Layout />);
    screen.getByLabelText('answered').focus();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.getByLabelText('pending')).toHaveFocus());
  });

  it('mod+Enter on a focused select moves to the next required field without opening it', async () => {
    render(
      <SectionNavLayout items={items} activeId="s1" onSelect={vi.fn()} questions={[question('s1', 'judgment'), question('s1', 'pending')]}>
        <div id={rowId('judgment')} tabIndex={-1} data-field-row>
          <Select>
            <SelectTrigger aria-label="judgment">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="low">Low</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div id={rowId('pending')} tabIndex={-1} data-field-row>
          <input aria-label="pending" />
        </div>
      </SectionNavLayout>,
    );
    const judgment = screen.getByRole('combobox', { name: 'judgment' });
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(judgment).toHaveFocus();

    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.getByLabelText('pending')).toHaveFocus();
    expect(judgment).toHaveAttribute('aria-expanded', 'false');
  });

  it('mod+Enter does nothing on a read-only run', async () => {
    render(
      <RunEditabilityProvider stage="finalized">
        <Layout />
      </RunEditabilityProvider>,
    );
    screen.getByLabelText('answered').focus();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.getByLabelText('answered')).toHaveFocus();
  });
});

describe('SectionNavLayout — section open state', () => {
  const sections: SectionNavItem[] = [
    { id: 'done', label: 'Complete section', progress: progressOf(1, 1), state: 'complete', level: 0 },
    { id: 'todo', label: 'Pending section', progress: progressOf(0, 2), state: 'empty', level: 0 },
  ];
  const sectionQuestions = [question('done', 'done', null), question('todo', 'todo')];

  it('mod+Enter opens the next closed section that still needs answers, leaving complete ones closed', async () => {
    render(
      <SectionNavLayout items={sections} questions={sectionQuestions} activeId={null} onSelect={vi.fn()}>
        <Section id="done" />
        <Section id="todo" />
      </SectionNavLayout>,
    );
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.getByLabelText('todo field')).toHaveFocus();
    expect(screen.queryByLabelText('done field')).not.toBeInTheDocument();
  });

  it('picking a section in the rail opens it', async () => {
    const onSelect = vi.fn();
    render(
      <SectionNavLayout items={sections} questions={sectionQuestions} activeId={null} onSelect={onSelect}>
        <Section id="done" />
      </SectionNavLayout>,
    );
    await userEvent.click(screen.getByRole('button', { name: /Complete section/ }));
    expect(onSelect).toHaveBeenCalledWith('done');
    expect(screen.getByLabelText('done field')).toBeInTheDocument();
  });

  it('revealSection opens a closed section and selects it, for a caller outside the layout', () => {
    const onSelect = vi.fn();
    const nav = createRef<SectionNavHandle>();
    render(
      <SectionNavLayout ref={nav} items={sections} questions={sectionQuestions} activeId={null} onSelect={onSelect}>
        <Section id="todo" />
      </SectionNavLayout>,
    );
    expect(screen.queryByLabelText('todo field')).not.toBeInTheDocument();
    expect(nav.current).not.toBeNull();

    act(() => nav.current?.revealSection('todo'));

    expect(onSelect).toHaveBeenCalledWith('todo');
    expect(screen.getByLabelText('todo field')).toBeInTheDocument();
  });

  it('a mod+Enter jump calls onActivate with the section it lands in', async () => {
    const onActivate = vi.fn();
    render(
      <SectionNavLayout items={sections} questions={sectionQuestions} activeId={null} onSelect={vi.fn()} onActivate={onActivate}>
        <Section id="done" />
        <Section id="todo" />
      </SectionNavLayout>,
    );
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.getByLabelText('todo field')).toHaveFocus();
    expect(onActivate).toHaveBeenCalledWith('todo');
    expect(onActivate).not.toHaveBeenCalledWith('done');
  });
});

describe('SectionNavLayout, going to the next gap', () => {
  it('shows the question before it lands on it, and names it for the caller', () => {
    const nav = createRef<SectionNavHandle>();
    const onShowQuestion = vi.fn();
    const hidden = question('s1', 'pending');
    const { rerender } = render(<div />);
    const ui = (shown: boolean) => (
      <SectionNavLayout ref={nav} items={items} activeId="s1" onSelect={vi.fn()} questions={[hidden]} onShowQuestion={onShowQuestion}>
        {shown && <div id={rowId('pending')} tabIndex={-1} data-field-row><input aria-label="pending" /></div>}
      </SectionNavLayout>
    );
    rerender(ui(false));
    // The caller puts the entry of the question on screen.
    onShowQuestion.mockImplementation(() => rerender(ui(true)));
    let gap: unknown;
    act(() => { gap = nav.current?.goToNextGap(); });
    expect(onShowQuestion).toHaveBeenCalledWith(hidden);
    expect(gap).toEqual(hidden);
  });

  it('goes on from the question last worked on, even when a button took the focus', () => {
    const nav = createRef<SectionNavHandle>();
    render(
      <SectionNavLayout ref={nav} items={items} activeId="s1" onSelect={vi.fn()} questions={['a', 'b', 'c'].map((id) => question('s1', id))}>
        {['a', 'b', 'c'].map((id) => <div key={id} id={rowId(id)} tabIndex={-1} data-field-row><input aria-label={id} /></div>)}
      </SectionNavLayout>,
    );
    act(() => screen.getByLabelText('b').focus());
    act(() => screen.getByRole('button', { name: 'sectionNavHide' }).focus());
    act(() => { nav.current?.goToNextGap(); });
    expect(screen.getByLabelText('c')).toHaveFocus();
    act(() => { nav.current?.goToNextGap(); });
    expect(screen.getByLabelText('a')).toHaveFocus();
  });

  it('goes to the first of the named questions in the form, wherever the person was', () => {
    const nav = createRef<SectionNavHandle>();
    const ids = ['a', 'b', 'c'];
    render(
      <SectionNavLayout ref={nav} items={items} activeId="s1" onSelect={vi.fn()} questions={ids.map((id) => question('s1', id))}>
        {ids.map((id) => <div key={id} id={rowId(id)} tabIndex={-1} data-field-row><input aria-label={id} /></div>)}
      </SectionNavLayout>,
    );
    act(() => screen.getByLabelText('b').focus());
    act(() => nav.current?.goToFirst([question('s1', 'c'), question('s1', 'b')]));
    expect(screen.getByLabelText('b')).toHaveFocus();
  });

  it('answers null when nothing is missing', () => {
    const nav = createRef<SectionNavHandle>();
    render(
      <SectionNavLayout ref={nav} items={items} activeId="s1" onSelect={vi.fn()} questions={[question('s1', 'a', null)]}>
        <input aria-label="a" />
      </SectionNavLayout>,
    );
    expect(nav.current?.goToNextGap()).toBeNull();
  });
});

describe('SectionNavLayout on a narrow form', () => {
  beforeEach(() => vi.mocked(useContainerNarrow).mockReturnValue(true));
  afterEach(() => vi.mocked(useContainerNarrow).mockReturnValue(false));

  it('starts as the strip, whatever was remembered on a wide one', () => {
    render(<Layout />);
    expect(screen.queryByText('Source of data')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sectionNavShow' })).toBeInTheDocument();
  });

  it('opens over the form for one pick, then closes and remembers nothing', async () => {
    const { unmount } = render(<Layout />);
    await userEvent.click(screen.getByRole('button', { name: 'sectionNavShow' }));
    expect(rail()?.parentElement).toHaveClass('absolute');
    await userEvent.click(screen.getByText('Source of data'));
    expect(screen.queryByText('Source of data')).not.toBeInTheDocument();
    unmount();
    vi.mocked(useContainerNarrow).mockReturnValue(false);
    render(<Layout />);
    expect(screen.getByText('Source of data')).toBeInTheDocument();
  });
});
