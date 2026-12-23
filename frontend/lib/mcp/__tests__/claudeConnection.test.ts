import {describe, expect, it} from 'vitest';

import {addConnectorUrl, connectionAccess, requestText} from '@/lib/mcp/claudeConnection';
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';

function row(id: string, over: Partial<OAuthConnectionRead> = {}): OAuthConnectionRead {
  return {
    id,
    client_name: 'Claude',
    scope: 'read',
    ai_run: false,
    status: 'active',
    created_at: '2026-12-01T10:00:00Z',
    last_used_at: null,
    expires_at: '2027-03-01T10:00:00Z',
    ...over,
  };
}

describe('connectionAccess', () => {
  it('an expired or revoked connection is none', () => {
    const rows = [row('a', {status: 'expired', scope: 'read_write'}), row('b', {status: 'revoked'})];
    expect(connectionAccess(rows)).toEqual({kind: 'none'});
    expect(connectionAccess([])).toEqual({kind: 'none'});
  });

  it('editing wins over a newer read-only one; among equals the newest', () => {
    const editing = row('old-edit', {scope: 'read_write', created_at: '2026-11-01T10:00:00Z'});
    const reading = row('new-read', {created_at: '2026-12-20T10:00:00Z'});
    expect(connectionAccess([reading, editing])).toEqual({kind: 'edit', connection: editing, others: [reading]});
    const older = row('older-read', {created_at: '2026-10-01T10:00:00Z'});
    expect(connectionAccess([older, reading])).toEqual({kind: 'read', connection: reading, others: [older]});
  });
});

describe('addConnectorUrl', () => {
  it('builds the documented link', () => {
    expect(addConnectorUrl('https://api.test/mcp', false)).toBe(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=prumo&connectorUrl=https%3A%2F%2Fapi.test%2Fmcp',
    );
    expect(addConnectorUrl('https://api.test/mcp', true)).toMatch(/^https:\/\/claude\.ai\/admin-settings\/connectors\?modal=/);
  });
});

describe('requestText', () => {
  it('keeps a hostile project name on one line and intact', () => {
    expect(requestText('Read "{{name}}" (project id {{id}}).', {id: 'p1', name: 'A "b"\n {{id}} $& c'})).toBe(
      'Read "A \'b\' {{id}} $& c" (project id p1).',
    );
  });

  const fill = (name: string) => requestText('"{{name}}"', {id: 'p1', name});

  it('drops control and format characters, which nobody can see', () => {
    expect(fill('He\u0000art\u200B fai\u202Elure\u0085 \u2066study\u2069')).toBe('"Heart failure study"');
    expect(fill('a \u200B b')).toBe('"a b"');
  });

  it('folds typographic double quotes, so the name cannot close the quotes around it', () => {
    expect(fill('\u201Ca\u201D \u201Eb\u201F \u00ABc\u00BB \uFF02d\uFF02')).toBe('"\'a\' \'b\' \'c\' \'d\'"');
  });

  it('caps the name at 120 characters without cutting one in half', () => {
    expect(fill('x'.repeat(500))).toBe(`"${'x'.repeat(120)}"`);
    expect(fill(`${'x'.repeat(119)}\u{1F600}tail`)).toBe(`"${'x'.repeat(119)}\u{1F600}"`);
  });
});
