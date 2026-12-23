import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  AA_NON_TEXT,
  AA_TEXT,
  contrastRatio,
  over,
  parseColor,
  type Rgba,
} from '~/domain/contrast';
import {
  BOX_COLORS,
  CHART_ALL,
  CHART_BASELINE,
  CHART_COLUMN,
  CHART_PART,
  COST_COLORS,
  darkPartner,
  ENTITY_COLORS,
  ENTITY_TINT,
  paint,
} from '~/domain/palette';

import { BOTH, fill, ink, sources, surfaces, type ThemeName } from './theme-colors';

// ---------- the class names in the code ----------

/** Each quoted string in the code that holds a colour class, with where it is. */
const strings = sources('app', ['.tsx']).flatMap((file) =>
  [...readFileSync(file, 'utf8').matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)]
    .map((m) => ({ file, text: m[2] }))
    .filter(({ text }) => /\b(?:text|bg)-(?:white|black|[a-z]+-\d{2,3})\b/.test(text)),
);

type ColorClass = { variant: string; name: string };
const classesOf = (text: string, kind: 'text' | 'bg'): ColorClass[] =>
  [
    ...text.matchAll(
      new RegExp(`(?:^|\\s)((?:[a-z-]+:)*)${kind}-(white|black|[a-z]+-\\d{2,3})(?=\\s|$)`, 'g'),
    ),
  ].map((m) => ({ variant: m[1], name: m[2] }));

/**
 * Text that sits on a background set further out, on a parent element, and
 * so not in its own class string. Keyed by the file and the text colour, so
 * an exception holds for that one use and not for the colour everywhere.
 */
const ON_PARENT: Array<{ file: string; text: string; on: string[]; where: string }> = [
  {
    file: 'app/components/labeling/label-choices.tsx',
    text: 'indigo-100',
    on: ['indigo-600'],
    where: 'the key cap on a chosen label',
  },
  {
    file: 'app/components/labeling/tree-choices.tsx',
    text: 'indigo-100',
    on: ['indigo-600'],
    where: 'the key cap and the path on a chosen label',
  },
  {
    file: 'app/components/labeling/form.tsx',
    text: 'indigo-100',
    on: ['indigo-600'],
    where: 'the key cap on a chosen option',
  },
  {
    file: 'app/components/labeling/conversation.tsx',
    text: 'indigo-100',
    on: ['indigo-600'],
    where: 'the key cap on a chosen tag',
  },
  {
    file: 'app/components/flash.tsx',
    text: 'slate-300',
    on: ['slate-900'],
    where: 'the button that closes the toast',
  },
  {
    file: 'app/components/flash.tsx',
    text: 'white',
    on: ['slate-900'],
    where: 'the same button when hovered',
  },
  {
    file: 'app/components/demo.tsx',
    text: 'slate-100',
    on: ['slate-900'],
    where: 'the bar of the demo and what can be pressed in it',
  },
  {
    file: 'app/components/demo.tsx',
    text: 'slate-300',
    on: ['slate-900'],
    where: 'what stands before the roles in the same bar',
  },
];

/** States WCAG does not ask contrast of: a control that cannot be used. */
const EXEMPT_VARIANTS = ['disabled:', 'aria-disabled:'];

/** Files whose dark bars and toasts are the same in both themes (`theme-light`). */
const SAME_IN_BOTH = ['app/components/flash.tsx', 'app/components/demo.tsx'];

type Pair = { text: string; bg: string | null; file: string; variant: string; same: boolean };

/**
 * Every text colour on the background it is drawn on (null: any of the surfaces), in every state a
 * class string names (hover, focus, ...). In a state, the text colour and the
 * background are the ones for that state when the string has them, and the
 * plain ones otherwise: a hover background without a hover text colour keeps
 * the plain text colour, and is checked with it.
 */
