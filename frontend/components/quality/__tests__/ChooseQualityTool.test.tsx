import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  reviewType: null as string | null | undefined,
  lists: {} as Record<string, unknown>,
  enableTemplate: vi.fn(),
  retry: vi.fn(),
}));
vi.mock('@/hooks/protocol/useReviewType', () => ({useReviewType: () => mocks.reviewType}));
vi.mock('@/hooks/hitl/useHITLProjectTemplates', () => ({
  useHITLProjectTemplates: () => ({
    templates: [],
    globalTemplates: [
      {id: 'g-quadas', name: 'QUADAS-2', instrument: 'quadas2', made_for: ['diagnostic'], description: 'Diagnostic accuracy studies'},
      {id: 'g-probast', name: 'PROBAST', instrument: 'probast', made_for: ['predictive_model'], description: null},
      {id: 'g-probast-ai', name: 'PROBAST+AI', instrument: 'probast_ai', made_for: ['predictive_model'], description: null},
    ],
    loading: false,
    error: false,
    retry: mocks.retry,
    enableTemplate: mocks.enableTemplate,
    ...mocks.lists,
  }),
}));

import {ChooseQualityTool} from '@/components/quality/ChooseQualityTool';
import type {UseProjectMemberRoleReturn} from '@/hooks/useProjectMemberRole';

const MANAGER: UseProjectMemberRoleReturn = {role: 'manager', isManager: true, loading: false, reload: vi.fn()};
const view = (over: Partial<UseProjectMemberRoleReturn> = {}) => {
  const member = {...MANAGER, ...over};
  render(<ChooseQualityTool projectId="p1" member={member} />);
  return member;
};
const tools = () => screen.getAllByRole('heading', {level: 3}).map((el) => el.textContent);
const OTHERS = 'The project manager has not chosen a tool yet.';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reviewType = null;
  mocks.lists = {};
  mocks.enableTemplate.mockResolvedValue(true);
});

describe('ChooseQualityTool', () => {
  it('lets a manager pick the tool right here', async () => {
    view();
    await userEvent.click(screen.getByRole('button', {name: 'Use this tool: PROBAST'}));
    expect(mocks.enableTemplate).toHaveBeenCalledExactlyOnceWith('g-probast');
  });

  it.each([
    ['predictive_model', ['PROBASTFits your review type', 'PROBAST+AIFits your review type', 'QUADAS-2']],
    ['diagnostic', ['QUADAS-2Fits your review type', 'PROBAST', 'PROBAST+AI']],
  ])('puts the tools made for the review type first (%s)', (type, order) => {
    mocks.reviewType = type;
    view();
    expect(tools()).toEqual(order);
  });

  it.each([
    ['interventional', / RoB 2 for randomised trials and ROBINS-I /],
    ['prognostic', /The usual tool is QUIPS\./],
    ['other', /outside prumo\.$/],
  ])('says when no tool is made for the review type, and what is used in its place (%s)', (type, usual) => {
    mocks.reviewType = type;
    view();
    const line = screen.getByText(/None of these tools is made for your type of review\. This step is optional/);
    expect(line).toHaveTextContent(usual);
    expect(screen.queryByText('Fits your review type')).toBeNull();
  });

  it('claims nothing about fit while nobody chose a review type', () => {
    view();
    expect(screen.queryByText(/None of these tools/)).toBeNull();
    expect(tools()).toEqual(['QUADAS-2', 'PROBAST', 'PROBAST+AI']);
  });

  it.each(['reviewer', 'viewer', 'consensus'] as const)('tells a %s who chooses, without a choice', (role) => {
    view({role, isManager: false});
    expect(screen.getByText(OTHERS)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows neither answer while the role is read', () => {
    view({role: null, isManager: false, loading: true});
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText(OTHERS)).toBeNull();
  });

  it('offers to read the role again when it could not be read', async () => {
    const member = view({role: null, isManager: false});
    expect(screen.queryByText(OTHERS)).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    expect(member.reload).toHaveBeenCalledTimes(1);
  });

  it('shows a skeleton while the tools or the review type are read, and Retry when they fail', async () => {
    mocks.reviewType = undefined;
    const {unmount} = render(<ChooseQualityTool projectId="p1" member={MANAGER} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).toBeNull();
    unmount();
    mocks.lists = {error: true, globalTemplates: []};
    const again = render(<ChooseQualityTool projectId="p1" member={MANAGER} />);
    await userEvent.click(within(again.container).getByRole('button', {name: /try again/i}));
    expect(mocks.retry).toHaveBeenCalledTimes(1);
  });
});
