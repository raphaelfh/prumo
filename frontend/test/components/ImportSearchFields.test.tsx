import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {ImportSearchFields} from '@/components/search/ImportSearchFields';
import {emptySearchDraft, type SearchSource} from '@/lib/search/sources';

function Harness({source = null, disabled}: {source?: SearchSource | null; disabled?: boolean}) {
  const [draft, setDraft] = useState(emptySearchDraft(source));
  return <ImportSearchFields value={draft} onChange={setDraft} disabled={disabled}/>;
}

const source = () => screen.getByRole('combobox', {name: 'Where the references came from'});
const choose = async (name: string) => {
  await userEvent.click(source());
  await userEvent.click(await screen.findByRole('option', {name}));
};

afterEach(() => {
  vi.useRealTimers();
});

describe('ImportSearchFields', () => {
  it('starts at not recorded, the first option, with no other field', async () => {
    render(<Harness/>);

    expect(source()).toHaveTextContent('Several databases / not recorded');
    expect(screen.queryByLabelText('Date of the search')).toBeNull();
    expect(screen.queryByLabelText('Search text (optional)')).toBeNull();
    await userEvent.click(source());
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(10);
    expect(options[0]).toHaveTextContent('Several databases / not recorded');
    expect(options[9]).toHaveTextContent('Other');
  });

  it('a known source asks for the date and the search text', async () => {
    render(<Harness/>);
    await choose('Embase');

    expect(screen.getByLabelText('Date of the search')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Search text (optional)'), 'pain');
    expect(screen.getByLabelText('Search text (optional)')).toHaveValue('pain');
    expect(screen.queryByLabelText('Name of the source')).toBeNull();
    expect(screen.queryByRole('combobox', {name: 'Kind'})).toBeNull();

    await choose('Several databases / not recorded');
    expect(screen.queryByLabelText('Date of the search')).toBeNull();
  });

  it('keeps a search text that is too long and marks the field', async () => {
    render(<Harness source="embase"/>);
    const text = screen.getByLabelText('Search text (optional)');

    await userEvent.click(text);
    await userEvent.paste('a'.repeat(50_001));
    expect(text).toHaveValue('a'.repeat(50_001));
    expect(text).toHaveAttribute('aria-invalid', 'true');
    await userEvent.type(text, '{Backspace}');
    expect(text).toHaveAttribute('aria-invalid', 'false');
  });

  it('other also asks for the name and the kind', async () => {
    render(<Harness/>);
    await choose('Other');

    await userEvent.type(screen.getByLabelText('Name of the source'), 'PsycINFO');
    expect(screen.getByLabelText('Name of the source')).toHaveValue('PsycINFO');
    const kind = screen.getByRole('combobox', {name: 'Kind'});
    expect(kind).toHaveTextContent('Database');
    await userEvent.click(kind);
    await userEvent.click(await screen.findByRole('option', {name: 'Register'}));
    expect(kind).toHaveTextContent('Register');
  });

  it('takes no date after today', () => {
    vi.useFakeTimers({now: new Date(2026, 11, 23, 23, 30)});
    render(<Harness source="embase"/>);

    expect(screen.getByLabelText('Date of the search')).toHaveAttribute('max', '2026-12-23');
    expect(screen.getByLabelText('Date of the search')).toHaveValue('2026-12-23');
  });

  it('disables every field', () => {
    render(<Harness source="other" disabled/>);

    for (const field of [...screen.getAllByRole('combobox'), ...screen.getAllByRole('textbox'), screen.getByLabelText('Date of the search')]) {
      expect(field).toBeDisabled();
    }
  });
});
