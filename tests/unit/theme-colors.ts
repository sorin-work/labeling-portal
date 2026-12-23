import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseColor, type Rgba } from '~/domain/contrast';

/** The colours of `app/theme.css` as the tests read them: each name in light and in dark. */

export type ThemeName = 'light' | 'dark';
export const BOTH: readonly ThemeName[] = ['light', 'dark'];
export type Pair = Record<ThemeName, string>;

export const stylesheet = readFileSync('app/theme.css', 'utf8');

const COLOR = String.raw`(?:#[0-9a-f]+|oklch\([^)]*\))`;

/** Every `--name: light-dark(a, b)` in a piece of the stylesheet. */
export function readPairs(css: string): Map<string, Pair> {
  const found = new Map<string, Pair>();
  const line = new RegExp(
    String.raw`--([a-z0-9-]+):\s*light-dark\(\s*(${COLOR}),\s*(${COLOR})\s*\)`,
    'g',
  );
  for (const [, name, light, dark] of css.matchAll(line)) found.set(name, { light, dark });
  return found;
}

/** What stands between the braces after a selector. */
export function blockOf(selector: string): string {
  const start = stylesheet.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} in app/theme.css`);
  return stylesheet.slice(start, stylesheet.indexOf('}', start));
}

export const scale = readPairs(blockOf(':root'));

/** Tailwind's own palette. */
export const tailwind = new Map<string, string>(
  [
    ...readFileSync('node_modules/tailwindcss/theme.css', 'utf8').matchAll(
      /--color-([a-z]+(?:-\d+)?):\s*([^;]+);/g,
    ),
  ].map((m) => [m[1], m[2]]),
);

const parsed = (css: string): Rgba => {
  const color = parseColor(css);
  if (!color) throw new Error(`cannot read the colour ${css}`);
  return color;
};

/** The colour of `text-<name>`, a ring or a line. */
export function ink(name: string, theme: ThemeName): Rgba {
  // white and black are what they are in both
  const pair = scale.get(`text-color-${name}`) ?? scale.get(`color-${name}`);
  const value = pair?.[theme] ?? (/-/.test(name) ? null : tailwind.get(name));
  if (!value) throw new Error(`${name} is not on the scale of app/theme.css`);
  return parsed(value);
}

/** The colour of `bg-<name>`. */
export function fill(name: string, theme: ThemeName): Rgba {
  const own = scale.get(`background-color-${name}`)?.[theme];
  return parsed(own ?? scale.get(`color-${name}`)?.[theme] ?? '');
}

/** What lies over the page (a menu, a dialog) and a row under the pointer. */
const raised = readPairs(blockOf('.shadow-xl')).get('background-color-white')!;
const pointed = readPairs(blockOf(`[class~='hover:bg-slate-50']:hover`)).get('color-slate-50')!;

/** The surfaces that text and marks without a background of their own can lie on. */
export function surfaces(theme: ThemeName): Array<{ name: string; color: Rgba }> {
  return [
    { name: 'white', color: fill('white', theme) },
    { name: 'slate-50', color: fill('slate-50', theme) },
    { name: 'white, raised', color: parsed(raised[theme]) },
    { name: 'slate-50, under the pointer', color: parsed(pointed[theme]) },
  ];
}

/** The files of a folder with one of these endings. */
export function sources(dir: string, endings: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path, endings);
    return endings.some((ending) => path.endsWith(ending)) ? [path] : [];
  });
}
