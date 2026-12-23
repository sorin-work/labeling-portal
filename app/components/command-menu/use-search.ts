import { useEffect, useState } from 'react';

import { SEARCH_AFTER_MS, type SearchResult } from '~/domain/search';

/** What the server said last, and the query it is the answer to. */
export type SearchAnswer = { query: string; results: SearchResult[] };

const FAILED = 'The search did not answer. Try again, or load the page again.';

/**
 * Asks `/search` while the menu is open: a moment after the last key, and
 * never for two queries at once. The answer to an earlier query is dropped.
 * The last answer stays until the next one is there, so the list does not
 * flicker; `answer.query` says which it is.
 *
 * Plain `fetch` and not a fetcher, as for drafts: a fetcher that fails, or
 * whose session has ended, takes the page away with the work on it.
 */
export function useSearch(open: boolean, query: string, at: string) {
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setAnswer(null);
      setError(null);
      return;
    }
    const asked = new AbortController();
    const ask = async () => {
      let problem = FAILED;
      try {
        const response = await fetch(`/search?${new URLSearchParams({ q: query, at })}`, {
          signal: asked.signal,
        });
        // a redirect means that the session ended and this is the sign-in page
        if (!response.redirected) {
          const body = (await response.json()) as { results?: SearchResult[]; error?: string };
          if (asked.signal.aborted) return;
          if (response.ok && body.results) {
            setAnswer({ query, results: body.results });
            setError(null);
            return;
          }
          if (body.error) problem = body.error;
        }
      } catch {
        // no network, or an answer that is not one of ours
      }
      if (asked.signal.aborted) return;
      setAnswer({ query, results: [] });
      setError(problem);
    };
    const timer = window.setTimeout(() => void ask(), query === '' ? 0 : SEARCH_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      asked.abort();
    };
  }, [open, query, at]);

  return { answer, error };
}
