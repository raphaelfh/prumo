import {describe, expect, it} from 'vitest';

import {generateStorageKey} from '@/lib/file-validation';

const P = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';

/** The server's rule for a registered key (backend `is_plain_key`), restated. */
function acceptedByServer(key: string): boolean {
  return (
    key.startsWith(`${P}/${A}/`) &&
    !/[%?#\\]/.test(key) &&
    ![...key].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f) &&
    key.split('/').every((segment) => !['', '.', '..'].includes(segment))
  );
}

describe('generateStorageKey', () => {
  it.each([
    'report.pdf',
    'Relatório final (2).PDF',
    'name with spaces.pdf',
    'weird%2e%2e.pdf',
    'a#b.pdf',
    'a?b.pdf',
    'dotless',
    'trailing.',
    '.hidden',
    'archive.tar.gz',
    'x.%2e%2e%2f',
    'evil.p%df',
    'file.' + 'a'.repeat(200),
    'ext/with/slash.p/df',
    'back\\slash.pdf',
    'x.\u0000pdf',
    '',
  ])('never builds a key the server refuses: %j', (filename) => {
    expect(acceptedByServer(generateStorageKey(P, A, filename))).toBe(true);
  });

  it('keeps a normal extension, lowercased', () => {
    expect(generateStorageKey(P, A, 'Report.PDF')).toMatch(/\.pdf$/);
  });

  it('falls back to bin when there is no usable extension and bounds a long one', () => {
    expect(generateStorageKey(P, A, 'dotless')).toMatch(/\.bin$/);
    expect(generateStorageKey(P, A, 'x.%%%')).toMatch(/\.bin$/);
    expect(generateStorageKey(P, A, 'x.' + 'a'.repeat(200)).split('.').pop()?.length).toBeLessThanOrEqual(10);
  });
});
