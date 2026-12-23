import { useEffect } from 'react';
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';

import { RequestIdNote, RequestIdTag, rememberFailedRequests } from '~/components/request-id';
import { ThemeTags, useTheme } from '~/components/theme';

import type { Route } from './+types/root';
import './app.css';

rememberFailedRequests();

export function Layout({ children }: { children: React.ReactNode }) {
  // Buttons, keys and pointer drags of a page work once React has taken it
  // over. This says so on <html>, after the effects of everything inside it,
  // which is what the browser tests wait for before they touch a page.
  useEffect(() => {
    document.documentElement.dataset.ready = 'true';
  }, []);
  const { theme } = useTheme();
  return (
    <html lang="en" data-theme={theme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <ThemeTags theme={theme} />
        <RequestIdTag />
        <Meta />
        <Links />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = 'Something went wrong';
  let details = 'An unexpected error occurred.';
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? 'Page not found' : `Error ${error.status}`;
    details = error.status === 404 ? 'The page you asked for does not exist.' : error.statusText;
  } else if (import.meta.env.DEV && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-2xl font-semibold">{message}</h1>
      <p className="mt-2 text-slate-600">{details}</p>
      <RequestIdNote error={error} />
      {stack && (
        <pre className="theme-light mt-6 overflow-x-auto rounded bg-slate-900 p-4 text-xs text-slate-100">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
