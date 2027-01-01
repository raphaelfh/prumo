import {renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

// useDocumentLoader imports the pdf.js engine as its default.
import * as legacyPdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
vi.mock('pdfjs-dist', () => legacyPdfjs);

import {ViewerProvider} from '../core/context';
import {createViewerStore} from '../core/store';
import {createMockEngine} from '../engines/mock';

const {useDocumentLoader} = await import('../hooks/useDocumentLoader');

describe('useDocumentLoader', () => {
  it('knows page 1’s size by the time the document is ready', async () => {
    const store = createViewerStore();
    const sizesWhenReady: unknown[] = [];
    store.subscribe((state, prev) => {
      if (state.loadStatus === 'ready' && prev.loadStatus !== 'ready') sizesWhenReady.push(state.pageSizes[1]);
    });
    const engine = createMockEngine({numPages: 3, pageSize: {width: 500, height: 700}});
    const source = {kind: 'url' as const, url: 'mock.pdf'};
    const wrapper = ({children}: {children: ReactNode}) => <ViewerProvider store={store}>{children}</ViewerProvider>;

    renderHook(() => useDocumentLoader({source, engine}), {wrapper});

    await waitFor(() => expect(store.getState().loadStatus).toBe('ready'));
    expect(sizesWhenReady).toEqual([{width: 500, height: 700}]);
  });

  it('leaves nothing of the last document when the next article has no file', async () => {
    const store = createViewerStore();
    const engine = createMockEngine({numPages: 3, pageSize: {width: 500, height: 700}});
    const file = {kind: 'url' as const, url: 'mock.pdf'};
    const wrapper = ({children}: {children: ReactNode}) => <ViewerProvider store={store}>{children}</ViewerProvider>;
    const {rerender} = renderHook(({source}) => useDocumentLoader({source, engine}), {
      wrapper,
      initialProps: {source: file as typeof file | null},
    });
    await waitFor(() => expect(store.getState().loadStatus).toBe('ready'));

    rerender({source: null});
    expect(store.getState()).toMatchObject({source: null, document: null, numPages: 0, loadStatus: 'idle'});
  });

  it('destroys the document when getPage(1) fails after load', async () => {
    const store = createViewerStore();
    const engine = createMockEngine({numPages: 3, pageSize: {width: 500, height: 700}});
    const loaded = await engine.load({kind: 'url', url: 'mock.pdf'});
    const destroySpy = vi.spyOn(loaded, 'destroy');
    vi.spyOn(loaded, 'getPage').mockRejectedValue(new Error('boom'));
    const failingEngine = {load: vi.fn().mockResolvedValue(loaded)};
    const source = {kind: 'url' as const, url: 'mock.pdf'};
    const wrapper = ({children}: {children: ReactNode}) => <ViewerProvider store={store}>{children}</ViewerProvider>;

    renderHook(() => useDocumentLoader({source, engine: failingEngine}), {wrapper});

    await waitFor(() => expect(store.getState().loadStatus).toBe('error'));
    expect(destroySpy).toHaveBeenCalled();
  });

  it('logs what kind of failure it was, never the address of the file', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createViewerStore();
    const error = Object.assign(new Error('Unexpected response (403) for "https://files.test/a.pdf?token=secret"'), {
      name: 'ResponseException',
      status: 403,
    });
    const engine = {load: vi.fn().mockRejectedValue(error)};
    const source = {kind: 'url' as const, url: 'mock.pdf'};
    const wrapper = ({children}: {children: ReactNode}) => <ViewerProvider store={store}>{children}</ViewerProvider>;

    renderHook(() => useDocumentLoader({source, engine}), {wrapper});

    await waitFor(() => expect(store.getState().loadStatus).toBe('error'));
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0][1]).toEqual({name: 'ResponseException', status: 403});
    expect(JSON.stringify(logged.mock.calls)).not.toContain('secret');
    logged.mockRestore();
  });
});
