/**
 * Light, dark, or as the person's system has it. The choice is kept on the
 * account, and the server writes it into `<html data-theme>`, so the first paint
 * is right. What the colours are is in `app/theme.css`.
 */

export const THEMES = ['SYSTEM', 'LIGHT', 'DARK'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_NAMES: Record<Theme, string> = {
  SYSTEM: 'As my system has it',
  LIGHT: 'Light',
  DARK: 'Dark',
};

export function isTheme(value: unknown): value is Theme {
  return (THEMES as readonly unknown[]).includes(value);
}

/** What a phone paints around the page: the colour of the header, `bg-white`. */
export const THEME_COLOR = { light: '#ffffff', dark: '#141a24' } as const;

/** What the search in the header finds: the name, and other words for it. */
export const THEME_SEARCH: Record<Theme, { label: string; also: string }> = {
  SYSTEM: { label: 'Light or dark as my system has it', also: 'theme mode automatic' },
  LIGHT: { label: 'Light theme', also: 'mode bright appearance' },
  DARK: { label: 'Dark theme', also: 'mode night appearance' },
};
