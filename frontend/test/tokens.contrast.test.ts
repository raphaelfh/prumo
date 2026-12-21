/**
 * Regression gate for the colour tokens in `frontend/index.css`.
 *
 * jsdom compiles no Tailwind, so the only way to pin a contrast claim is to
 * parse the token triples and compute WCAG 2.x ratios here. Every pair below
 * is a pair the UI really paints: a field boundary against the surface it
 * sits on (1.4.11, 3:1), status colours used as text or as a fill with their
 * own foreground (1.4.3, 4.5:1), and muted text on the surfaces and tints it
 * is drawn over.
 */
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

type Rgb = [number, number, number];
type Theme = Record<string, Rgb>;

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

function hslToRgb(h: number, s: number, l: number): Rgb {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function parseBlock(selector: string): Theme {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf('\n  }', start));
  const theme: Theme = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*;/g)) {
    theme[m[1]] = hslToRgb(Number(m[2]), Number(m[3]), Number(m[4]));
  }
  return theme;
}

const luminance = ([r, g, b]: Rgb) => {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** `fg/alpha` painted over `bg`, the way `bg-success/10` renders. */
const tint = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  [0, 1, 2].map((i) => fg[i] * alpha + bg[i] * (1 - alpha)) as Rgb;

const themes: Record<string, Theme> = {light: parseBlock(':root'), dark: parseBlock('.dark')};
const STATUS = ['destructive', 'warning', 'info', 'success'] as const;

describe.each(Object.entries(themes))('%s theme contrast', (_name, t) => {
  it.each(['background', 'card', 'muted'])('field boundary (--input) is >= 3:1 on %s', (surface) => {
    expect(ratio(t.input, t[surface])).toBeGreaterThanOrEqual(3);
  });

  it('--border stays a hairline, weaker than the field boundary', () => {
    expect(ratio(t.border, t.background)).toBeLessThan(ratio(t.input, t.background));
  });

  it.each(STATUS)('text-%s is >= 4.5:1 on background', (s) => {
    expect(ratio(t[s], t.background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(STATUS)('%s-foreground on its fill is >= 4.5:1', (s) => {
    expect(ratio(t[`${s}-foreground`], t[s])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(STATUS)('foreground text on bg-%s/10 is >= 4.5:1', (s) => {
    expect(ratio(t.foreground, tint(t[s], t.background, 0.1))).toBeGreaterThanOrEqual(4.5);
  });

  it('muted-foreground is >= 4.5:1 on background, muted and the success/destructive tints', () => {
    expect(ratio(t['muted-foreground'], t.background)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t['muted-foreground'], t.muted)).toBeGreaterThanOrEqual(4.5);
    for (const s of ['success', 'destructive'] as const) {
      expect(ratio(t['muted-foreground'], tint(t[s], t.background, 0.1))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
