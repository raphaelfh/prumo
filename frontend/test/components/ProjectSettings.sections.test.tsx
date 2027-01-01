import {useState} from 'react';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
const hookState = vi.hoisted(() => ({
  staleFields: [] as string[],
  loadLatest: vi.fn(),
  keepMine: vi.fn(),
  isManager: true,
  role: 'manager',
  loading: false,
}));
vi.mock('@/hooks/useProjectSettings', () => ({
  useProjectSettings: () => {
    const [dirty, setDirty] = useState(false);
    return {
      project: hookState.loading ? null : {id: 'p1', name: 'P'},
      loading: hookState.loading,
      hasUnsavedChanges: dirty,
      updateProject: () => setDirty(true),
      saveProject: vi.fn(),
      loadProject: vi.fn(),
      staleFields: hookState.staleFields,
      loadLatest: hookState.loadLatest,
      keepMine: hookState.keepMine,
    };
  },
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({isManager: hookState.isManager, role: hookState.role}),
}));
vi.mock('@/components/project/settings/BasicInfoSection', () => ({
  BasicInfoSection: ({onChange, disabled}: {onChange: (patch: object) => void; disabled?: boolean}) => (
    <button type="button" data-testid="section-basic" data-disabled={String(Boolean(disabled))} onClick={() => onChange({name: 'edited'})}>
      edit
    </button>
  ),
}));
vi.mock('@/components/project/settings/AiEngineSection', () => ({
  AiEngineSection: () => <div data-testid="section-ai-engine" />,
}));
vi.mock('@/components/project/settings/TeamMembersSection', () => ({
  TeamMembersSection: () => <div data-testid="section-team" />,
}));
vi.mock('@/components/project/settings/ReviewConsensusSection', () => ({
  ReviewConsensusSection: () => <div data-testid="section-consensus" />,
}));
vi.mock('@/components/project/settings/AdvancedSettingsSection', () => ({
  AdvancedSettingsSection: () => <div data-testid="section-advanced" />,
}));

import {ProjectSettings} from '@/components/project/ProjectSettings';

import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';

function TopbarSlot() {
  return <div data-testid="topbar-slot">{useHeaderActions()}</div>;
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="search">{location.search}</output>;
}

function renderAt(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/projects/p1${search}`]}>
      <HeaderActionsProvider>
        <TopbarSlot />
        <ProjectSettings projectId="p1" />
      </HeaderActionsProvider>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  hookState.staleFields = [];
  hookState.isManager = true;
  hookState.role = 'manager';
});

describe('ProjectSettings sections', () => {
  it('has no AI engine for a viewer, who starts no run: its address opens the first section', () => {
    Object.assign(hookState, {role: 'viewer', isManager: false});
    renderAt('?tab=settings&section=ai-engine');
    expect(screen.queryByTestId('section-ai-engine')).toBeNull();
    expect(screen.queryByText('tabAiEngine')).toBeNull();
    expect(screen.getByTestId('section-basic')).toBeInTheDocument();
  });

  it('renders the section named in the URL and omits protocol tabs', () => {
    renderAt('?tab=settings&section=ai-engine');
    expect(screen.getByTestId('section-ai-engine')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'tabReview'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'tabReviewQuestion'})).toBeNull();
  });

  it('falls back to basic for a missing or unknown section', () => {
    renderAt('?tab=settings&section=nope');
    expect(screen.getByTestId('section-basic')).toBeInTheDocument();
  });

  it('writes the section on a rail click and keeps the other params', async () => {
    renderAt('?tab=settings');
    await userEvent.click(screen.getByRole('button', {name: 'tabAiEngine'}));
    expect(screen.getByTestId('section-ai-engine')).toBeInTheDocument();
    const params = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(params.get('section')).toBe('ai-engine');
    expect(params.get('tab')).toBe('settings');
  });

  it('redirects legacy ?section=review and ?section=review-question bookmarks to ?tab=protocol', () => {
    const {unmount} = renderAt('?tab=settings&section=review');
    let params = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(params.get('tab')).toBe('protocol');
    expect(params.get('section')).toBe('overview');
    unmount();

    renderAt('?tab=settings&section=review-question');
    params = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(params.get('tab')).toBe('protocol');
    expect(params.get('section')).toBe('eligibility');
  });

  it('passes disabled=true to BasicInfoSection and hides Save for non-managers', async () => {
    hookState.isManager = false;
    renderAt('?tab=settings&section=basic');
    expect(screen.getByTestId('section-basic')).toHaveAttribute('data-disabled', 'true');
    await userEvent.click(screen.getByTestId('section-basic'));
    expect(screen.queryByRole('button', {name: /settingsSaveChanges/})).toBeNull();
  });

  it('owns a p-2 gutter and no centred 1920px wrapper (the section owns the width)', () => {
    renderAt('?tab=settings&section=basic');
    const inner = screen.getByRole('main').firstElementChild;
    expect(inner).toHaveClass('p-2');
    for (const old of ['max-w-[1920px]', 'mx-auto', 'px-6', 'py-6', 'lg:px-8', 'lg:py-8']) {
      expect(inner).not.toHaveClass(old);
    }
  });
});

describe('ProjectSettings loading', () => {
  it('shows a skeleton, not a blocking spinner, while the project loads', () => {
    hookState.loading = true;
    try {
      const {container} = renderAt('?tab=settings');
      expect(screen.getByRole('status', {name: 'settingsLoading'})).toHaveAttribute('aria-busy', 'true');
      expect(container.querySelector('.animate-spin')).toBeNull();
      expect(container.querySelector('.animate-pulse')).not.toBeNull();
    } finally {
      hookState.loading = false;
    }
  });
});

describe('ProjectSettings actions', () => {
  it('puts Save in the top bar slot on the first edit and reserves no page bar', async () => {
    renderAt('?tab=settings&section=basic');
    const slot = screen.getByTestId('topbar-slot');
    expect(slot).toBeEmptyDOMElement();

    await userEvent.click(screen.getByTestId('section-basic'));

    expect(within(slot).getByRole('button', {name: /settingsSaveChanges/})).toBeInTheDocument();
  });
});

describe('ProjectSettings stale banner', () => {
  it('shows no banner while nothing is stale', () => {
    renderAt('?tab=settings&section=basic');
    expect(screen.queryByTestId('project-settings-stale-banner')).toBeNull();
  });

  it('names the contested fields and wires Load latest / Keep mine', async () => {
    hookState.staleFields = ['name', 'description'];
    renderAt('?tab=settings&section=basic');

    const banner = screen.getByTestId('project-settings-stale-banner');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('staleBannerMessage');
    expect(banner).toHaveTextContent('basicProjectNameLabel');
    expect(banner).toHaveTextContent('basicDescriptionLabel');

    await userEvent.click(within(banner).getByRole('button', {name: 'staleLoadLatest'}));
    expect(hookState.loadLatest).toHaveBeenCalledTimes(1);
    await userEvent.click(within(banner).getByRole('button', {name: 'staleKeepMine'}));
    expect(hookState.keepMine).toHaveBeenCalledTimes(1);
  });
});
