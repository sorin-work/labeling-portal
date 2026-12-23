import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoutesStub, Link } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandMenu } from '~/components/command-menu';
import { ThemeChoice, ThemeTags, useTheme } from '~/components/theme';
import type { Theme } from '~/domain/theme';

import { expectAccessible } from './axe';

/** What the server keeps, what was posted to it, and how it answers. */
let kept: Theme;
let posted: string[];
let answer: () => Promise<Response>;
// what is chosen in a tab is kept beside React, by person: each test is somebody else
let person = 0;

beforeEach(() => {
  person += 1;
  kept = 'SYSTEM';
  posted = [];
  answer = async () => Response.json({ ok: true });
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    if (String(address).startsWith('/search')) {
      return Response.json({
        results: [{ group: 'you', label: 'Dark theme', to: '/theme', post: { theme: 'DARK' } }],
      });
    }
    expect(address).toBe('/theme');
    const theme = (init.body as FormData).get('theme') as Theme;
    posted.push(theme);
    const response = await answer();
    if (response.ok) kept = theme;
    return response;
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Stands for the root, which writes the theme into `<html>`. */
function Shown() {
  return <output data-testid="shown">{useTheme().theme}</output>;
}

async function open() {
  const user = `u${person}`;
  const Stub = createRoutesStub([
    {
      id: 'routes/app-layout',
      path: '/',
      loader: () => ({ user: { id: user }, theme: kept }),
      HydrateFallback: () => null,
      Component: () => (
        <main>
          <Shown />
          <CommandMenu user={user} />
          <ThemeChoice />
          <Link to="/?again">Again</Link>
        </main>
      ),
    },
  ]);
  render(<Stub />);
  await screen.findByTestId('shown');
}

const shown = () => screen.getByTestId('shown').textContent;
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;

describe('light or dark', () => {
  it('changes with the click and is kept, without a button', async () => {
    await open();
    expect(shown()).toBe('SYSTEM');
    expect(radio('As my system has it').checked).toBe(true);
    await expectAccessible();

    await userEvent.setup().click(radio('Dark'));
    expect(shown()).toBe('DARK');
    expect(radio('Dark').checked).toBe(true);
    await waitFor(() => expect(posted).toEqual(['DARK']));
    expect(screen.queryByText(/could not be saved/)).toBeNull();
  });

  it('keeps the last of several quick choices', async () => {
    let let_go = () => {};
    const held = new Promise<void>((resolve) => (let_go = resolve));
    answer = async () => {
      await held;
      return Response.json({ ok: true });
    };
    await open();
    const user = userEvent.setup();
    await user.click(radio('Dark'));
    await user.click(radio('As my system has it'));
    await user.click(radio('Light'));
    expect(shown()).toBe('LIGHT');
    await act(async () => let_go());
    // one at a time and in order; the one between them was never sent
    await waitFor(() => expect(posted).toEqual(['DARK', 'LIGHT']));
    expect(shown()).toBe('LIGHT');
  });

  it('says so when it could not be saved, and holds in this tab', async () => {
    answer = async () => Promise.reject(new TypeError('no network'));
    await open();
    await userEvent.setup().click(radio('Dark'));
    expect(await screen.findByText(/could not be saved/)).toBeTruthy();
    expect(shown()).toBe('DARK');
  });

  it('follows the server again once that says something new', async () => {
    await open();
    const user = userEvent.setup();
    await user.click(radio('Dark'));
    await waitFor(() => expect(posted).toEqual(['DARK']));
    // chosen in another browser meanwhile
    kept = 'LIGHT';
    await user.click(screen.getByRole('link', { name: 'Again' }));
    await waitFor(() => expect(shown()).toBe('LIGHT'));
  });

  it('is an action of the search that leaves the page as it is', async () => {
    await open();
    const user = userEvent.setup();
    await user.keyboard('{Control>}k{/Control}');
    await user.click(await screen.findByRole('option', { name: 'Dark theme' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shown()).toBe('DARK');
    await waitFor(() => expect(posted).toEqual(['DARK']));
  });

  it('follows the system for who is not signed in', () => {
    const Stub = createRoutesStub([{ path: '/', Component: Shown }]);
    render(<Stub />);
    expect(shown()).toBe('SYSTEM');
  });

  it('tells the browser what to paint around the page', () => {
    const tags = (theme: Theme) => {
      const { container, unmount } = render(<ThemeTags theme={theme} />);
      // React puts them into the head
      const all = [...document.querySelectorAll('meta'), ...container.querySelectorAll('meta')];
      const said = [...new Set(all)].map(
        (m) => `${m.name} ${m.getAttribute('media') ?? ''} ${m.content}`,
      );
      unmount();
      return said;
    };
    expect(tags('DARK')).toEqual(['color-scheme  dark', 'theme-color  #141a24']);
    expect(tags('LIGHT')).toEqual(['color-scheme  light', 'theme-color  #ffffff']);
    expect(tags('SYSTEM')).toEqual([
      'color-scheme  light dark',
      'theme-color (prefers-color-scheme: light) #ffffff',
      'theme-color (prefers-color-scheme: dark) #141a24',
    ]);
  });
});