function pairs(): Pair[] {
  const found = new Map<string, Pair>();
  for (const { file, text } of strings) {
    const backgrounds = classesOf(text, 'bg');
    const colours = classesOf(text, 'text');
    const states = new Set(['', ...[...backgrounds, ...colours].map((c) => c.variant)]);
    for (const variant of states) {
      if (EXEMPT_VARIANTS.includes(variant)) continue;
      const pick = (list: ColorClass[]) => {
        const own = list.filter((c) => c.variant === variant);
        return (own.length > 0 ? own : list.filter((c) => c.variant === '')).map((c) => c.name);
      };
      const fgs = pick(colours);
      if (fgs.length === 0) continue; // the text colour comes from further out
      const bgs = pick(backgrounds);
      for (const fg of fgs) {
        const parent = ON_PARENT.find((p) => p.file === file && p.text === fg);
        const same = SAME_IN_BOTH.includes(file) || /(?:^|\s)theme-light(?:\s|$)/.test(text);
        const on = bgs.length > 0 ? bgs : (parent?.on ?? [null]);
        for (const bg of on) {
          found.set(`${variant}${fg} on ${bg} in ${file}`, { text: fg, bg, file, variant, same });
        }
      }
    }
  }
  return [...found.values()];
}

/** The backgrounds of a pair in a theme. */
const backgrounds = (bg: string | null, theme: ThemeName) =>
  bg === null ? surfaces(theme) : [{ name: bg, color: fill(bg, theme) }];

/** What is under a ratio, in words; `on` are the surfaces of the theme unless it is given. */
function under(
  least: number,
  marks: Array<{ name: string; color: Rgba }>,
  on: Array<{ name: string; color: Rgba }>,
): string[] {
  return marks.flatMap((mark) =>
    on
      .map((bg) => ({ bg, ratio: contrastRatio(mark.color, bg.color) }))
      .filter(({ ratio }) => ratio < least)
      .map(({ bg, ratio }) => `${mark.name} on ${bg.name}: ${ratio.toFixed(2)}`),
  );
}

const read = (css: string) => parseColor(css)!;

