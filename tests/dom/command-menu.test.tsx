import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoutesStub, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandMenu } from '~/components/command-menu';
import { forgetRecent, loadRecent, remember } from '~/components/command-menu/recent';
import { LabelingInterface } from '~/components/labeling';
import { beforeSignOut } from '~/components/use-draft-save';
import type { SearchResult } from '~/domain/search';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';

const PAUSE: SearchResult = {
  group: 'here',
  label: 'Pause this project',
  detail: 'Reviews',
  to: '/projects/p1/settings',
  post: { intent: 'pause' },
  confirm: 'Nobody can claim new tasks.',
};
const QUALITY: SearchResult = {
  group: 'here',
  label: 'Quality',
  detail: 'Reviews',
  to: '/projects/p1/quality',
};
const TASK: SearchResult = {
  group: 'tasks',
  label: 'Task 12',
  detail: 'Reviews',
  note: 'row-0012',
  to: '/projects/p1/tasks/t12',
};

/** What the server answers, by query; a function can hold an answer back. */
let answers: Record<string, SearchResult[] | (() => Promise<Response>)>;
let asked: string[];
let posted: Array<Record<string, string>>;

beforeEach(() => {
  answers = { '': [PAUSE, QUALITY], q: [QUALITY], 'task 12': [TASK] };
  asked = [];
  posted = [];
  vi.stubGlobal('fetch', async (address: string, init: { signal: AbortSignal }) => {
    const q = new URL(address, 'http://localhost').searchParams.get('q')!;
    asked.push(q);
    const answer = answers[q] ?? [];
    const response =
      typeof answer === 'function' ? await answer() : Response.json({ results: answer });
    if (init.signal.aborted) throw new DOMException('aborted', 'AbortError');
    return response;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Page() {
  const { pathname, hash } = useLocation();
  return (
    <main>
      <p data-testid="at">{pathname + hash}</p>
      <label>
        Note <input defaultValue="half a sen" />
      </label>
    </main>
  );
}

function open(url = '/projects/p1') {
  const Stub = createRoutesStub([
    {
      path: '/',
      Component: () => (
        <>
          <header>
            <CommandMenu user="u1" />
          </header>
          <Page />
        </>
      ),
      children: [
        {
          path: '*',
          action: async ({ request }: { request: Request }) => {
            posted.push({
              to: new URL(request.url).pathname,
              ...(Object.fromEntries(await request.formData()) as Record<string, string>),
            });
            return null;
          },
        },
      ],
    },
  ]);
  render(<Stub initialEntries={[url]} />);
}

const field = () => screen.getByRole('combobox', { name: 'Search, or go to a page' });
const options = () => screen.getAllByRole('option');
const current = () => document.getElementById(field().getAttribute('aria-activedescendant')!);
const at = () => screen.getByTestId('at').textContent;
const said = () => within(screen.getByRole('dialog')).getByRole('status').textContent;

describe('the search in the header', () => {
  it('opens with its button and with Ctrl+K, and gives the focus back on Escape', async () => {
    const user = userEvent.setup();
    open();
    const button = screen.getByRole('button', { name: 'Search' });
    await user.click(button);
    expect(document.activeElement).toBe(field());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));

    // from a field somebody is typing in: nothing of it is lost
    const note = screen.getByLabelText('Note') as HTMLInputElement;
    await user.type(note, 't');
    await user.keyboard('{Control>}k{/Control}');
    expect(document.activeElement).toBe(field());
    await user.keyboard('ence{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(note));
    await user.keyboard('ence');
    expect(note.value).toBe('half a sentence');
  });

  it('leaves Ctrl+K in a text field alone on a Mac, and takes Cmd+K', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Note'));
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('{Meta>}k{/Meta}');
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
  });

  it('says what is in the list, moves through it with the arrows and opens with Enter', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(said()).toBe('2 results.');
    expect(screen.getByRole('group', { name: 'This project' })).toBeTruthy();
    expect(current()).toBe(options()[0]);
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
    await expectAccessible();

    await user.keyboard('{ArrowDown}');
    expect(current()).toBe(options()[1]);
    await user.keyboard('{ArrowDown}');
    expect(current()).toBe(options()[0]);
    await user.keyboard('{ArrowUp}{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(at()).toBe('/projects/p1/quality'));
  });

  it('keeps Tab inside, and closes with a second Ctrl+K', async () => {
    const user = userEvent.setup();
    open();
    await user.keyboard('{Control>}k{/Control}');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    await user.tab();
    expect(document.activeElement).toBe(field());
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits a moment while somebody types, and drops the answer to an earlier query', async () => {
    const user = userEvent.setup();
    let late: (response: Response) => void = () => {};
    answers.q = () => new Promise((resolve) => (late = resolve));
    answers.qu = [TASK];
    open();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('q');
    await waitFor(() => expect(asked).toContain('q'));
    await user.keyboard('u');
    await waitFor(() => expect(options()[0].textContent).toContain('Task 12'));
    await act(async () => late(Response.json({ results: [QUALITY] })));
    expect(options()).toHaveLength(1);
    expect(options()[0].textContent).toContain('Task 12');

    asked.length = 0;
    await user.clear(field());
    await user.keyboard('task 12');
    await waitFor(() => expect(asked).toContain('task 12'));
    // one question, not one for every letter
    expect(asked.length).toBeLessThan(5);
  });

  it('goes on by itself when Enter came before the answer, but only to a page', async () => {
    const user = userEvent.setup();
    open();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('task 12{Enter}');
    await waitFor(() => expect(at()).toBe('/projects/p1/tasks/t12'));

    answers.pause = [PAUSE];
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('pause{Enter}');
    await waitFor(() => expect(options()[0].textContent).toContain('Pause'));
    expect(posted).toEqual([]);
    expect(screen.queryByText(/Press Enter again/)).toBeNull();
  });

  it('asks again before an action that others notice, and forgets it after a move', async () => {
    const user = userEvent.setup();
    open();
    await user.keyboard('{Control>}k{/Control}');
    await waitFor(() => expect(options()).toHaveLength(2));
    await user.keyboard('{Enter}');
    expect(posted).toEqual([]);
    expect(said()).toMatch(/Pause this project, Reviews\? .*Press Enter again/);
    await expectAccessible();
    await user.keyboard('{ArrowDown}{ArrowUp}');
    expect(said()).toBe('2 results.');
    // a key that is held down does not confirm
    await user.keyboard('{Enter>3/}');
    expect(posted).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posted).toEqual([{ to: '/projects/p1/settings', intent: 'pause' }]));
    expect(screen.queryByRole('dialog')).toBeNull();
    // what was done is no place to go back to
    expect(loadRecent('u1')).toEqual([]);
  });

  it('says so when nothing is found, and when the server does not answer', async () => {
    const user = userEvent.setup();
    answers.gone = async () => {
      throw new TypeError('no network');
    };
    answers.many = async () => Response.json({ error: 'Too many searches.' }, { status: 429 });
    open();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('zzz');
    await waitFor(() => expect(said()).toBe('Nothing found.'));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field().getAttribute('aria-expanded')).toBe('false');
    await expectAccessible();
    await user.clear(field());
    await user.keyboard('gone');
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not answer/);
    await user.clear(field());
    await user.keyboard('many');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Too many searches.'));
    // and goes on when it answers again
    await user.clear(field());
    await user.keyboard('q');
    await waitFor(() => expect(options()).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers what was opened last, without ids from files, until somebody signs out', async () => {
    const user = userEvent.setup();
    remember('u2', { to: '/projects/p9', label: 'Of somebody else' });
    open();
    expect(loadRecent('u2')).toEqual([]);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('task 12{Enter}');
    await waitFor(() => expect(at()).toBe('/projects/p1/tasks/t12'));
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('q');
    await waitFor(() => expect(options()[0].textContent).toContain('Quality'));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(at()).toBe('/projects/p1/quality'));

    await user.keyboard('{Control>}k{/Control}');
    const last = await screen.findByRole('group', { name: 'Opened last' });
    // not the page they are on
    expect(
      within(last)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Task 12Reviews']);
    expect(JSON.stringify(window.localStorage)).not.toContain('row-0012');
    await expectAccessible();
    beforeSignOut();
    expect(window.localStorage).toHaveLength(0);
  });
});

describe('the search over a labeling page', () => {
  it('takes every key while it is open', async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const Stub = createRoutesStub([
      {
        path: '/',
        Component: () => (
          <main>
            <CommandMenu user="u1" />
            <LabelingInterface
              schema={KINDS.text_classification.schema}
              data={KINDS.text_classification.data}
              value={null}
              onChange={changed}
            />
          </main>
        ),
      },
    ]);
    render(<Stub initialEntries={['/']} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('12');
    await user.tab();
    await user.keyboard('1');
    expect(changed).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await user.keyboard('1');
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

it('keeps the list of one person when asked to', () => {
  remember('u1', { to: '/projects/p1', label: 'One' });
  remember('u2', { to: '/projects/p2', label: 'Two' });
  forgetRecent('u1');
  expect(loadRecent('u1')).toHaveLength(1);
  expect(loadRecent('u2')).toEqual([]);
});
