/**
 * The Kind select of `other` takes the focus of a refused submit. The screen cannot
 * clear it, so both forms are mounted with a value that has no kind.
 */
import {zodResolver} from '@hookform/resolvers/zod';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useForm} from 'react-hook-form';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {CorrectSearchDialog} from '@/components/search/CorrectSearchDialog';
import {LogSearchPanel} from '@/components/search/LogSearchPanel';
import {emptyLogValues, logSearchSchema, type LogSearchForm} from '@/lib/search/searchForm';
import {searchRow} from '@/test/helpers/searchHarness';

const noop = () => {};
const kindSelect = () => screen.getByRole('combobox', {name: 'Kind'});
const mount = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

function Log() {
  const form = useForm<LogSearchForm>({
    resolver: zodResolver(logSearchSchema),
    shouldFocusError: false,
    defaultValues: {
      ...emptyLogValues(),
      source: 'other',
      name: 'PsycINFO',
      kind: '' as never,
      query: 'asthma',
      outcome: 'zero',
    },
  });
  return (
    <LogSearchPanel
      projectId="p1"
      form={form}
      saved={null}
      savedRow={undefined}
      lost={null}
      onLogged={noop}
      onAddFile={noop}
      onPaste={noop}
      onSearchRegister={noop}
      onClose={noop}
    />
  );
}

describe('a refused kind takes the focus', () => {
  it('in the log panel', async () => {
    mount(<Log />);
    await userEvent.click(screen.getByRole('button', {name: 'Log the search'}));
    await waitFor(() => expect(kindSelect()).toHaveFocus());
  });

  it('in the correction dialog', async () => {
    const row = searchRow({source: 'other', source_label: 'PsycINFO', kind: '' as never, can_change: true});
    mount(<CorrectSearchDialog projectId="p1" row={row} open onClose={noop} onCloseAutoFocus={noop} onWithdraw={noop} />);
    await userEvent.type(screen.getByRole('textbox', {name: 'Platform (optional)'}), 'Ovid');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(kindSelect()).toHaveFocus());
  });
});
