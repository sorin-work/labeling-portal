import { Link } from 'react-router';

/**
 * From the notice on a labeling page to the page that says what is new. The
 * unsaved answer is kept on the way out like on every link, and that page
 * leads back.
 */
export function WhatChangedLink({ to }: { to: string }) {
  return (
    <Link
      to={to}
      className="ml-2 mt-2 inline-flex min-h-6 items-center rounded-md px-3 py-2 text-sm font-medium text-indigo-700 underline hover:text-indigo-900"
    >
      See what changed
    </Link>
  );
}
