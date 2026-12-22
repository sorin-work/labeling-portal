import { createContext, useContext, useEffect, useState } from 'react';

/** False around an interface that is only tried out: it neither reads nor keeps choices. */
export const RememberChoices = createContext(true);

/**
 * A choice (like the active entity type) that carries over to the next task in
 * the same browser tab. Starts with `fallback` so server and client render the
 * same thing, then switches to the remembered value after hydration.
 */
export function useRemembered(key: string, fallback: string, allowed: string[]) {
  const [value, setValue] = useState(fallback);
  const allowedKey = allowed.join('\u0000');
  const remember = useContext(RememberChoices);

  useEffect(() => {
    if (!remember) return;
    try {
      const stored = window.sessionStorage.getItem(key);
      if (stored && allowedKey.split('\u0000').includes(stored)) setValue(stored);
    } catch {
      // storage can be disabled; just use the fallback
    }
  }, [key, allowedKey, remember]);

  const update = (next: string) => {
    setValue(next);
    if (!remember) return;
    try {
      window.sessionStorage.setItem(key, next);
    } catch {
      // ignore
    }
  };
  return [value, update] as const;
}
