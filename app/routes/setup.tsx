import { data, Form, isRouteErrorResponse, useNavigation } from 'react-router';

import { Alert, Button, Field, Input } from '~/components/ui';
import { clientAddress } from '~/lib/client-address.server';
import { fieldErrors, notFound } from '~/lib/http';
import { MIN_PASSWORD_LENGTH } from '~/lib/password.server';
import { setupLimiter } from '~/lib/rate-limit.server';
import { createUserSession } from '~/lib/session.server';
import {
  announceSetup,
  createFirstOrganization,
  rightSetupCode,
  setupOpen,
  setupSchema,
} from '~/models/setup.server';

import type { Route } from './+types/setup';

export function meta() {
  return [{ title: 'Set up · Labeling Portal' }];
}

/** Here only while there is no organisation; the login page leads here then. */
export async function loader() {
  if (!(await setupOpen())) throw notFound();
  await announceSetup();
  return { minLength: MIN_PASSWORD_LENGTH };
}

type ActionData = { error?: string; errors?: Record<string, string> };

export async function action({ request, context }: Route.ActionArgs) {
  if (!(await setupOpen())) throw notFound();
  const form = await request.formData();
  const parsed = setupSchema.safeParse(Object.fromEntries(form));
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);

  const code = String(form.get('code') ?? '').trim();
  if (!code) {
    return data<ActionData>(
      { errors: { ...errors, code: 'Enter the code from the log.' } },
      { status: 400 },
    );
  }
  // as at the sign-in, the try is counted before the code is looked at, and a
  // right one gives it back: a burst gets no more tries than one at a time
  const address = clientAddress(request, context);
  const tries = await setupLimiter.hit('code', Date.now(), address);
  if (!tries.allowed) {
    const minutes = Math.ceil(tries.retryAfterSeconds / 60);
    return data<ActionData>(
      { error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      { status: 429, headers: { 'Retry-After': String(tries.retryAfterSeconds) } },
    );
  }
  if (!rightSetupCode(code)) {
    return data<ActionData>(
      { errors: { ...errors, code: 'That is not the code in the log.' } },
      { status: 403 },
    );
  }
  await setupLimiter.giveBack('code', address);
  if (!parsed.success) return data<ActionData>({ errors }, { status: 400 });

  const made = await createFirstOrganization(parsed.data);
  if (!made.ok) {
    if (made.reason === 'there') throw notFound();
    return data<ActionData>(
      { errors: { email: 'There is an account with this address already. Use another one.' } },
      { status: 400 },
    );
  }
  return createUserSession(request, made, '/');
}

export default function Setup({ loaderData, actionData }: Route.ComponentProps) {
  const navigation = useNavigation();
  const { error, errors } = (actionData as ActionData | undefined) ?? {};
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-md">
        <h1 className="text-center text-2xl font-semibold">Set up the portal</h1>
        <p className="mt-1 text-center text-sm text-slate-600">
          Make your organisation and its first admin.
        </p>
        <Form
          method="post"
          className="mt-8 space-y-4 rounded-lg bg-white p-6 shadow ring-1 ring-slate-200"
        >
          {error && <Alert>{error}</Alert>}
          <Field label="Code from the server's log" htmlFor="code" error={errors?.code}>
            <Input
              id="code"
              name="code"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="xxxx-xxxx-xxxx"
              className="font-mono"
              aria-describedby="code-where"
              required
            />
            <p id="code-where" className="text-xs text-slate-500">
              The server writes it when it starts. With Docker:{' '}
              <code className="font-mono whitespace-nowrap">docker compose logs app</code>
            </p>
          </Field>
          <Field
            label="Name of the organisation"
            htmlFor="organisation"
            error={errors?.organisation}
          >
            <Input
              id="organisation"
              name="organisation"
              autoComplete="organization"
              maxLength={100}
              required
            />
          </Field>
          <Field label="Your name" htmlFor="name" error={errors?.name}>
            <Input id="name" name="name" autoComplete="name" maxLength={100} required />
          </Field>
          <Field label="Email" htmlFor="email" error={errors?.email} hint="You sign in with it.">
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            error={errors?.password}
            hint={`At least ${loaderData.minLength} characters.`}
          >
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
            />
          </Field>
          <Field label="Repeat the password" htmlFor="confirm" error={errors?.confirm}>
            <Input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
            />
          </Field>
          <Button type="submit" className="w-full" disabled={navigation.state !== 'idle'}>
            Set up
          </Button>
        </Form>
      </div>
    </main>
  );
}

/** Also for whoever had the form open while somebody else sent theirs. */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  if (!isRouteErrorResponse(error) || error.status !== 404) throw error;
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-md text-center">
        <h1 className="text-2xl font-semibold">The portal is set up already</h1>
        <p className="mt-2 text-sm text-slate-600" role="status">
          There is an organisation.{' '}
          <a href="/login" className="text-indigo-700 underline">
            Sign in
          </a>
          , or ask its admin to add you.
        </p>
      </div>
    </main>
  );
}
