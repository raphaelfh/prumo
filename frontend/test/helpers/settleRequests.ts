import {QueryClient} from '@tanstack/react-query';
import {cleanup} from '@testing-library/react';
import {afterEach, beforeEach, vi, type MockInstance} from 'vitest';

const {mount} = QueryClient.prototype;

/**
 * Keeps every request inside the test that made it: call once at the top of a
 * test file.
 *
 * Unmounting can start a request (autosave writes what is unsaved, a query
 * refetches on focus), and a test can end while one is on its way. MSW answers
 * it with whatever handlers are registered when it arrives, so it would be
 * counted, or take an answer, in the next test. A test that holds an answer
 * back must release it before it ends.
 *
 * The queries and mutations of every client on screen are waited for too: one can be running before
 * its `fetch` is called.
 */
export function settleRequestsBetweenTests() {
  let fetchSpy: MockInstance<typeof fetch>;
  let mountSpy: MockInstance<QueryClient['mount']>;
  let clients: QueryClient[];
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    clients = [];
    mountSpy = vi.spyOn(QueryClient.prototype, 'mount').mockImplementation(function (this: QueryClient) {
      clients.push(this);
      mount.call(this);
    });
  });
  afterEach(async () => {
    cleanup();
    // The auth lookup before `fetch` is promises only, so one macrotask is past it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    while (clients.some((client) => client.isFetching() + client.isMutating() > 0)) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await Promise.allSettled(fetchSpy.mock.results.map((result) => result.value));
    fetchSpy.mockRestore();
    mountSpy.mockRestore();
  });
}
