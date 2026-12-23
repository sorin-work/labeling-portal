import { LOCAL_PREFIX } from '~/domain/drafts';
import { readRecent, withRecent, type RecentPlace } from '~/domain/search';

/**
 * What somebody opened last, for the search to offer before anything is typed.
 * It stays in the browser, under the person it belongs to: addresses with the
 * names of projects and pages, never what a task says. Signing out removes it.
 */
const RECENT = `${LOCAL_PREFIX}recent:`;

export function loadRecent(user: string): RecentPlace[] {
  try {
    return readRecent(window.localStorage.getItem(RECENT + user));
  } catch {
    return []; // storage can be disabled
  }
}

export function remember(user: string, place: RecentPlace) {
  const list = withRecent(loadRecent(user), place);
  try {
    window.localStorage.setItem(RECENT + user, JSON.stringify(list));
  } catch {
    // storage can be disabled or full; nothing depends on it
  }
}

/** Removes every list in this browser, or all but one person's. */
export function forgetRecent(keep?: string) {
  try {
    const storage = window.localStorage;
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const key of keys) {
      if (key?.startsWith(RECENT) && key !== RECENT + keep) storage.removeItem(key);
    }
  } catch {
    // storage can be disabled
  }
}