describe('colour contrast', () => {
  it('reads the palette and works ratios out the way WCAG does', () => {
    expect(contrastRatio(ink('black', 'light'), ink('white', 'light'))).toBeCloseTo(21, 5);
    // published values for Tailwind v4's slate on white
    expect(contrastRatio(ink('slate-400', 'light'), fill('white', 'light'))).toBeLessThan(3);
    expect(contrastRatio(ink('slate-500', 'light'), fill('white', 'light'))).toBeGreaterThan(4.5);
  });

  it('finds the class strings of the app', () => {
    expect(strings.length).toBeGreaterThan(100);
    expect(pairs().length).toBeGreaterThan(30);
    // a hover background with the plain text colour is checked: the danger button
    expect(pairs()).toContainEqual(
      expect.objectContaining({ variant: 'hover:', text: 'white', file: 'app/components/ui.tsx' }),
    );
  });

  it.each(BOTH)('gives every text colour on its background at least 4.5:1 in %s', (theme) => {
    const failing = pairs().flatMap((p) => {
      const as = p.same ? 'light' : theme;
      const mark = { name: `${p.variant}text-${p.text}`, color: ink(p.text, as) };
      return under(AA_TEXT, [mark], backgrounds(p.bg, as)).map((what) => `${what} (${p.file})`);
    });
    expect(failing).toEqual([]);
  });

  it.each(BOTH)('shows the focus ring at 3:1 or more on every surface in %s', (theme) => {
    // app.css: `outline: 2px solid var(--color-indigo-600)`
    const ring = { name: 'the ring', color: ink('indigo-600', theme) };
    const on = [...surfaces(theme), { name: 'slate-100', color: fill('slate-100', theme) }];
    expect(under(AA_NON_TEXT, [ring], on)).toEqual([]);
    // on the bar of the demo it is not, so the ring there is white
    expect(contrastRatio(ink('indigo-600', 'light'), fill('slate-900', 'light'))).toBeLessThan(
      AA_NON_TEXT,
    );
    const bar = readFileSync('app/components/demo.tsx', 'utf8');
    expect(bar.match(/<button/g)).toHaveLength(bar.match(/\bRING,/g)!.length);
  });

  it('shows what is chosen, and how far something is, at 3:1 in dark', () => {
    const marks = ['ring slate-800', 'ring indigo-600', 'ring indigo-400'].map((name) => ({
      name,
      color: ink(name.split(' ')[1], 'dark'),
    }));
    expect(under(AA_NON_TEXT, marks, surfaces('dark'))).toEqual([]);
    // the filled part of a bar on its track
    const bars = ['indigo-600', 'emerald-500'].map((name) => ({ name, color: fill(name, 'dark') }));
    expect(under(AA_NON_TEXT, bars, surfaces('dark').slice(0, 2))).toEqual([]);
  });

  it.each(BOTH)('keeps entity text readable on the default entity colours in %s', (theme) => {
    // a mark is the entity colour at ENTITY_TINT over the text box (slate-50);
    // its text is slate-900 and the type above it slate-600
    for (const hex of ENTITY_COLORS) {
      const mark = over(read(painted(hex, theme, ENTITY_TINT)), fill('slate-50', theme));
      expect(contrastRatio(ink('slate-900', theme), mark)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrastRatio(ink('slate-600', theme), mark), hex).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('gives any colour somebody can pick a partner that works in dark', () => {
    const steps = ['00', '33', '66', '99', 'cc', 'ff'];
    const all = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    const wrong = [...all, ...ENTITY_COLORS, ...BOX_COLORS].flatMap((hex) => {
      const partner = darkPartner(hex);
      // the square in front of its name
      const square = under(AA_NON_TEXT, [{ name: hex, color: read(partner) }], surfaces('dark'));
      // the text on its tint
      const tint = over(read(`${partner}${ENTITY_TINT}`), fill('slate-50', 'dark'));
      const text = ['slate-600', 'slate-900'].map((name) => ({ name, color: ink(name, 'dark') }));
      return [...square, ...under(AA_TEXT, text, [{ name: `the tint of ${hex}`, color: tint }])];
    });
    expect(wrong).toEqual([]);
  });

  it('leaves the colours the app picks as they are in dark', () => {
    expect([...ENTITY_COLORS, ...BOX_COLORS].filter((hex) => darkPartner(hex) !== hex)).toEqual([]);
    expect(darkPartner('not a colour')).toBe('not a colour');
  });

  it('shows the bars and lines of the charts at 3:1 in dark', () => {
    const on = [
      { name: 'a card', color: fill('white', 'dark') },
      { name: 'the track', color: fill('slate-100', 'dark') },
    ];
    const named = (name: string, { dark }: { dark: string }) => ({ name, color: read(dark) });
    expect(
      under(
        AA_NON_TEXT,
        [
          ...COST_COLORS.map((color, i) => named(`cost ${i}`, color)),
          named('all', CHART_ALL),
          named('part', CHART_PART),
          named('column', CHART_COLUMN),
          named('baseline', CHART_BASELINE),
        ],
        on,
      ),
    ).toEqual([]);
    expect(
      contrastRatio(read(CHART_PART.dark), read(CHART_ALL.dark)),
      'the part before all of it',
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it.each(BOTH)('keeps the counts readable where a model was wrong most, in %s', (theme) => {
    // components/model-runs/part-section.tsx: up to 0.22 of rose over the card
    const most: Rgba = { r: 244 / 255, g: 63 / 255, b: 94 / 255, a: 0.22 };
    const cell = { name: 'the cell', color: over(most, fill('white', theme)) };
    const text = [{ name: 'indigo-700', color: ink('indigo-700', theme) }];
    expect(under(AA_TEXT, text, [cell])).toEqual([]);
  });
});

function painted(hex: string, theme: ThemeName, alpha: string): string {
  return paint(hex, alpha)[theme === 'light' ? '--paint' : '--paint-dark'];
}
