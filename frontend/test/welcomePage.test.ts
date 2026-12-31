/**
 * index.html sends a first-time visitor at "/" to the static welcome page. The script runs before the
 * app loads, so it is tested as the browser runs it: read from the file and given a page to act on.
 */
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';

import {describe, expect, it, vi} from 'vitest';

const root = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

function visit(url: string, storage: Record<string, string> | null) {
  const script = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((code) => code.includes('/welcome.html'));
  if (!script) throw new Error('index.html has no welcome script');
  const {pathname, search, hash} = new URL(url, 'https://prumo.test');
  const replace = vi.fn();
  const window = {
    get localStorage() {
      if (!storage) throw new Error('storage is blocked');
      return storage;
    },
  };
  new Function('window', 'location', script)(window, {pathname, search, hash, replace});
  return replace.mock.calls.map(([to]) => to as string);
}

describe('the welcome page', () => {
  it('greets a visitor with no session at the root', () => {
    expect(visit('/', {})).toEqual(['/welcome.html']);
    expect(visit('/', {'prumo:theme': 'dark'})).toEqual(['/welcome.html']);
  });

  it('leaves a browser that holds a session in the app', () => {
    expect(visit('/', {'sb-abc-auth-token': '{}'})).toEqual([]);
  });

  it.each(['/auth', '/projects/1', '/auth/reset-password', '/oauth/consent'])('leaves %s alone', (path) => {
    expect(visit(path, {})).toEqual([]);
  });

  it('leaves alone a root address that carries a sign-in answer', () => {
    expect(visit('/#access_token=x&type=recovery', {})).toEqual([]);
    expect(visit('/?code=x', {})).toEqual([]);
  });

  it('opens the app when storage is blocked', () => {
    expect(visit('/', null)).toEqual([]);
  });

  it('ships every file it loads and leads to the sign-in page', () => {
    const page = new DOMParser().parseFromString(read('public/welcome.html'), 'text/html');
    const files = [...page.querySelectorAll('[src], [poster]')].flatMap((el) =>
      ['src', 'poster'].flatMap((name) => el.getAttribute(name) ?? []),
    );
    expect(files).toEqual(['/welcome/film.mp4', '/welcome/poster.jpg']);
    for (const file of files) expect(existsSync(resolve(root, `public${file}`))).toBe(true);
    expect(page.querySelectorAll('a[href="/auth"]').length).toBeGreaterThan(0);
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      expect(page.querySelector(link.getAttribute('href') ?? '')).not.toBeNull();
    }
  });
});
