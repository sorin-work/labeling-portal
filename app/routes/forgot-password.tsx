import { data, Form, redirect, useNavigation } from 'react-router';

import { Alert, Button, Field, Input } from '~/components/ui';
import { isMailAddress, RESET_MINUTES } from '~/domain/mail';
import { signInKey } from '~/domain/sign-in-key';
import { getCurrentUser } from '~/lib/auth.server';
import { clientAddress } from '~/lib/client-address.server';
import { notFound } from '~/lib/http';
import { mailOn } from '~/lib/mail.server';
import { forgotAddressLimiter, forgotEmailLimiter, forgotLimiter } from '~/lib/rate-limit.server';
import { askForReset } from '~/models/mail.server';
import { setupOpen } from '~/models/setup.server';

import type { Route } from './+types/forgot-password';

export function meta() {
  return [{ title: 'Forgot your password · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  // without mail this page does not exist
  if (!mailOn()) throw notFound();
  if (await getCurrentUser(request)) throw redirect('/');
  if (await setupOpen()) throw redirect('/setup');
  return null;
}

type ActionData = { sent?: true; error?: string; email?: string };

/**
 * Asks for a link that sets a new password. The answer is the same, and takes
 * the same time, for an email with an account and one without: nothing here
 * looks it up. Both limits count every email alike too.
 */
export async function action({ request, context }: Route.ActionArgs) {
  if (!mailOn()) throw notFound();
  const form = await request.formData();
  const email = signInKey(String(form.get('email') ?? ''));
  if (!isMailAddress(email)) {
    return data<ActionData>(
      { error: 'Enter an email address.', email: email.slice(0, 254) },
      { status: 400 },
    );
  }
  const now = Date.now();
  const address = clientAddress(request, context);
  const here = await forgotAddressLimiter.hit(address, now);
  const mine = await forgotLimiter.hit(email, now, address);
  const limit = !here.allowed ? here : mine;
  if (!limit.allowed) {
    const minutes = Math.ceil(limit.retryAfterSeconds / 60);
    return data<ActionData>(
      {
        error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        email,
      },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    );
  }
  if ((await forgotEmailLimiter.hit(email, now)).allowed) await askForReset(email, new Date(now));
  return data<ActionData>({ sent: true });
}

function focusIt(element: HTMLElement | null) {
  element?.focus();
}

export default function ForgotPassword({ actionData }: Route.ComponentProps) {
  const navigation = useNavigation();
  const result = actionData as ActionData | undefined;
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <h1 className="text-center text-2xl font-semibold">Forgot your password?</h1>
        <p className="mt-1 text-center text-sm text-slate-600">
          We mail you a link that sets a new one.
        </p>
        <div className="mt-8 rounded-lg bg-white p-6 shadow ring-1 ring-slate-200">
          {result?.sent ? (
            // it takes the place of the form, and of the focus in it
            <div tabIndex={-1} ref={focusIt} className="focus:outline-none">
              <Alert tone="success">
                If that email has an account here, a link is on its way. It works once, for{' '}
                {RESET_MINUTES} minutes. If nothing comes, look in the spam folder, or ask an admin
                of your organisation for a new password. At most three mails an hour go to one
                address.
              </Alert>
            </div>
          ) : (
            <Form method="post" className="space-y-4">
              {result?.error && <Alert>{result.error}</Alert>}
              <Field label="Email" htmlFor="email">
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  defaultValue={result?.email}
                  required
                />
              </Field>
              <Button type="submit" className="w-full" disabled={navigation.state !== 'idle'}>
                Send the link
              </Button>
            </Form>
          )}
        </div>
        <p className="mt-4 text-center text-sm">
          <a href="/login" className="text-indigo-700 hover:underline">
            Back to the sign-in page
          </a>
        </p>
      </div>
    </main>
  );
}
