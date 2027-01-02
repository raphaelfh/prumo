/**
 * The welcome page: index.html sends a first-time visitor at "/" to it, and the build writes it once
 * per language. The script runs before the app loads, so it is tested as the browser runs it: read
 * from the file and given a page to act on.
 */
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';

import {describe, expect, it, vi} from 'vitest';

vi.hoisted(() => vi.stubEnv('VITE_SUPABASE_URL', 'https://abc.supabase.co'));

import {SUPABASE_STORAGE_KEY, SUPABASE_URL} from '@/config/supabase-env';
import {WELCOME_COPY, type WelcomeLanguage} from '@/welcome/copy';
import {renderWelcome, welcomePage} from '@/welcome/plugin';

const root = resolve(__dirname, '../..');

function visit(url: string, storage: Record<string, string> | null, language = 'en-US') {
  const index = new DOMParser().parseFromString(readFileSync(resolve(root, 'index.html'), 'utf8'), 'text/html');
  const script = [...index.scripts].find((each) => each.text.includes('/welcome/'));
  if (!script) throw new Error('index.html has no welcome script');
  const {pathname, search, hash} = new URL(url, 'https://prumo.test');
  const replace = vi.fn();
  const window = {
    get localStorage() {
      if (!storage) throw new Error('storage is blocked');
      return Object.create({getItem: (key: string) => storage[key] ?? null}, Object.getOwnPropertyDescriptors(storage));
    },
  };
  // Vite fills the address in when it builds the page.
  const text = script.text.replace('%VITE_SUPABASE_URL%', SUPABASE_URL);
  new Function('window', 'location', 'navigator', text)(window, {pathname, search, hash, replace}, {language});
  return replace.mock.calls.map(([to]) => to as string);
}

describe('the way to the welcome page', () => {
  it("greets a visitor with no session in the browser's language", () => {
    expect(visit('/', {})).toEqual(['/welcome/']);
    expect(visit('/', {'prumo:theme': 'dark'}, 'fr')).toEqual(['/welcome/']);
    expect(visit('/', {}, 'pt-BR')).toEqual(['/welcome/pt/']);
    expect(visit('/', {}, 'pt')).toEqual(['/welcome/pt/']);
  });

  it('keeps the language the visitor chose on the page', () => {
    expect(visit('/', {'prumo:welcome-language': 'en'}, 'pt-BR')).toEqual(['/welcome/']);
    expect(visit('/', {'prumo:welcome-language': 'pt-BR'}, 'en-US')).toEqual(['/welcome/pt/']);
  });

  it('leaves a browser that holds a session in the app', () => {
    expect(visit('/', {[SUPABASE_STORAGE_KEY]: '{}'})).toEqual([]);
    expect(visit('/', {[`${SUPABASE_STORAGE_KEY}-code-verifier`]: 'x', 'sb-auth-token': 'x'})).toEqual(['/welcome/']);
  });

  it('greets a browser left with the session of another Supabase project, which the app never clears', () => {
    expect(visit('/', {'sb-old-auth-token': '{}'})).toEqual(['/welcome/']);
  });

  it.each(['/auth', '/projects/1', '/auth/reset-password', '/oauth/consent'])('leaves %s alone', (path) => {
    expect(visit(path, {})).toEqual([]);
  });

  it('leaves alone a root address that carries a sign-in answer', () => {
    expect(visit('/#access_token=x&type=recovery', {})).toEqual([]);
    expect(visit('/#error=access_denied&error_code=otp_expired', {})).toEqual([]);
    expect(visit('/?code=x', {})).toEqual([]);
  });

  it('greets a visitor whose link carries a campaign tag', () => {
    expect(visit('/?fbclid=x', {})).toEqual(['/welcome/']);
    expect(visit('/?utm_source=linkedin&utm_content=code', {})).toEqual(['/welcome/']);
  });

  it('opens the app when storage is blocked', () => {
    expect(visit('/', null)).toEqual([]);
  });
});

it('is written where the redirect points, for each language', () => {
  const emitted: string[] = [];
  const context = {
    emitFile: (file: {fileName?: string}) => {
      if (file.fileName) emitted.push(file.fileName);
      return 'font';
    },
    getFileName: () => 'assets/inter.woff2',
  };
  (welcomePage().generateBundle as unknown as (this: typeof context) => void).call(context);
  expect(emitted).toEqual(['welcome/index.html', 'welcome/pt/index.html']);
});

describe.each(Object.keys(WELCOME_COPY) as WelcomeLanguage[])('the welcome page in %s', (language) => {
  const copy = WELCOME_COPY[language];
  const page = new DOMParser().parseFromString(renderWelcome(language, '/font.woff2'), 'text/html');

  it('says which language it is in and points at the other', () => {
    expect(page.documentElement.lang).toBe(language);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toMatch(new RegExp(`${copy.path}$`));
    for (const other of Object.keys(WELCOME_COPY) as WelcomeLanguage[]) {
      const {path} = WELCOME_COPY[other];
      expect(page.querySelector(`link[hreflang="${other}"]`)?.getAttribute('href')).toMatch(new RegExp(`${path}$`));
      if (other !== language) expect(page.querySelector(`a[hreflang="${other}"]`)?.getAttribute('href')).toBe(path);
    }
    expect([...page.scripts].some((script) => script.text.includes("setItem('prumo:welcome-language'"))).toBe(true);
  });

  it('has every file it takes from this site, and every place it links to', () => {
    const files = [...page.querySelectorAll('[src], [poster]')]
      .flatMap((el) => [el.getAttribute('src'), el.getAttribute('poster')])
      .filter((file) => file?.startsWith('/'));
    expect(files).toEqual([copy.poster]);
    expect(existsSync(resolve(root, `public${copy.poster}`))).toBe(true);
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      expect(page.querySelector(link.getAttribute('href') ?? '')).not.toBeNull();
    }
    expect(page.querySelector('.hero a[href="/auth?view=register"]')).not.toBeNull();
    expect(page.querySelector('nav a[href="/auth"]')).not.toBeNull();
    const repo = page.querySelector('nav a[href="https://github.com/raphaelfh/prumo"]');
    expect(repo?.getAttribute('aria-label')).toBe('GitHub');
  });

  it('sends "Sign in" to the sign-in page, which alone decides whether a session is open', () => {
    const links = [...page.querySelectorAll('a')].filter((link) => link.textContent === copy.signIn);
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/auth', '/auth']);
    expect([...page.scripts].some((script) => script.text.includes('auth-token'))).toBe(false);
  });

  it('links to its film on YouTube, and loads nothing from there by itself', () => {
    expect(copy.film).toMatch(/^[\w-]{11}$/);
    expect(page.querySelector('#play')?.getAttribute('href')).toBe(`https://www.youtube.com/watch?v=${copy.film}`);
    expect(page.querySelector('iframe, video')).toBeNull();
  });
});
