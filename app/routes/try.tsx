import { data, Form, redirect, useNavigation } from 'react-router';

import { Alert, Button } from '~/components/ui';
import { addressBlock, DEMO_HOURS, readDemoRole } from '~/domain/public-demo';
import { getCurrentUser, requireUser } from '~/lib/auth.server';
import { clientAddress } from '~/lib/client-address.server';
import { publicDemo } from '~/lib/env.server';
import { badRequest, notFound } from '~/lib/http';
import { demoStartLimiter } from '~/lib/public-demo.server';
import { createUserSession, destroyUserSession, getSession } from '~/lib/session.server';
import { demoPerson, endDemo, startDemo, type StartedDemo } from '~/models/public-demo.server';

import type { Route } from './+types/try';

export function meta() {
  return [{ title: 'Try it · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  if (!publicDemo()) throw notFound();
  if (await getCurrentUser(request)) throw redirect('/');
  // a browser that had a demo and no longer has one
  const session = await getSession(request);
  return { hours: DEMO_HOURS, ended: Boolean(session.get('userId')) };
}

const NOT_STARTED: Record<Extract<StartedDemo, { ok: false }>['reason'], string> = {
  full: 'As many people as it holds are trying the demo right now. Come back in an hour or so.',
  none_ready: 'The next demo is being made. Try again in a minute.',
  off: 'The demo is closed right now.',
};

/**
 * Starts a demo, changes who the visitor is in it, and ends it. Nothing here
 * takes an id: whose organisation it is comes from the session, so a visitor
 * can only become somebody of their own.
 */
export async function action({ request, context }: Route.ActionArgs) {
  if (!publicDemo()) throw notFound();
  const form = await request.formData();
  switch (form.get('intent')) {
    case 'start':
      return start(request, context);
    case 'switch': {
      const { membership } = await requireUser(request, { clients: true });
      const role = readDemoRole(form.get('role'));
      const person = role && (await demoPerson(membership.orgId, role));
      if (!person) throw badRequest('Unknown role');
      return signIn(request, membership.orgId, person);
    }
    case 'end': {
      const { membership } = await requireUser(request, { clients: true });
      await endDemo(membership.orgId);
      return destroyUserSession(request);
    }
    default:
      throw badRequest('Unknown action');
  }
}

const signIn = (request: Request, orgId: string, who: { id: string; sessionVersion: number }) =>
  createUserSession(request, { userId: who.id, orgId, v: who.sessionVersion }, '/');

async function start(request: Request, context: Route.ActionArgs['context']) {
  // a second press goes on with the demo that is there
  if (await getCurrentUser(request)) throw redirect('/');
  const address = addressBlock(clientAddress(request, context));
  const counted = await demoStartLimiter.hit(address);
  if (!counted.allowed) {
    const minutes = Math.ceil(counted.retryAfterSeconds / 60);
    return data(
      {
        error: `Many demos were started from your address. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      },
      { status: 429, headers: { 'Retry-After': String(counted.retryAfterSeconds) } },
    );
  }
  const started = await startDemo();
  if (!started.ok) {
    await demoStartLimiter.giveBack(address);
    return data(
      { error: NOT_STARTED[started.reason] },
      { status: 503, headers: { 'Retry-After': started.reason === 'full' ? '3600' : '60' } },
    );
  }
  const manager = await demoPerson(started.orgId, 'PROJECT_MANAGER');
  if (!manager) throw new Error('A demo without its manager');
  return signIn(request, started.orgId, manager);
}

export default function Try({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== 'idle';
  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <h1 className="text-2xl font-semibold">Try Labeling Portal</h1>
      <div className="mt-6 space-y-4 rounded-lg bg-white p-6 text-slate-700 shadow ring-1 ring-slate-200">
        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {loaderData.ended && !actionData && (
          <Alert tone="info">Your demo is over, and what was in it is deleted.</Alert>
        )}
        <p>
          You get an organisation of your own with projects, people and work in it. You start as its
          project manager. With the bar on top you can also be an annotator, a reviewer or a client.
        </p>
        <p>
          No account and no address. Only this browser gets in, and after {loaderData.hours} hours
          everything is deleted. All the same, type nothing you would not want to lose or have seen.
        </p>
        <p>
          Off here: mail, webhooks, API tokens, the language model, passwords, adding people,
          pictures from elsewhere and large imports.
        </p>
        <Form method="post">
          <Button name="intent" value="start" disabled={busy}>
            {busy ? 'Starting…' : 'Try it'}
          </Button>
        </Form>
      </div>
    </main>
  );
}
