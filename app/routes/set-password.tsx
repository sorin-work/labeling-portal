import { data, Form, redirect, useNavigation } from 'react-router';

import { Alert, Button, Field, Input } from '~/components/ui';
import { getCurrentUser } from '~/lib/auth.server';
import { notFound } from '~/lib/http';
import { mailOn } from '~/lib/mail.server';
import { MIN_PASSWORD_LENGTH } from '~/lib/password.server';
import { getSession, sessionStorage } from '~/lib/session.server';
import { readLink, setPasswordByLink } from '~/models/mail.server';

import type { Route } from './+types/set-password';

export function meta() {
  return [{ title: 'Set your password · Labeling Portal' }];
}

/** The address holds the token: nothing keeps this page, and no link from it tells where it was. */
const PRIVATE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

export function headers() {
  return PRIVATE;
}

function tokenOf(request: Request): string {
  return new URL(request.url).searchParams.get('token') ?? '';
}

/**
 * The page a link in a mail leads to. Opening it changes nothing: mail
 * programs and virus scanners follow links before the person does.
 */
export async function loader({ request }: Route.LoaderArgs) {
  if (!mailOn()) throw notFound();
  const link = await readLink(tokenOf(request));
  if (!link) return data({ link: null, minLength: MIN_PASSWORD_LENGTH }, { headers: PRIVATE });
  const current = await getCurrentUser(request);
  return data(
    {
      link: {
        invited: link.purpose === 'INVITE',
        name: link.user.name,
        email: link.user.email,
        /** someone else is signed in here and will be signed out */
        signedInAs: current && current.user.id !== link.user.id ? current.user.email : null,
      },
      minLength: MIN_PASSWORD_LENGTH,
    },
    { headers: PRIVATE },
  );
}

type ActionData = {
  errors?: { password?: string; confirm?: string };
  /** the link stopped working since the page was opened; a 4xx does not load the page again */
  dead?: true;
};

/**
 * Sets the password and leads to the sign-in page. It never signs anybody in:
 * a mailbox is not the second step, and whoever has one on is asked for it
 * there. A session of this browser, whosever it is, ends.
 */
export async function action({ request }: Route.ActionArgs) {
  if (!mailOn()) throw notFound();
  const token = tokenOf(request);
  const form = await request.formData();
  const password = String(form.get('password') ?? '');
  // before the password is looked at: the page then says that the link is dead
  if (!(await readLink(token))) return data<ActionData>({ dead: true }, { status: 410 });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return data<ActionData>(
      { errors: { password: `Use at least ${MIN_PASSWORD_LENGTH} characters.` } },
      { status: 400 },
    );
  }
  if (password !== String(form.get('confirm') ?? '')) {
    return data<ActionData>(
      { errors: { confirm: 'The passwords do not match.' } },
      { status: 400 },
    );
  }
  if (!(await setPasswordByLink(token, password))) {
    return data<ActionData>({ dead: true }, { status: 410 });
  }
  return redirect('/login?password=set', {
    headers: {
      ...PRIVATE,
      'Set-Cookie': await sessionStorage.destroySession(await getSession(request)),
    },
  });
}

export default function SetPassword({ loaderData, actionData }: Route.ComponentProps) {
  const { minLength } = loaderData;
  const result = actionData as ActionData | undefined;
  const link = result?.dead ? null : loaderData.link;
  const errors = result?.errors;
  const navigation = useNavigation();
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm">
        <h1 className="text-center text-2xl font-semibold">
          {!link ? 'This link does not work' : link.invited ? 'Welcome' : 'Set a new password'}
        </h1>
        {link ? (
          <>
            <p className="mt-1 text-center text-sm break-words text-slate-600">
              {link.name}, choose the password for {link.email}.
            </p>
            <Form
              method="post"
              className="mt-8 space-y-4 rounded-lg bg-white p-6 shadow ring-1 ring-slate-200"
            >
              {link.signedInAs && (
                <Alert tone="info">
                  This browser is signed in as {link.signedInAs}. Setting this password signs that
                  account out here.
                </Alert>
              )}
              {/* so a password manager stores it with the right account */}
              <input
                type="hidden"
                name="username"
                autoComplete="username"
                value={link.email}
                readOnly
              />
              <Field
                label="Password"
                htmlFor="password"
                error={errors?.password}
                hint={`At least ${minLength} characters.`}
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
                Set the password
              </Button>
              <p className="text-xs text-slate-500">
                Then you sign in with it.
                {!link.invited && ' Every browser where you are signed in now is signed out.'}
              </p>
            </Form>
          </>
        ) : (
          <div
            role="status"
            className="mt-6 space-y-3 rounded-lg bg-white p-6 text-sm shadow ring-1 ring-slate-200"
          >
            <p>
              It was used already, it is too old, or a newer password was set since. A link works
              once.
            </p>
            <p>
              <a href="/forgot-password" className="text-indigo-700 hover:underline">
                Ask for a new link
              </a>
              , or{' '}
              <a href="/login" className="text-indigo-700 hover:underline">
                sign in
              </a>
              .
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
