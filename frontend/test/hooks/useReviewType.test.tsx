import {renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';

const read = vi.hoisted(() => ({current: {} as {data?: unknown; isError?: boolean}}));
vi.mock('@/hooks/protocol/useProtocolDocument', () => ({useProtocolRead: () => read.current}));

import {useReviewType} from '@/hooks/protocol/useReviewType';

const typeOf = (state: {data?: unknown; isError?: boolean}) => {
  read.current = state;
  return renderHook(() => useReviewType('p1')).result.current;
};

describe('useReviewType', () => {
  it('is the type somebody chose', () => {
    expect(typeOf({data: protocolReadWith({review_type: 'diagnostic'})})).toBe('diagnostic');
  });
  it('is null for a stored type nobody chose, and when the read failed', () => {
    const unchosen = protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false});
    expect(typeOf({data: unchosen})).toBeNull();
    expect(typeOf({isError: true})).toBeNull();
  });
  it('is undefined while it is read', () => {
    expect(typeOf({isError: false})).toBeUndefined();
  });
});
