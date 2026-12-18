import {useState} from 'react';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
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
      project: {id: 'p1', name: 'P'},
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
vi.mock('@/components/project/settings/ReviewDetailsSection', () => ({
  ReviewDetailsSection: ({onChange, disabled}: {onChange: (p: object) => void; disabled?: boolean}) => (
    <button type="button" data-testid="section-details" data-disabled={String(Boolean(disabled))} onClick={() => onChange({review_title: 'x'})}>
      edit
    </button>
  ),
}));

import {ProjectProtocol} from '@/components/project/ProjectProtocol';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="search">{location.search}</output>;
}

function renderAt(search = '?tab=protocol') {
  return render(
    <MemoryRouter initialEntries={[`/projects/p1${search}`]}>
      <ProjectProtocol projectId="p1" />
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  hookState.staleFields = [];
  hookState.isManager = true;
});

describe('ProjectProtocol', () => {
  it('defaults to the Review question section and switches to Review details', async () => {
    renderAt();
    expect(screen.getByTestId('section-question')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'tabReview'}));
    expect(screen.getByTestId('section-details')).toBeInTheDocument();
    const params = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(params.get('tab')).toBe('protocol');
    expect(params.get('section')).toBe('details');
  });

  it('asks before leaving a dirty Review question and discards on confirm', async () => {
    renderAt();
    await userEvent.click(screen.getByTestId('section-question'));
    await userEvent.click(screen.getByRole('button', {name: 'tabReview'}));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'settingsDiscardConfirm'}));
    expect(screen.getByTestId('section-details')).toBeInTheDocument();
  });

  it('passes disabled=true to ReviewDetailsSection and hides Save for non-managers', async () => {
    hookState.isManager = false;
    renderAt('?tab=protocol&section=details');
    expect(screen.getByTestId('section-details')).toHaveAttribute('data-disabled', 'true');
    await userEvent.click(screen.getByTestId('section-details'));
    expect(screen.queryByRole('button', {name: /settingsSaveChanges/})).toBeNull();
  });
});
