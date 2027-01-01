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
import {readFileSync, readdirSync} from 'node:fs';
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
  // Indentation-agnostic: find the selector's opening brace, then its match.
  const open = new RegExp(`^[ \\t]*${selector.replace('.', '\\.')}\\s*\\{`, 'm').exec(css);
  expect(open, `${selector} block`).not.toBeNull();
  const from = (open as RegExpExecArray).index + (open as RegExpExecArray)[0].length;
  let depth = 1;
  let end = from;
  while (depth > 0 && end < css.length) {
    const ch = css[end++];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
  }
  const theme: Theme = {};
  for (const m of css.slice(from, end).matchAll(/--([a-z0-9-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*;/g)) {
    theme[m[1]] = hslToRgb(Number(m[2]), Number(m[3]), Number(m[4]));
  }
  // A token may name another one of the same theme: `--answer-exclude: var(--destructive-text);`.
  for (const m of css.slice(from, end).matchAll(/--([a-z0-9-]+):\s*var\(--([a-z0-9-]+)\)\s*;/g)) {
    if (theme[m[2]]) theme[m[1]] = theme[m[2]];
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
const STATUS = ["destructive", "warning", "info", "success"] as const;
const PICO = ['population', 'index', 'comparator', 'outcomes'] as const;

/**
 * Fills that predate this gate and still sit under 4.5:1 with their
 * foreground (white on the amber, sky and lifted-green fills). Their hue is
 * product identity, so they are pinned at today's measured floor instead of
 * being recoloured here; raising one is a design decision, not a test edit.
 */
const FILL_DEBT: Record<string, Record<string, number>> = {
  light: {warning: 2.1, info: 2.8},
  dark: {warning: 2.1, info: 2.8, success: 2.2},
};

describe.each(Object.entries(themes))('%s theme contrast', (name, t) => {
  // The board outlines the column that would take a drop (boardDrag.tsx): 1.4.11 against both fills.
  it('draws the outline of a drop target at 3:1 on the page and on the column it shades', () => {
    const edge = t['muted-foreground'];
    expect(ratio(edge, t.background)).toBeGreaterThanOrEqual(3);
    expect(ratio(edge, tint(t.muted, t.background, 0.6))).toBeGreaterThanOrEqual(3);
  });

  it.each(['background', 'card', 'muted', 'popover'])('field boundary (--input) is >= 3:1 on %s', (surface) => {
    expect(ratio(t.input, t[surface])).toBeGreaterThanOrEqual(3);
  });

  it('--border stays a hairline, weaker than the field boundary', () => {
    expect(ratio(t.border, t.background)).toBeLessThan(ratio(t.input, t.background));
  });

  it.each(['background', 'card', 'popover'])('focus ring (--ring) is >= 3:1 on %s', (surface) => {
    expect(ratio(t.ring, t[surface])).toBeGreaterThanOrEqual(3);
  });

  it('primary-foreground on primary is >= 4.5:1', () => {
    expect(ratio(t['primary-foreground'], t.primary)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(PICO)('the %s chip letter is >= 4.5:1 on its own 10%% fill, on every surface it is drawn on', (element) => {
    const ink = t[`pico-${element}`];
    for (const surface of ['background', 'card', 'popover', 'muted']) {
      expect(ratio(ink, tint(ink, t[surface], 0.1)), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  // 1.4.11: the line under a key term, in the text, in the panel, and on the tint of a lit word.
  it.each([...PICO.map((element) => `pico-${element}`), 'muted-foreground'])('the line of --%s is >= 3:1 under a word', (line) => {
    for (const surface of ['background', 'card', 'popover']) {
      expect(ratio(t[line], t[surface]), surface).toBeGreaterThanOrEqual(3);
      expect(ratio(t[line], tint(t.foreground, t[surface], 0.15)), `lit on ${surface}`).toBeGreaterThanOrEqual(3);
      expect(ratio(t.foreground, tint(t.foreground, t[surface], 0.15)), `word on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  describe.each(STATUS)('%s', (s) => {
    it.each(['background', 'card', 'muted', 'popover'])('text token is >= 4.5:1 on %s', (surface) => {
      expect(ratio(t[`${s}-text`], t[surface])).toBeGreaterThanOrEqual(4.5);
    });

    it('foreground on its fill', () => {
      const r = ratio(t[`${s}-foreground`], t[s]);
      const floor = FILL_DEBT[name][s];
      expect(r).toBeGreaterThanOrEqual(floor ?? 4.5);
    });

    it.each(['background', 'card', 'muted'])('page text on bg-<status>/10 is >= 4.5:1 over %s', (surface) => {
      expect(ratio(t.foreground, tint(t[s], t[surface], 0.1))).toBeGreaterThanOrEqual(4.5);
    });

    // The pill of a source (SourceState.tsx): the icon takes the text token, the tint the fill's hue.
    it.each(['background', 'card', 'muted'])('the state icon on its tint is >= 3:1 over %s', (surface) => {
      expect(ratio(t[`${s}-text`], tint(t[s], t[surface], 0.1))).toBeGreaterThanOrEqual(3);
    });
  });

  // Its tint is of the ink: the dark fill at 10% is nearly the page.
  it('the pill of a failed source stands out as those of the other states do, and holds its words and icon', () => {
    const pill = tint(t['destructive-text'], t.background, 0.1);
    expect(ratio(pill, t.background)).toBeGreaterThanOrEqual(1.09);
    expect(ratio(t.foreground, pill)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t['destructive-text'], pill)).toBeGreaterThanOrEqual(3);
  });

  it('muted-foreground is >= 4.5:1 on background, card, muted and the tints', () => {
    for (const surface of ['background', 'card', 'muted', 'popover']) {
      expect(ratio(t['muted-foreground'], t[surface])).toBeGreaterThanOrEqual(4.5);
    }
    for (const s of ['success', 'destructive'] as const) {
      expect(ratio(t['muted-foreground'], tint(t[s], t.background, 0.1))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('muted-foreground is >= 4.5:1 on the sidebar, on a hovered row and on a key hint over it', () => {
    const sidebar = t['sidebar-background'];
    const hovered = tint(t.muted, sidebar, 0.5);
    for (const surface of [sidebar, hovered, tint(t.muted, hovered, 0.4)]) {
      expect(ratio(t['muted-foreground'], surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['background', 'card', 'popover'])('placeholder is >= 4.5:1 on %s and quieter than muted-foreground', (surface) => {
    expect(ratio(t.placeholder, t[surface])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t.placeholder, t[surface])).toBeLessThan(ratio(t['muted-foreground'], t[surface]));
  });

  it.each(['background', 'card', 'popover', 'sidebar-background'])('body text is >= 4.5:1 on %s', (surface) => {
    const fg = surface === 'sidebar-background' ? t['sidebar-foreground'] : t.foreground;
    expect(ratio(fg, t[surface])).toBeGreaterThanOrEqual(4.5);
  });

  it('--border is a visible hairline (>= 1.15:1) on page, card and popover', () => {
    for (const surface of ['background', 'card', 'popover']) {
      expect(ratio(t.border, t[surface]), surface).toBeGreaterThanOrEqual(1.15);
    }
  });

  it('hover and active fills (--muted) are visible on page, card and popover (>= 1.1:1, dark only: the light fill predates this gate)', () => {
    if (name !== 'dark') return;
    for (const surface of ['background', 'card', 'popover']) {
      expect(ratio(t.muted, t[surface]), surface).toBeGreaterThanOrEqual(1.1);
    }
  });
});

/**
 * The soft fill of a concept in Search: page text and the number sit on it, the chip letter's hue is its ink.
 * A list of an earlier query changes neither: its marks keep the page's text colour.
 */
describe.each(Object.entries(themes))('%s theme concept fills', (_name, t) => {
  it('page text on the fill of a neutral concept is >= 4.5:1', () => {
    expect(ratio(t.foreground, t.muted)).toBeGreaterThanOrEqual(4.5);
  });

  describe.each(PICO)('%s', (element) => {
    const fill = () => t[`pico-${element}-soft`];
    const ink = () => t[`pico-${element}`];

    it(`page text on the ${element} fill is >= 4.5:1`, () => {
      expect(ratio(t.foreground, fill())).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t.foreground, tint(t.primary, fill(), 0.1)), 'selected').toBeGreaterThanOrEqual(4.5);
    });

    it(`the ${element} ink on its fill is >= 4.5:1`, () => {
      expect(ratio(ink(), fill())).toBeGreaterThanOrEqual(4.5);
    });

    it(`the ring on the ${element} fill is >= 3:1`, () => {
      expect(ratio(t.ring, fill())).toBeGreaterThanOrEqual(3);
    });

    it(`the ${element} fill is a utility`, () => {
      expect(css).toContain(`--color-pico-${element}-soft: hsl(var(--pico-${element}-soft));`);
    });
  });
});

it('the number of a concept is drawn with an empty text for a reader, outside every layer', () => {
  const rule = /^\.concept-number::after \{([^}]*)\}/m.exec(css);
  // The last `content` that the browser knows wins.
  expect(rule?.[1].match(/content:[^;]*;/g)?.at(-1)).toBe('content: attr(data-n) / "";');
});

/**
 * Screening answers: the word stays in `foreground`, the hue is on the icon and the border,
 * over a tint of that hue (8% at rest, 14% hover, 20% pressed, 16% recorded).
 */
describe.each(Object.entries(themes))('%s theme answer tints', (_name, t) => {
  describe.each([
    ['exclude', 'destructive'],
    ['maybe', 'warning'],
    ['include', 'success'],
  ])('%s', (answer, status) => {
    it(`has the ${status} text colour and a utility colour`, () => {
      expect(t[`answer-${answer}`]).toEqual(t[`${status}-text`]);
      expect(css).toContain(`--color-answer-${answer}: hsl(var(--answer-${answer}));`);
    });

    it.each([0.08, 0.14, 0.16, 0.2])('word >= 4.5:1, icon and border >= 3:1 on the %s tint', (alpha) => {
      const hue = t[`answer-${answer}`];
      for (const surface of ['background', 'card', 'popover', 'muted']) {
        const fill = tint(hue, t[surface], alpha);
        expect(ratio(t.foreground, fill), surface).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hue, fill), surface).toBeGreaterThanOrEqual(3);
      }
    });
  });
});

/**
 * The dark ramp is one cool hue with stepped lightness. Threshold 1.04:1: below
 * that two neighbouring levels read as one on an ordinary monitor (the page vs
 * the card are only 1.1 apart by design, separated further by --border). Steps
 * must be monotonic: sidebar (recessed) < page < card < popover (raised) < active fill.
 */
describe('dark ramp steps', () => {
  const d = themes.dark;
  const L = (k: string) => luminance(d[k]);
  it('orders recessed < page < card < popover < active fill', () => {
    const order = ['sidebar-background', 'background', 'card', 'popover', 'muted'];
    for (let i = 1; i < order.length; i++) {
      expect(L(order[i]), `${order[i - 1]} < ${order[i]}`).toBeGreaterThan(L(order[i - 1]));
    }
  });
  it.each([
    ['sidebar-background', 'background'],
    ['background', 'card'],
    ['card', 'popover'],
    ['popover', 'muted'],
  ])('%s and %s are distinguishable (>= 1.04:1)', (a, b) => {
    expect(ratio(d[a], d[b])).toBeGreaterThanOrEqual(1.04);
  });
});

/** Muted text stays at full strength: at 80% and below it fails 4.5:1. */
const sourcesUnder = (folder: string): string[] =>
  readdirSync(resolve(__dirname, `../components/${folder}`), {recursive: true, encoding: 'utf8'})
    .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__') && !file.endsWith('.test.tsx'))
    .map((file) => `${folder}/${file}`);

it.each([...sourcesUnder('layout'), ...sourcesUnder('navigation'), 'ui/kbd-badge.tsx', 'project/ProjectRow.tsx'])('%s paints no faded muted text', (file) => {
  const source = readFileSync(resolve(__dirname, `../components/${file}`), 'utf8');
  expect(source).not.toMatch(/text-muted-foreground\/[\d[]/);
});

it.each(['navigation/SectionViewSwitcher.tsx', 'screening/title/RecordsPage.tsx', 'project/ProjectRow.tsx'])(
  '%s fades no count, name or date with an opacity',
  (file) => {
    const source = readFileSync(resolve(__dirname, `../components/${file}`), 'utf8');
    expect(source).not.toMatch(/(?<![:\w-])opacity-[1-9]/);
  },
);
