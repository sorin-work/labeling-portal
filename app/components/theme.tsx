import { useSyncExternalStore } from 'react';
import { useRouteLoaderData } from 'react-router';

import { THEME_COLOR, THEME_NAMES, THEMES, type Theme } from '~/domain/theme';
import type { loader as layoutLoader } from '~/routes/app-layout';
import type { loader as notFoundLoader } from '~/routes/not-found';

import { Card } from './ui';

/**
 * What was chosen in this tab. It counts from the click on, without waiting for
 * the server, and until the server says something else than it did before it.
 */
type Chosen = {
  user: string;
  theme: Theme;
  /** what the server had said */
  instead: Theme;
  state: 'saving' | 'saved' | 'failed';
};

let chosen: Chosen | null = null;
const listeners = new Set<() => void>();
// one save at a time, in the order they were made: the last one is what stays
let queue: Promise<void> = Promise.resolve();

function set(next: Chosen) {
  chosen = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

async function save(theme: Theme): Promise<boolean> {
  const body = new FormData();
  body.set('theme', theme);
  try {
    const response = await fetch('/theme', { method: 'POST', body, keepalive: true });
    return response.ok && !response.redirected;
  } catch {
    return false;
  }
}

/** The theme of the person who is signed in, and the way to another one. */
export function useTheme() {
  const frame = useRouteLoaderData<typeof layoutLoader>('routes/app-layout');
  const lost = useRouteLoaderData<typeof notFoundLoader>('routes/not-found');
  const here = useSyncExternalStore(
    subscribe,
    () => chosen,
    () => null,
  );
  // signed out: as the system has it
  const kept = frame?.theme ?? lost?.theme ?? 'SYSTEM';
  const own =
    here && here.user === frame?.user.id && (here.state === 'saving' || here.instead === kept)
      ? here
      : null;
  return {
    theme: own?.theme ?? kept,
    failed: own?.state === 'failed',
    choose: (theme: Theme) => {
      if (!frame) return;
      const mine: Chosen = { user: frame.user.id, theme, instead: kept, state: 'saving' };
      set(mine);
      queue = queue.then(async () => {
        // a newer choice is waiting
        if (chosen !== mine) return;
        const saved = await save(theme);
        if (chosen === mine) set({ ...mine, state: saved ? 'saved' : 'failed' });
      });
    },
  };
}

/** For `<head>`: what the browser paints before the stylesheet is there, and around the page. */
export function ThemeTags({ theme }: { theme: Theme }) {
  if (theme !== 'SYSTEM') {
    const name = theme === 'DARK' ? 'dark' : 'light';
    return (
      <>
        <meta name="color-scheme" content={name} />
        <meta name="theme-color" content={THEME_COLOR[name]} />
      </>
    );
  }
  return (
    <>
      <meta name="color-scheme" content="light dark" />
      {(['light', 'dark'] as const).map((name) => (
        <meta
          key={name}
          name="theme-color"
          media={`(prefers-color-scheme: ${name})`}
          content={THEME_COLOR[name]}
        />
      ))}
    </>
  );
}

/** On the account page. A choice is seen and kept at once, so there is no button to save it. */
export function ThemeChoice() {
  const { theme, failed, choose } = useTheme();
  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
        Light or dark
      </h2>
      <p className="mb-3 text-sm text-slate-600">
        It holds for you in every browser. Pictures in tasks look the same in both.
      </p>
      <fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <legend className="sr-only">Light or dark</legend>
        {THEMES.map((one) => (
          <label key={one} className="flex items-center gap-2">
            <input
              type="radio"
              name="theme"
              value={one}
              checked={theme === one}
              onChange={() => choose(one)}
            />
            {THEME_NAMES[one]}
          </label>
        ))}
      </fieldset>
      <p role="status" className="text-sm text-rose-700">
        {failed && 'This could not be saved. It holds until you reload the page.'}
      </p>
    </Card>
  );
}
