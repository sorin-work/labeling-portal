import type { ReactNode } from 'react';
import { Form, useRouteLoaderData } from 'react-router';

import { DEMO_OFF, DEMO_ROLES, type DemoOff } from '~/domain/public-demo';
import { formatDateTime } from '~/lib/format';
import { ROLE_LABELS } from '~/lib/permissions';
import type { loader as layoutLoader } from '~/routes/app-layout';

import { Alert, cx } from './ui';
import { beforeSignOut } from './use-draft-save';

/** Whether the page is seen by a visitor of the public demo. Says nothing the server relies on. */
export function useInDemo(): boolean {
  return Boolean(useRouteLoaderData<typeof layoutLoader>('routes/app-layout')?.demo);
}

/** Says that something on the list is off here; anywhere else it is what is inside. */
export function OffInDemo({ what, children }: { what: DemoOff | DemoOff[]; children?: ReactNode }) {
  if (!useInDemo()) return children;
  return (
    <Alert tone="info">
      {[what]
        .flat()
        .map((one) => DEMO_OFF[one])
        .join(' ')}
    </Alert>
  );
}

/** The ring of app.css is too dark for the bar. */
const RING = 'focus-visible:outline-white!';

/** The bar above every page of a demo: whose eyes to see it with, and when it goes away. */
export function DemoBar({ role, endsAt, left }: { role: string; endsAt: Date; left: string }) {
  return (
    <section aria-label="Demo" className="theme-light bg-slate-900 text-sm text-slate-100">
      <div className="page-width mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <p className="min-w-0 grow">
          Your own demo. It is deleted in {left}, on {formatDateTime(endsAt)}.
        </p>
        <Form
          method="post"
          action="/try"
          onSubmit={beforeSignOut}
          className="flex flex-wrap items-center gap-1"
        >
          <input type="hidden" name="intent" value="switch" />
          <span id="demo-as" className="mr-1 text-slate-300">
            See it as
          </span>
          <span role="group" aria-labelledby="demo-as" className="flex flex-wrap gap-1">
            {DEMO_ROLES.map((one) => (
              <button
                key={one}
                name="role"
                value={one}
                aria-pressed={one === role}
                className={cx(
                  'rounded-md px-2 py-1 font-medium',
                  RING,
                  one === role ? 'bg-white text-slate-900' : 'text-slate-100 hover:bg-slate-700',
                )}
              >
                {ROLE_LABELS[one]}
              </button>
            ))}
          </span>
        </Form>
        <Form
          method="post"
          action="/try"
          onSubmit={(event) => {
            if (!confirm('End the demo and delete everything in it?')) event.preventDefault();
            else beforeSignOut();
          }}
        >
          <button
            name="intent"
            value="end"
            className={cx(
              RING,
              'rounded-md px-2 py-1 text-slate-100 underline underline-offset-2 hover:bg-slate-700',
            )}
          >
            End the demo
          </button>
        </Form>
      </div>
    </section>
  );
}
