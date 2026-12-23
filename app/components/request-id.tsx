import { createContext, useContext, type ReactNode } from 'react';
import { isRouteErrorResponse } from 'react-router';

/**
 * The id of a request on the error page, which is also on its line in the
 * log. A page the server sent carries the id of its own request in a `meta`
 * tag. When a link inside the app fails, there is no new page: the data comes
 * by `fetch`, the router keeps nothing of the answer but the error, and so
 * the id is taken from the header as the answer comes in.
 */

const Context = createContext<string | null>(null);
/** Around the page on the server, with the id of the request. */
export const RequestId = ({ value, children }: { value: string | null; children: ReactNode }) => (
  <Context value={value}>{children}</Context>
);

const TAG = 'request-id';
const HEADER = 'X-Request-Id';

function usePageId(): string | null {
  const id = useContext(Context);
  if (id !== null || typeof document === 'undefined') return id;
  return document.querySelector<HTMLMetaElement>(`meta[name="${TAG}"]`)?.content ?? null;
}

export function RequestIdTag() {
  const id = usePageId();
  return id === null ? null : <meta name={TAG} content={id} />;
}

/** Of the last fetch of a page's data that ended in an error of the server. */
let failed: string | null = null;
let remembering = false;

const isPageData = (input: RequestInfo | URL): boolean => {
  const address = input instanceof Request ? input.url : String(input);
  return new URL(address, window.location.href).pathname.endsWith('.data');
};

/** In the browser: looks at the header of every answer with the data of a page. */
export function rememberFailedRequests(): void {
  if (typeof window === 'undefined' || remembering || typeof window.fetch !== 'function') return;
  remembering = true;
  const send = window.fetch;
  window.fetch = async (input, init) => {
    const response = await send.call(window, input, init);
    if (response.status >= 500 && isPageData(input)) failed = response.headers.get(HEADER);
    return response;
  };
}

/** What the router makes of every error of the server before it sends it to the browser. */
const FROM_SERVER = 'Unexpected Server Error';

/** Whether an error comes from the server. One of the page itself is in no log. */
function isFromServer(error: unknown): boolean {
  if (isRouteErrorResponse(error)) return error.status >= 500;
  return error instanceof Error && error.message === FROM_SERVER;
}

export function RequestIdNote({ error }: { error: unknown }) {
  const page = usePageId();
  const id = failed ?? page;
  if (id === null || !isFromServer(error)) return null;
  return (
    <p className="mt-4 text-sm text-slate-600">
      If it happens again, tell whoever runs this portal this number:{' '}
      <code className="select-all break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">
        {id}
      </code>
    </p>
  );
}
