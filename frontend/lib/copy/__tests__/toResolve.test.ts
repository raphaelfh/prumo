import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {expect, it} from 'vitest';

const COPY = join(__dirname, '..');

it('no text a person reads says "second look": the view is To resolve', () => {
  const texts = readdirSync(COPY)
    .filter((name) => name.endsWith('.ts'))
    .flatMap((name) => readFileSync(join(COPY, name), 'utf8').split('\n').map((line) => `${name}: ${line}`));
  expect(texts.length).toBeGreaterThan(1000);
  expect(texts.filter((line) => /second[ -]look/i.test(line))).toEqual([]);
});
