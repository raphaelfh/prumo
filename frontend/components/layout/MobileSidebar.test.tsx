/** The phone drawer says what is left as the sidebar does: registration in its own words. */
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

import {useProtocolOutline} from '@/stores/protocolOutline';
import {MobileSidebar} from './MobileSidebar';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
// The footer pulls in the authed user menu; not under test here.
vi.mock('./SidebarFooter', () => ({SidebarFooter: () => null}));

describe('MobileSidebar', () => {
  it('counts registration apart from what is left of the protocol', () => {
    useProtocolOutline.setState({active: 'question', left: {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 7}});
    onTestFinished(() => useProtocolOutline.setState({active: null, left: null}));
    render(
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <MobileSidebar open onOpenChange={() => undefined} projectId="p1" activeTab="protocol" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', {name: /^sectionRegistration,\s*toRegister/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^sectionMethods,\s*outlineLeft/})).toBeInTheDocument();
  });
});
