import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {vi} from 'vitest';

import {useProtocolDocument} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {isDirty, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';

import {server} from '../mocks/server';

export const TITLE = 'review_title';
export const COND = 'condition_studied';
export const FUNDING = 'protocol_metadata.funding';
export const ROUTE = '*/api/v1/projects/p1/protocol';

export function setup(
  initial: Parameters<typeof createProtocolServer>[0] = {},
  options: Parameters<typeof createProtocolServer>[2] = {},
) {
  const fake = createProtocolServer(initial, 'p1', options);
  server.use(...fake.handlers);
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const first = fake.read();
  queryClient.setQueryData(protocolKeys.document('p1'), first);
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      const doc = useProtocolDocument('p1', first);
      return {
        doc,
        title: useProtocolField<string>(doc, TITLE),
        cond: useProtocolField<string>(doc, COND),
        funding: useProtocolField<string>(doc, FUNDING),
        keywords: useProtocolField<string[]>(doc, 'review_keywords'),
        dirty: useProtocolFact(doc, isDirty),
        clashKeys: useProtocolFact(doc, openClashKeys),
      };
    },
    {wrapper},
  );
  return {fake, queryClient, invalidate, ...hook};
}

export type Hook = ReturnType<typeof setup>;
export const type = (h: Hook, field: 'title' | 'cond' | 'funding', text: string) =>
  act(() => h.result.current[field].setValue(text));
