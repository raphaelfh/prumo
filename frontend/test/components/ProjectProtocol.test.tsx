import {useState} from 'react';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
const toastMock = vi.hoisted(() => ({success: vi.fn(), error: vi.fn()}));
vi.mock('sonner', () => ({toast: toastMock}));
const hookState = vi.hoisted(() => ({
  staleFields: [] as string[],
  loadLatest: vi.fn(),
  keepMine: vi.fn(),
  isManager: true,
}));
vi.mock('@/hooks/useProjectSettings', () => ({
  useProjectSettings: () => {
    const [dirty, setDirty] = useState(false);
    return {
      project: {
        id: 'p1',
        name: 'ICU Mortality ML',
        review_type: 'predictive_model',
        review_title: 'ML models for ICU mortality',
        condition_studied: 'Critical illness',
        review_rationale: 'Gap in calibration',
        review_context: 'Adult ICU',
        search_strategy: 'PubMed query',
        review_keywords: ['ICU', 'ML'],
        protocol_metadata: {
          registration_id: 'CRD42026000001',
          databases: ['PubMed'],
          review_stage: {pilot: 'completed', searching: 'started'},
        },
      },
      loading: false,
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
vi.mock('@/hooks/project/useAiContext', () => ({
  useAiContext: () => ({data: undefined}),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({isManager: hookState.isManager}),
}));
vi.mock('@/components/project/settings/ReviewQuestionSection', () => ({
  ReviewQuestionSection: ({onDirtyChange}: {onDirtyChange: (d: boolean) => void}) => (
    <button type="button" data-testid="section-question" onClick={() => onDirtyChange(true)}>
      dirty
    </button>
  ),
}));

import {ProjectProtocol} from '@/components/project/ProjectProtocol';

import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';

function TopbarSlot() {
  return <div data-testid="topbar-slot">{useHeaderActions()}</div>;
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="search">{location.search}</output>;
}

function renderAt(search = '?tab=protocol') {
  return render(
    <MemoryRouter initialEntries={[`/projects/p1${search}`]}>
      <HeaderActionsProvider>
        <TopbarSlot />
        <ProjectProtocol projectId="p1" />
      </HeaderActionsProvider>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  hookState.staleFields = [];
  hookState.isManager = true;
});

describe('ProjectProtocol (PROSPERO 6-section layout)', () => {
  it('renders all 6 PROSPERO sections and defaults to Overview', () => {
    renderAt();
    for (const key of ['tabOverview', 'tabEligibility', 'tabSearches', 'tabMethods', 'tabTimeline', 'tabAdmin']) {
      expect(screen.getByRole('button', {name: key})).toBeInTheDocument();
    }
    expect(document.getElementById('review_title')).toHaveValue('ML models for ICU mortality');
  });

  it('switches sections and asks before leaving a dirty Eligibility question', async () => {
    renderAt('?tab=protocol&section=eligibility');
    await userEvent.click(screen.getByTestId('section-question'));
    await userEvent.click(screen.getByRole('button', {name: 'tabSearches'}));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'settingsDiscardConfirm'}));
    expect(document.getElementById('search_strategy')).toHaveValue('PubMed query');
    const params = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(params.get('section')).toBe('searches');
  });

  it('disables inputs and hides Save for non-managers while keeping Copy/Export visible', () => {
    hookState.isManager = false;
    renderAt('?tab=protocol&section=admin');
    expect(document.getElementById('registration_id')).toHaveValue('CRD42026000001');
    expect(document.getElementById('registration_id')).toBeDisabled();
    expect(screen.queryByRole('button', {name: /settingsSaveChanges/})).toBeNull();
    expect(screen.getByRole('button', {name: /copyProspero/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /exportProspero/})).toBeInTheDocument();
  });

  it('copies formatted PROSPERO Markdown to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {value: {writeText}, configurable: true});
    renderAt();

    await userEvent.click(screen.getByRole('button', {name: /copyProspero/}));
    expect(writeText).toHaveBeenCalledTimes(1);
    const md = writeText.mock.calls[0][0] as string;
    expect(md).toContain('## 1. Overview / Background');
    expect(md).toContain('## 6. Team, Funding & Admin');
    expect(md).toContain('CRD42026000001');
    expect(md).toContain('| Pilot work | Completed |');
    expect(toastMock.success).toHaveBeenCalledWith('copiedSuccess');
  });
});
