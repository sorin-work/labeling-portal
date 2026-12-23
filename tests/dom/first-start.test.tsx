import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoutesStub, data } from 'react-router';
import { describe, expect, it } from 'vitest';

import { StartList } from '~/components/start-list';
import type { StartListData } from '~/models/start-list.server';
import Setup, { ErrorBoundary } from '~/routes/setup';

import { expectAccessible } from './axe';
import { renderPage } from './render';

function setupPage(loader: () => unknown, action?: () => unknown) {
  const Stub = createRoutesStub([
    {
      path: '/setup',
      Component: Setup as never,
      ErrorBoundary: ErrorBoundary as never,
      loader,
      action,
    },
  ]);
  return render(<Stub initialEntries={['/setup']} />);
}

const gone = () => {
  throw new Response('Not found', { status: 404 });
};

async function fillIn() {
  await userEvent.type(await screen.findByLabelText("Code from the server's log"), 'abcd');
  await userEvent.type(screen.getByLabelText('Name of the organisation'), 'Acme');
  await userEvent.type(screen.getByLabelText('Your name'), 'Ada');
  await userEvent.type(screen.getByLabelText('Email'), 'ada@example.test');
  await userEvent.type(screen.getByLabelText('Password'), 'long-enough');
  await userEvent.type(screen.getByLabelText('Repeat the password'), 'long-enough');
  await userEvent.click(screen.getByRole('button', { name: 'Set up' }));
}

describe('the setup page', () => {
  it('says what is wrong next to the field and keeps what was typed', async () => {
    setupPage(
      () => ({ minLength: 8 }),
      () => data({ errors: { code: 'That is not the code in the log.' } }, { status: 403 }),
    );
    await screen.findByRole('heading', { name: 'Set up the portal' });
    await expectAccessible();
    await fillIn();
    expect((await screen.findByRole('alert')).textContent).toMatch(/not the code in the log/);
    expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Ada');
    await expectAccessible();
  });

  it('tells whoever was second that there is an organisation', async () => {
    setupPage(() => ({ minLength: 8 }), gone);
    await fillIn();
    expect(
      await screen.findByRole('heading', { name: 'The portal is set up already' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    await expectAccessible();
  });
});

describe('the first steps', () => {
  const show = (list: StartListData, action?: () => unknown) =>
    renderPage({
      path: '/',
      url: '/',
      Component: () => <StartList list={list} />,
      loaderData: null,
      action,
    });

  it('link to each step, and to the import once there is a project', async () => {
    const { unmount } = show({ people: false, project: false, import: false, into: null });
    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByRole('link').getAttribute('href')).toBe('/people');
    expect(within(items[1]).getByRole('link').getAttribute('href')).toBe('/projects/new');
    expect(within(items[2]).queryByRole('link')).toBeNull();
    expect(screen.queryByText('(done)')).toBeNull();
    await expectAccessible();
    unmount();

    show({ people: true, project: true, import: false, into: { id: 'p1', name: 'Reviews' } });
    const link = await screen.findByRole('link', { name: 'Import a file into Reviews' });
    expect(link.getAttribute('href')).toBe('/projects/p1/batches/new');
    expect(screen.getAllByText('(done)')).toHaveLength(2);
    await expectAccessible();
  });

  it('keep the focus on the page when they are put away', async () => {
    show({ people: true, project: true, import: true, into: null }, () => null);
    await userEvent.click(await screen.findByRole('button', { name: 'Put this list away' }));
    expect(document.activeElement).toBe(document.getElementById('main'));
  });
});
