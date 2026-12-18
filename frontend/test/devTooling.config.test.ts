/**
 * Dev tooling contract (spec R2): the Vite dev-server port. A second worktree
 * takes another port through `PORT`; an unset or non-numeric value falls back
 * to 8080.
 */
import type { UserConfigFnObject } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import viteConfig from '../../vite.config';

function devServerPort(): number | undefined {
  return (viteConfig as UserConfigFnObject)({ command: 'serve', mode: 'development' }).server?.port;
}

describe('dev tooling config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('vite dev server honours PORT and falls back to 8080', () => {
    vi.stubEnv('PORT', '5174');
    expect(devServerPort()).toBe(5174);

    vi.stubEnv('PORT', undefined);
    expect(process.env.PORT).toBeUndefined();
    expect(devServerPort()).toBe(8080);

    vi.stubEnv('PORT', 'abc');
    expect(devServerPort()).toBe(8080);
  });
});
