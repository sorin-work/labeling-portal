import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoutesStub } from 'react-router';
import { describe, expect, it } from 'vitest';

import type { InviteView, PeopleMailData } from '~/components/people-mail';
import { mailableKinds } from '~/domain/mail';
import { ROLES } from '~/lib/permissions';
import Account, { type loader as accountLoader } from '~/routes/account';
import ForgotPassword from '~/routes/forgot-password';
import Login from '~/routes/login';
import People, { type loader as peopleLoader } from '~/routes/people';
import SetPassword from '~/routes/set-password';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-12-20T10:00:00Z');
const MAIL_ON: PeopleMailData = { on: true, from: 'labels@example.test', hour: 6, trouble: null };

/** A page outside the app layout, as the sign-in page is. */
function renderBare(
  path: string,
  Component: unknown,
  loaderData: unknown,
  action?: () => unknown,
  search = '',
) {
  const Stub = createRoutesStub([
    { path, Component: Component as never, loader: () => loaderData, action },
  ]);
  return render(<Stub initialEntries={[path + search]} />);
}

function people(mail: PeopleMailData, invites: InviteView[] = []) {
  const loaderData: Data<typeof peopleLoader> = {
    me: 'u1',
    mail,
    twoStepRequired: false,
    people: [
      {
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.test',
        invite: null,
        twoStep: true,
        role: 'ADMIN',
        joinedAt: at,
      },
      ...invites.map((invite, i) => ({
        id: `n${i}`,
        name: `New ${i}`,
        email: `new${i}@example.test`,
        invite,
        twoStep: false,
        role: 'ANNOTATOR' as const,
        joinedAt: at,
      })),
    ],
  };
  return renderPage({ path: '/people', url: '/people', Component: People, loaderData });
}

describe('the people page', () => {
  it('is as it was without a mail server', async () => {
    people(null);
    const field = await screen.findByLabelText('Temporary password');
    expect((field as HTMLInputElement).required).toBe(true);
    expect(screen.queryByText('Mail')).toBeNull();
    expect(screen.queryByText(/invit/i)).toBeNull();
  });

  it('says why mail is off', async () => {
    people({ on: false, reason: 'PUBLIC_URL is missing.' });
    expect(await screen.findByText(/Mail is off.*PUBLIC_URL is missing/)).toBeTruthy();
    expect((screen.getByLabelText('Temporary password') as HTMLInputElement).required).toBe(true);
    await expectAccessible();
  });

  it('invites by default, for every role there is, and can take a password instead', async () => {
    people(MAIL_ON);
    const invite = await screen.findByRole('radio', { name: /Mail them an invitation/ });
    expect((invite as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByLabelText('Temporary password')).toBeNull();
    expect(within(screen.getByLabelText('Role')).getAllByRole('option')).toHaveLength(ROLES.length);
    await expectAccessible();
    await userEvent.click(screen.getByRole('radio', { name: /Set a password for them/ }));
    expect((screen.getByLabelText('Temporary password') as HTMLInputElement).required).toBe(true);
  });

  it('shows how each invitation stands', async () => {
    people(
      {
        on: true,
        from: 'labels@example.test',
        hour: 6,
        trouble: { at, again: true, error: 'No.' },
      },
      [
        { state: 'waiting', error: null },
        { state: 'open', until: at },
        { state: 'failed', error: 'The mail server refused the address.' },
        { state: 'over' },
      ],
    );
    expect(await screen.findByText(/on its way/)).toBeTruthy();
    expect(screen.getByText(/The link works until/)).toBeTruthy();
    expect(screen.getByText(/refused the address/)).toBeTruthy();
    expect(screen.getByText(/the link no longer works/)).toBeTruthy();
    expect(screen.getByText(/did not go out yet and is tried again/)).toBeTruthy();
    // not for the one that is on its way
    expect(screen.getAllByRole('button', { name: /Send invitation again to New/ })).toHaveLength(3);
    await expectAccessible();
  });
});

describe('the pages of a link', () => {
  it('forgot password says the same for everyone and moves the focus to it', async () => {
    renderBare('/forgot-password', ForgotPassword, null, () => ({ sent: true }));
    await userEvent.type(await screen.findByLabelText('Email'), 'ann@example.test');
    await expectAccessible();
    await userEvent.click(screen.getByRole('button', { name: 'Send the link' }));
    const answer = await screen.findByText(/If that email has an account/);
    expect(document.activeElement).toBe(answer.parentElement);
    expect(screen.queryByText(/ann@example.test/)).toBeNull();
    await expectAccessible();
  });

  const link = { invited: true, name: 'Ann', email: 'ann@example.test', signedInAs: null };

  it('sets a password, with the errors at the fields', async () => {
    renderBare('/set-password', SetPassword, { link, minLength: 8 }, () => ({
      errors: { confirm: 'The passwords do not match.' },
    }));
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Password'), 'one-password');
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'another');
    await userEvent.click(screen.getByRole('button', { name: 'Set the password' }));
    expect((await screen.findByRole('alert')).textContent).toContain('do not match');
    await expectAccessible();
  });

  it('says that the link is dead, also when it died after the page was opened', async () => {
    renderBare('/set-password', SetPassword, { link, minLength: 8 }, () => ({ dead: true }));
    await userEvent.type(await screen.findByLabelText('Password'), 'one-password');
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'one-password');
    await userEvent.click(screen.getByRole('button', { name: 'Set the password' }));
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ask for a new link' }).getAttribute('href')).toBe(
      '/forgot-password',
    );
    await expectAccessible();
  });
});

describe('the sign-in page', () => {
  it('has the link only with mail on', async () => {
    const { unmount } = renderBare('/login', Login, { showDemoLogins: false, mail: false });
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText(/Forgot/)).toBeNull();
    unmount();
    renderBare('/login', Login, { showDemoLogins: false, mail: true }, undefined, '?password=set');
    expect(await screen.findByRole('link', { name: 'Forgot your password?' })).toBeTruthy();
    expect(screen.getByText(/Your password is set/)).toBeTruthy();
    await expectAccessible();
  });
});

describe('the account page', () => {
  it('offers a choice per kind of notification', async () => {
    const loaderData: Data<typeof accountLoader> = {
      user: { id: 'u1', name: 'Ann', email: 'ann@example.test' },
      role: 'ANNOTATOR',
      tokens: [],
      activeTokens: [],
      lifetimes: [30, 90, 365],
      teams: [],
      mail: {
        dailyAt: '06:00 UTC',
        kinds: mailableKinds((c) => c === 'annotate').map((kind) => ({ kind, choice: 'daily' })),
      },
      twoStep: {
        enabledAt: null,
        recoveryCodesLeft: 0,
        required: false,
        mustSetUp: false,
        setup: null,
        recoveryUsed: false,
      },
    };
    renderPage({ path: '/account', url: '/account', Component: Account, loaderData });
    const choice = await screen.findByLabelText('Work sent back');
    expect((choice as HTMLSelectElement).value).toBe('daily');
    expect(within(choice).getAllByRole('option')).toHaveLength(3);
    // the scopes of a token do mention it, for managers
    const labels = screen
      .getAllByRole('combobox')
      .map((field) => (field as HTMLSelectElement).labels[0]?.textContent);
    expect(labels.join()).not.toMatch(/gold/i);
    await expectAccessible();
  });
});
