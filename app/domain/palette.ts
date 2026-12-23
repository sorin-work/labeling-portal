/**
 * Colours that are not on the scale of `app/theme.css`: those the interfaces
 * pick when the schema gives none, those people pick, and those of the charts.
 * They are here and not in the components so that
 * `tests/unit/contrast.test.ts` can check them, in light and in dark.
 */

import { luminance, parseColor, type Rgba } from './contrast';

/** Entity types without a colour of their own, in order. Shown at `ENTITY_TINT` over the text's background. */
export const ENTITY_COLORS = ['#f59e0b', '#6366f1', '#10b981', '#ef4444', '#0ea5e9', '#a855f7'];

/** The alpha, as two hex digits, that an entity colour is painted with behind the text. */
export const ENTITY_TINT = '55';

/** Box labels, in order. On a picture they are the same in both themes, as the picture is. */
export const BOX_COLORS = [
  '#ef4444',
  '#3b82f6',
  '#22c55e',
  '#f59e0b',
  '#a855f7',
  '#06b6d4',
  '#ec4899',
];

/** A colour for light and its partner for dark. */
export type Paint = { light: string; dark: string };

/** The parts of a project's cost: the further along, the further from the background. */
export const COST_COLORS: readonly Paint[] = [
  { light: '#312e81', dark: '#e0e7ff' },
  { light: '#4f46e5', dark: '#a5b4fc' },
  { light: '#818cf8', dark: '#6d70f2' },
];

/** The two bars of a chart: all of something, and before it a part, the darker one in both themes. */
export const CHART_ALL: Paint = { light: '#c7d2fe', dark: '#d5dcff' };
export const CHART_PART: Paint = { light: '#4f46e5', dark: '#666de2' };

/** The columns of a chart by day, the lines above and under them, and the day pointed at. */
export const CHART_COLUMN: Paint = { light: '#4f46e5', dark: '#939cf8' };
export const CHART_LINE: Paint = { light: '#e2e8f0', dark: '#343c49' };
export const CHART_BASELINE: Paint = { light: '#94a3b8', dark: '#7d8696' };
export const CHART_POINTED: Paint = { light: '#f1f5f9', dark: '#272f3c' };

/**
 * How light a colour is in dark: enough to be seen on the lightest surface,
 * and not so light that the text on its tint cannot be read.
 */
const DARK_FROM = 0.175;
const DARK_TO = 0.5;

const toHex = (color: Rgba) =>
  `#${[color.r, color.g, color.b]
    .map((part) =>
      Math.round(part * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

const mix = (a: Rgba, b: Rgba, share: number): Rgba => ({
  r: a.r + (b.r - a.r) * share,
  g: a.g + (b.g - a.g) * share,
  b: a.b + (b.b - a.b) * share,
  a: 1,
});

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

/**
 * The partner of a colour somebody picked for a light page. Most stay what they
 * are. A very dark one gets lighter and a very light one darker, by as little as
 * does it, so that it is still taken for the same colour.
 */
export function darkPartner(hex: string): string {
  const color = parseColor(hex);
  if (!color) return hex;
  const now = luminance(color);
  if (now >= DARK_FROM && now <= DARK_TO) return hex;
  const [toward, reached] =
    now < DARK_FROM
      ? [WHITE, (c: Rgba) => luminance(c) >= DARK_FROM]
      : [BLACK, (c: Rgba) => luminance(c) <= DARK_TO];
  let [low, high] = [0, 1];
  for (let i = 0; i < 10; i++) {
    const middle = (low + high) / 2;
    if (reached(mix(color, toward, middle))) high = middle;
    else low = middle;
  }
  return toHex(mix(color, toward, high));
}

/** The style for an element with `paint-bg`, `paint-fill` or `paint-stroke` (theme.css). */
export function paint(color: string | Paint, alpha = ''): Record<`--${string}`, string> {
  const { light, dark } =
    typeof color === 'string' ? { light: color, dark: darkPartner(color) } : color;
  return { '--paint': light + alpha, '--paint-dark': dark + alpha };
}
