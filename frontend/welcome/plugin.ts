/**
 * Builds the welcome page: one static HTML file per language from `page.html` and `copy.ts`, outside
 * the app's bundle. A visitor and a search engine get the whole text with no script and no React.
 */
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import type {Plugin} from 'vite';

import {WELCOME_COPY, type WelcomeLanguage} from './copy';

const LANGUAGES = Object.keys(WELCOME_COPY) as WelcomeLanguage[];
const fontFile = () =>
  fileURLToPath(import.meta.resolve('@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2'));

/** Fills the template. A key the copy lacks, or one the page never shows, stops the build. */
export function renderWelcome(language: WelcomeLanguage, font: string): string {
  const values: Record<string, string> = {...WELCOME_COPY[language], font};
  const unused = new Set(Object.keys(values));
  const html = readFileSync(resolve(import.meta.dirname, 'page.html'), 'utf8').replace(
    /\{\{(\w+)\}\}/g,
    (_, key: string) => {
      if (!(key in values)) throw new Error(`page.html asks for "${key}", which copy.ts lacks`);
      unused.delete(key);
      return values[key];
    },
  );
  if (unused.size) throw new Error(`page.html never shows: ${[...unused].join(', ')}`);
  return html;
}

export function welcomePage(): Plugin {
  return {
    name: 'prumo:welcome-page',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const language = LANGUAGES.find((each) => WELCOME_COPY[each].path === req.url?.split('?')[0]);
        if (!language) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderWelcome(language, `/@fs${fontFile()}`));
      });
    },
    generateBundle() {
      const font = this.emitFile({type: 'asset', name: 'inter.woff2', source: readFileSync(fontFile())});
      for (const language of LANGUAGES) {
        this.emitFile({
          type: 'asset',
          fileName: `${WELCOME_COPY[language].path.slice(1)}index.html`,
          source: renderWelcome(language, `/${this.getFileName(font)}`),
        });
      }
    },
  };
}
