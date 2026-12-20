import {render, screen} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const role = vi.hoisted(() => ({value: {isManager: true, loading: false}}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => role.value}));
const auditMounted = vi.fn();
vi.mock('@/components/reporting/AuditLogView', () => ({
  AuditLogView: () => {
    auditMounted();
    return <div data-testid="audit-view" />;
  },
}));
vi.mock('@/components/prisma/PrismaCountsPanel', () => ({
  PrismaCountsPanel: () => <div data-testid="prisma-panel" />,
}));

import {AuditGate} from '@/components/reporting/AuditGate';

beforeEach(() => auditMounted.mockReset());

describe('AuditGate', () => {
  it('shows the audit log to a manager', () => {
    role.value = {isManager: true, loading: false};
    render(<AuditGate projectId="p1" />);
    expect(screen.getByTestId('audit-view')).toBeInTheDocument();
  });

  it('falls back to the counts for a non-manager, who never mounts the audit view', () => {
    role.value = {isManager: false, loading: false};
    render(<AuditGate projectId="p1" />);
    expect(screen.getByTestId('prisma-panel')).toBeInTheDocument();
    expect(auditMounted).not.toHaveBeenCalled();
  });

  it('shows neither while the role is unknown', () => {
    role.value = {isManager: false, loading: true};
    render(<AuditGate projectId="p1" />);
    expect(screen.queryByTestId('audit-view')).toBeNull();
    expect(screen.queryByTestId('prisma-panel')).toBeNull();
    expect(auditMounted).not.toHaveBeenCalled();
  });
});
