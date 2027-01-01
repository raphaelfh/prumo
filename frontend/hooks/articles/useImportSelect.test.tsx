/** Which dialog an import choice opens; Zotero that is not configured goes to its settings instead. */
import {act, renderHook, screen} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {useImportSelect} from '@/hooks/articles/useImportSelect';

const zotero = vi.hoisted(() => ({data: {id: 'z1'} as {id: string} | null | undefined}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => zotero}));

function Where() {
  const location = useLocation();
  return (
    <div data-testid="where">
      {location.pathname}{location.search} {JSON.stringify(location.state)}
    </div>
  );
}

function wrapper({children}: {children: ReactNode}) {
  return (
    <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
      {children}
      <Where/>
    </MemoryRouter>
  );
}

beforeEach(() => {
  zotero.data = {id: 'z1'};
});

describe('useImportSelect', () => {
  it.each(['pubmed', 'ris', 'zotero'] as const)('opens the %s dialog when it can', (method) => {
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current(method));

    expect(onOpenImport).toHaveBeenCalledWith(method);
    expect(screen.getByTestId('where')).toHaveTextContent('/projects/p1?tab=overview');
  });

  it('routes Zotero to the integrations settings when it is not configured', () => {
    zotero.data = null;
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current('zotero'));

    expect(onOpenImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/settings?tab=integrations {"returnTo":"/projects/p1?tab=overview","toDo":"zoteroImport"}',
    );
  });

  it('opens the dialog while the settings are not read, or could not be', () => {
    zotero.data = undefined;
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current('zotero'));

    expect(onOpenImport).toHaveBeenCalledWith('zotero');
  });

  it('still opens PubMed and RIS when Zotero is not configured', () => {
    zotero.data = null;
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current('ris'));

    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });
});
