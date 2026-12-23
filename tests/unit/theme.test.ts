import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseColor } from '~/domain/contrast';
import { isTheme, THEME_COLOR } from '~/domain/theme';

import { blockOf, readPairs, scale, sources, stylesheet, tailwind } from './theme-colors';

// ---------- what a component may not say ----------

type Problem = { line: number; what: string };

/** The utilities that take a colour, with the names of `app/theme.css` as the only ones they may take. */
const UTILITIES =
  'bg|text|border(?:-[xytrblse])?|ring|ring-offset|divide|outline|decoration|placeholder|caret|accent|fill|stroke|shadow|from|via|to';
const FAMILIES =
  'slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';

/** Colours a line of code brings along that do not change with the theme. */
export function forgotten(code: string): Problem[] {
  const problems: Problem[] = [];
  code.split('\n').forEach((text, index) => {
    const note = (what: string) => problems.push({ line: index + 1, what });
    const scaled = new RegExp(
      String.raw`(?<![\w-])((?:[^\s'"\`]+:)?)(${UTILITIES})-(${FAMILIES})-(\d{2,3})(?![\d-])`,
      'g',
    );
    for (const [all, , , family, step] of text.matchAll(scaled)) {
      if (!scale.has(`color-${family}-${step}`)) {
        note(`${all}: ${family}-${step} has no value for dark in app/theme.css`);
      }
    }
    // white is a card and the text on a button. As a line it glares, and black is lost.
    const plain = new RegExp(
      String.raw`(?<![\w-])((?:[^\s'"\`]+:)?)(${UTILITIES})-(white|black)(?![\w-])`,
      'g',
    );
    for (const [all, variant, utility, name] of text.matchAll(plain)) {
      if (variant.includes('dark:')) continue;
      if (name === 'white' && (utility === 'bg' || utility === 'text')) continue;
      note(`${all}: stays ${name} in dark. Use a step of slate`);
    }
    // a colour in the code: `#a1b2c3`, `rgb(...)`, `fill="white"`
    for (const [all] of text.matchAll(/(?<![&\w])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
      note(`${all}: stays the same in dark. Use a class, or paint() of domain/palette.ts`);
    }
    for (const [all] of text.matchAll(/(?<![a-z])(?:rgba?|hsla?|oklch|oklab|hwb)\([^)]*\)?/g)) {
      note(`${all}: stays the same in dark. Use a class, or paint() of domain/palette.ts`);
    }
    for (const [all, , name] of text.matchAll(
      /\b(fill|stroke|stopColor|color|background|backgroundColor|borderColor)(?:=|:\s*)["']([a-z]+)["']/g,
    )) {
      if (['none', 'transparent', 'inherit', 'currentColor'].includes(name)) continue;
      note(`${all}: stays the same in dark. Use a class, or paint() of domain/palette.ts`);
    }
  });
  return problems;
}

/**
 * Colours that are the same in both themes on purpose. An entry is one colour
 * in one file, and one that is no longer there fails too.
 */
const ON_PURPOSE: Array<{ file: string; colors: string[]; why: string }> = [
  {
    file: 'app/components/demo.tsx',
    colors: ['focus-visible:outline-white'],
    why: 'the bar of the demo is dark in both themes',
  },
  {
    file: 'app/components/labeling/bounding-boxes.tsx',
    colors: ['#4f46e5', '#ffffff'],
    why: 'the focus ring and the handles of a box lie on the picture',
  },
  {
    file: 'app/components/task-table/gallery.tsx',
    colors: ['#ffffff'],
    why: 'the edge of a box lies on the picture',
  },
  {
    file: 'app/components/review/diff-view.tsx',
    colors: ['#ffffff', '#047857', '#be123c', '#0f172a'],
    why: 'the boxes and their numbers lie on the picture',
  },
  {
    file: 'app/components/review/decision-bar.tsx',
    colors: ['rgb(15_23_42/0.3)'],
    why: 'a shadow; in dark the line above the bar is enough',
  },
  {
    file: 'app/components/model-runs/part-section.tsx',
    colors: ['rgb(244 63 94 / ${0.06 + 0.16 * (n / most)'],
    why: 'a tint over the card, checked in contrast.test.ts',
  },
];

/** Files of `app/domain` that hold colours, and why that is right. */
const COLORS_IN_DOMAIN: Record<string, string> = {
  'app/domain/contrast.ts': 'reads colours',
  'app/domain/palette.ts': 'has a partner for each, checked in contrast.test.ts',
  'app/domain/theme.ts': 'the colour of the header in both themes',
  'app/domain/task-schema.ts': 'colours of entity types, which are painted with paint()',
  'app/domain/builtin-templates.ts': 'colours of entity types, which are painted with paint()',
  'app/domain/moving/common.ts': 'colours of entity types, which are painted with paint()',
};

describe('colours in the code', () => {
  it('are all on the scale of app/theme.css, or have a partner for dark', () => {
    const used = new Set<string>();
    const wrong = sources('app', ['.ts', '.tsx']).flatMap((path) => {
      const file = path.replaceAll('\\', '/');
      if (COLORS_IN_DOMAIN[file]) return [];
      const allowed = ON_PURPOSE.find((entry) => entry.file === file)?.colors ?? [];
      return forgotten(readFileSync(path, 'utf8')).flatMap(({ line, what }) => {
        const known = allowed.find((color) => what.startsWith(color));
        if (known) used.add(`${file} ${known}`);
        return known ? [] : [`${file}:${line} ${what}`];
      });
    });
    expect(wrong).toEqual([]);
    const listed = ON_PURPOSE.flatMap(({ file, colors }) => colors.map((c) => `${file} ${c}`));
    expect(
      listed.filter((one) => !used.has(one)),
      'no longer in the code',
    ).toEqual([]);
  });

  it('are found in every way they are written', () => {
    const found = (code: string) => forgotten(code).length;
    for (const code of [
      `className="bg-lime-200"`,
      `className="p-2 hover:text-gray-500 mt-1"`,
      `className="border-t-red-600"`,
      `className="bg-black/40"`,
      `className="ring-white"`,
      `<rect fill="#4f46e5" />`,
      `<rect fill="white" />`,
      `style={{ backgroundColor: 'red' }}`,
      'className="shadow-[0_1px_rgb(0_0_0/0.3)]"',
      'style={{ color: `hsl(${n} 50% 50%)` }}',
    ]) {
      expect(found(code), code).toBe(1);
    }
    for (const code of [
      `className="bg-white text-slate-600 hover:bg-indigo-50/60"`,
      `className="bg-indigo-600 text-white"`,
      `className="dark:ring-white"`,
      `<svg fill="none" stroke="currentColor">`,
      `<a href="#main">`,
    ]) {
      expect(found(code), code).toBe(0);
    }
    expect(forgotten('a\nb\n"text-red-500"')).toEqual([
      { line: 3, what: 'text-red-500: red-500 has no value for dark in app/theme.css' },
    ]);
  });
});

// ---------- the stylesheet ----------

describe('app/theme.css', () => {
  it('has Tailwind’s own value for light, so that light is as it was', () => {
    expect(scale.size).toBeGreaterThan(70);
    const other = [...scale].filter(([name, { light }]) => {
      const plain = name.replace(/^(background-|text-)?color-/, '');
      return light !== (plain === 'white' ? '#fff' : tailwind.get(plain));
    });
    expect(other).toEqual([]);
    for (const block of [`[class~='hover:bg-slate-50']:hover`]) {
      expect(readPairs(blockOf(block)).get('color-slate-50')?.light).toBe(tailwind.get('slate-50'));
    }
  });

  it('gives a browser without light-dark() the same light', () => {
    const plain = [...blockOf('@theme').matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)];
    const fills = [...scale].filter(([name]) => !name.startsWith('color-'));
    expect(plain.map(([, name, value]) => [name, value])).toEqual(
      fills.map(([name, { light }]) => [name, light]),
    );
  });

  it('goes from the page to the ink in even steps, in every family', () => {
    const steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
    const lightness = (css: string) => Number(/oklch\(([\d.]+)%/.exec(css)?.[1]);
    for (const family of ['slate', 'indigo', 'rose', 'amber', 'emerald', 'sky']) {
      const dark = steps.map((step) => lightness(scale.get(`color-${family}-${step}`)!.dark));
      expect(dark, family).toEqual([...dark].sort((a, b) => a - b));
    }
  });

  it('colours the browser around the page like the header', () => {
    const header = scale.get('background-color-white')!;
    for (const theme of ['light', 'dark'] as const) {
      const [meant, is] = [parseColor(header[theme])!, parseColor(THEME_COLOR[theme])!];
      for (const part of ['r', 'g', 'b'] as const) {
        expect(Math.abs(meant[part] - is[part]), `${theme} ${part}`).toBeLessThan(1.5 / 255);
      }
    }
  });

  it('is light without a theme: on the product page, and on paper', () => {
    expect(stylesheet).toMatch(/@media print \{\s*\[data-theme\] \{\s*color-scheme: light;/);
    expect(readFileSync('site/app/root.tsx', 'utf8')).not.toContain('data-theme');
  });
});

describe('a theme', () => {
  it('is one of three', () => {
    for (const theme of ['SYSTEM', 'LIGHT', 'DARK']) expect(isTheme(theme)).toBe(true);
    for (const other of ['dark', '', null, undefined, 1, 'toString']) {
      expect(isTheme(other)).toBe(false);
    }
  });
});
