import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, onTestFinished} from 'vitest';

import {useGoToField} from '@/hooks/protocol/useGoToField';
import {fieldId} from '@/lib/protocol/fields';

const wrapper = ({children}: {children: ReactNode}) => (
  <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>{children}</MemoryRouter>
);
const frame = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

describe('useGoToField', () => {
  it('waits some frames for a field that is not drawn yet', async () => {
    const {result} = renderHook(() => useGoToField(), {wrapper});
    const field = document.createElement('input');
    field.id = fieldId('protocol_metadata.publication_plans');
    onTestFinished(() => field.remove());
    act(() => result.current('protocol_metadata.publication_plans'));
    await frame();
    document.body.append(field);
    await frame();
    await frame();
    expect(field).toHaveFocus();
  });
});
