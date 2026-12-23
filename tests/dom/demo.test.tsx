import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, createRoutesStub, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffInDemo } from '~/components/demo';
import AppLayout from '~/routes/app-layout';
import Try from '~/routes/try';

import { expectAccessible } from './axe';

const layout = {
  user: { id: 'u1', email: 'pm@demo-1.example', name: 'Priya Natarajan' },
  role: 'REVIEWER' as const,
  orgName: 'Harbor Data Labs',
  flash: null,
  unread: 0,
};

/** A page inside the layout, which says whether it is a demo. */
function open(demo: { endsAt: Date; left: string } | null) {
  const Stub = createRoutesStub([
    {
      id: 'routes/app-layout',
      Component: AppLayout as never,
      loader: () => ({ ...layout, demo }),
      HydrateFallback: () => null,
      children: [
        {
          path: '/',
          Component: () => (
            <>
              <h1>Dashboard</h1>
              <OffInDemo what={['webhooks', 'tokens']}>As always</OffInDemo>
            </>
          ),
        },
      ],
    },
  ]);
  return render(<Stub initialEntries={['/']} />);
}

describe('the bar of the demo', () => {
  it('says who the visitor is and when it goes away', async () => {
    const { container } = open({
      endsAt: new Date('2026-12-24T14:05:00Z'),
      left: 'about 23 hours',
    });
    const bar = await screen.findByRole('region', { name: 'Demo' });
    expect(bar.textContent).toContain('It is deleted in about 23 hours, on 24 Dec, 14:05 UTC.');
    const roles = within(within(bar).getByRole('group', { name: 'See it as' }));
    expect(roles.getAllByRole('button').map((b) => [b.textContent, b.ariaPressed])).toEqual([
      ['Project manager', 'false'],
      ['Annotator', 'false'],
      ['Reviewer', 'true'],
      ['Client', 'false'],
    ]);
    // there is no way back in after signing out
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'End the demo' })).toBeTruthy();
    expect(screen.getByText('Webhooks are off in this demo. API tokens are off in this demo.'));
    expect(screen.queryByText('As always')).toBeNull();
    await expectAccessible(container);
  });

  it('is not there in an ordinary installation', async () => {
    open(null);
    expect(await screen.findByText('As always')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Demo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});

describe('the page that starts one', () => {
  it('says what it is, and when one is over', async () => {
    const Stub = createRoutesStub([
      {
        path: '/try',
        Component: Try as never,
        loader: () => ({ hours: 24, ended: true }),
        HydrateFallback: () => null,
      },
    ]);
    const { container } = render(<Stub initialEntries={['/try']} />);
    expect(await screen.findByRole('button', { name: 'Try it' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Your demo is over');
    await expectAccessible(container);
  });
});

describe('the button on the product site', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function site(address: string | undefined) {
    vi.stubEnv('VITE_DEMO_URL', address);
    vi.resetModules();
    const { default: Home } = await import('../../site/app/routes/home');
    return render(
      <RouterProvider router={createMemoryRouter([{ path: '/', element: <Home /> }])} />,
    );
  }

  it('leads to the demo that was named at build time', async () => {
    await site('https://demo.example.com/');
    expect(screen.getByRole('link', { name: 'Try it' }).getAttribute('href')).toBe(
      'https://demo.example.com/try',
    );
  });

  it('is not there without one', async () => {
    await site(undefined);
    expect(screen.queryByRole('link', { name: 'Try it' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Run it yourself' })).toBeTruthy();
  });
});
