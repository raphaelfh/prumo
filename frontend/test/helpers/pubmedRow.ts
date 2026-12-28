/** PubMed's row of Sources: what its tests press and count. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {http, HttpResponse} from 'msw';

import type {SearchStarted} from '@/services/searchService';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {RUN_URL, searchStarted} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

export const QUERY = '"heart failure"[mh] AND readmission[tiab]';
export const RUN = 'Run and import 812 records';

type Read = Parameters<typeof protocolQueryRead>[0];

/** A protocol that holds version 4 of a strategy of this project, and names PubMed. */
export function protocolHolding(over: Read = {}) {
  const protocol = createProtocolServer();
  protocol.query.read = protocolQueryRead({
    origin: 'saved',
    protocol_text: `PubMed strategy:\n${QUERY}`,
    query_text: QUERY,
    strategy_version: 4,
    saved_at: '2026-12-20T12:00:00Z',
    databases: ['PubMed'],
    ...over,
  });
  return protocol;
}

/** The run route: `bodies` of what was sent; `answer` decides what is said, `hold` keeps it back. */
export function serveRuns(answer: () => SearchStarted | Response = () => searchStarted({count: 812})) {
  let gate: Promise<void> | null = null;
  const runs = {
    bodies: [] as unknown[],
    answer,
    hold(): () => void {
      let open = () => {};
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
  };
  server.use(
    http.post(RUN_URL, async ({request}) => {
      runs.bodies.push(await request.json());
      await gate;
      const said = runs.answer();
      return said instanceof Response ? said : HttpResponse.json({ok: true, data: said}, {status: 202});
    }),
  );
  return runs;
}

/** The item of PubMed in the list of databases. */
export async function pubmedRow(): Promise<HTMLElement> {
  const region = await screen.findByRole('region', {name: 'Databases'});
  return waitFor(() => {
    const items = [...within(region).getAllByRole('list')[0].children] as HTMLElement[];
    const row = items.find((item) => within(item).queryAllByText('PubMed').length > 0);
    if (!row) throw new Error('PubMed has no row');
    return row;
  });
}
export const inPubmed = async () => within(await pubmedRow());

/** The row's Run, once it can be pressed. */
export async function runReady(name: string | RegExp = RUN): Promise<HTMLElement> {
  const row = await inPubmed();
  const run = await row.findByRole('button', {name});
  await waitFor(() => {
    if (run.getAttribute('aria-disabled') !== 'false') throw new Error('Run is off');
  });
  return run;
}

/** Whatever a late answer could still do has been done. */
export const settle = (ms = 60) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
