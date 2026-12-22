import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoutesStub } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_CHOICE } from '~/domain/work-layout';
import { CommentPanel } from '~/components/comment-panel';
import type { PanelView, ThreadView } from '~/models/comments.server';
import CommentThread from '~/routes/comment-thread';
import Comments from '~/routes/comments';
import ProjectComments from '~/routes/project-comments';
import Work from '~/routes/work';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';
import { renderPage } from './render';

const at = '2026-12-01T10:00:00.000Z';

function thread(more: Partial<ThreadView> = {}): ThreadView {
  return {
    id: 'th1',
    status: 'OPEN',
    own: true,
    ref: 'ABC123',
    assignmentId: 'a1',
    annotator: null,
    annotatorSees: true,
    openedBy: 'Ann',
    openedByMe: true,
    anchor: {
      on: 'span',
      field: 'text',
      start: 0,
      end: 12,
      label: 'PERSON',
      quote: 'Ada Lovelace',
    },
    anchorText: 'PERSON “Ada Lovelace”',
    anchorChange: null,
    resolvedBy: null,
    resolvedAt: null,
    mayResolve: true,
    full: false,
    comments: [
      {
        id: 'c1',
        author: 'Ann',
        mine: true,
        byAnnotator: true,
        removed: false,
        body: '<b>Is</b> this a person? https://example.com/a',
        mentions: [],
        createdAt: at,
        edited: false,
        editableUntil: new Date(Date.now() + 60_000).toISOString(),
        mayRemove: false,
      },
      {
        id: 'c2',
        author: 'Rafael Costa',
        mine: false,
        byAnnotator: false,
        removed: false,
        body: '@Ann yes.',
        mentions: ['Ann'],
        createdAt: at,
        edited: true,
        editableUntil: null,
        mayRemove: true,
      },
    ],
    ...more,
  };
}

const view = (more: Partial<PanelView> = {}): PanelView => ({
  own: true,
  people: [
    { name: 'Rafael Costa', role: 'Reviewer' },
    { name: 'Priya Natarajan', role: 'Project manager' },
  ],
  subjects: [{ assignmentId: 'a1', annotator: null, sees: true }],
  threads: [],
  ...more,
});

type Post = Record<string, string>;
let posts: Post[] = [];
let answer: (post: Post) => { status?: number; body: object } | 'offline';
let shown: PanelView;

beforeEach(() => {
  posts = [];
  shown = view();
  answer = () => ({ body: { ok: true, thread: thread(), unknown: [] } });
  vi.stubGlobal('fetch', async (_url: string, init?: { method?: string; body?: FormData }) => {
    if (init?.method !== 'POST') return Response.json({ ok: true, ...shown });
    const post = Object.fromEntries(init.body as unknown as Iterable<[string, string]>);
    if (!('intent' in post)) return Response.json({ ok: true, draftSeconds: 0 });
    posts.push(post);
    const reply = answer(post);
    if (reply === 'offline') throw new TypeError('no network');
    return Response.json(reply.body, { status: reply.status ?? 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function workPage(action: (args: { request: Request }) => unknown) {
  renderPage({
    path: '/work/:assignmentId',
    url: '/work/a1',
    Component: Work,
    loaderData: {
      userTag: 'tag',
      view: { project: { layout: 'STANDARD', locked: false }, choice: NO_CHOICE },
      instructionsChanged: false,
      firstTask: false,
      takeBack: null,
      assignment: {
        id: 'a1',
        claimedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        extensionsLeft: 3,
        extensionPayNote: null,
        draft: null,
        draftNote: null,
        draftSeconds: 0,
      },
      project: { id: 'p1', name: 'Reviews' },
      instructionsHtml: '',
      schema: KINDS.ner.schema,
      task: { ref: 'ABC123', batch: 'Batch 1', data: KINDS.ner.data },
      doneToday: 0,
      suggestion: null,
    },
    action,
  });
}

describe('the comment panel on the work page', () => {
  it('leaves the task, its keys and its answer alone while someone writes', async () => {
    const user = userEvent.setup();
    const handedIn = vi.fn(() => null);
    workPage(handedIn);
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    const box = screen.getByRole('textbox', { name: 'Your question' });
    expect(document.activeElement).toBe(box);
    // "2" picks an entity type, "s" opens the skip form, "?" the shortcuts
    await user.keyboard('2 s? Is it one{Enter}or two');
    expect(box).toHaveProperty('value', '2 s? Is it one\nor two');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Why are you skipping this task?')).toBeNull();
    await expectAccessible();

    // Ctrl+Enter posts the comment and does not hand in the task
    await user.keyboard('{Control>}{Enter}{/Control}');
    await screen.findByText(/this a person/);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ intent: 'open', assignmentId: 'a1', anchor: '' });
    expect(posts[0].body).toContain('one\nor two');
    expect(handedIn).not.toHaveBeenCalled();

    // from any other part of the panel, too
    const reply = screen.getByRole('button', { name: 'Reply to your thread' });
    reply.focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(handedIn).not.toHaveBeenCalled();
    // and outside of it the page has its keys back
    act(() => screen.getByRole('region', { name: 'Task' }).focus());
    await user.keyboard('s');
    expect(screen.getByText('Why are you skipping this task?')).toBeTruthy();
  });

  it('does not close the skip form with an Escape in a comment', async () => {
    const user = userEvent.setup();
    workPage(() => null);
    await user.click(await screen.findByRole('button', { name: 'Skip…' }));
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    await user.keyboard('hm{Escape}');
    expect(screen.getByText('Why are you skipping this task?')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Your question' })).toHaveProperty('value', 'hm');
  });

  it('asks before it lets go of a task, and says that asking adds no time', async () => {
    const user = userEvent.setup();
    workPage(() => null);
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    expect(screen.getByText(/Asking does not add time/)).toBeTruthy();
    await user.keyboard('Ours?');
    await user.click(screen.getByRole('button', { name: 'Ask and let it go' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].letGo).toBe('1');
  });
});

/** The panel alone, in a router. */
function panel(props: Partial<Parameters<typeof CommentPanel>[0]> = {}) {
  const Stub = createRoutesStub([
    {
      path: '/',
      Component: () => (
        <CommentPanel
          place={{ assignmentId: 'a1' }}
          schema={KINDS.ner.schema}
          data={KINDS.ner.data}
          {...props}
        />
      ),
    },
  ]);
  return render(<Stub initialEntries={['/']} />);
}

describe('the comment panel', () => {
  it('sends the same key again when a post got no answer, and a new one for a new text', async () => {
    const user = userEvent.setup();
    answer = () => 'offline';
    panel();
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    await user.keyboard('Why?');
    const send = screen.getByRole('button', { name: 'Ask' });
    await user.click(send);
    expect((await screen.findByRole('alert')).textContent).toContain('no answer from the server');
    // the text is still there
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Why?');
    await user.click(send);
    await user.keyboard(' Because.');
    await user.click(send);
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[1].key).toBe(posts[0].key);
    expect(posts[2].key).not.toBe(posts[0].key);
    expect(posts[0].key).toMatch(/^[0-9a-f]{32}$/);
  });

  it('completes a name with the keyboard and says who was not told', async () => {
    const user = userEvent.setup();
    answer = () => ({ body: { ok: true, thread: thread(), unknown: ['Ben'] } });
    panel();
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    await user.keyboard('@');
    expect(
      within(screen.getByRole('listbox', { name: 'People to mention' })).getAllByRole('option'),
    ).toHaveLength(2);
    await expectAccessible();
    await user.keyboard('{ArrowDown}{Enter}');
    const box = screen.getByRole('textbox');
    expect(box).toHaveProperty('value', '@Priya Natarajan ');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(box, 'and @Ben');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/“@Ben” was not told/)).toBeTruthy();
    // focus goes back to where the form was opened
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask a question' })),
    );
  });

  it('shows comments as text, with links, and says when the answer has changed since', async () => {
    shown = view({ threads: [thread()] });
    panel({ answers: { a1: { spans: [] } }, live: true });
    expect(await screen.findByText('PERSON “Ada Lovelace”')).toBeTruthy();
    expect(screen.getByText(/not marked any more/)).toBeTruthy();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/<b>Is<\/b> this a person/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/a');
    await expectAccessible();
  });

  it('points a question at a span of the answer in progress', async () => {
    const user = userEvent.setup();
    panel({ answers: { a1: { spans: [{ start: 25, end: 31, label: 'PLACE' }] } }, live: true });
    await user.click(await screen.findByRole('button', { name: 'Ask a question' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'About' }), 'PLACE “London”');
    await user.type(screen.getByRole('textbox'), 'City?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0].anchor)).toEqual({ on: 'span', start: 25, end: 31, label: 'PLACE' });
  });

  it('keeps a comment on a gold task from the annotator unless the reviewer picks them', async () => {
    const user = userEvent.setup();
    const staff = {
      own: false,
      taskId: 't1',
      subjects: [{ assignmentId: 'a1', annotator: 'Ann', sees: true }],
    };
    for (const gold of [true, false]) {
      shown = view({ ...staff, gold });
      const { unmount } = panel();
      await user.click(await screen.findByRole('button', { name: 'New comment' }));
      expect(screen.getByRole('combobox', { name: 'Who sees it' })).toHaveProperty(
        'value',
        gold ? '' : 'a1',
      );
      expect(Boolean(screen.queryByText(/This is a gold task/))).toBe(gold);
      await expectAccessible();
      unmount();
    }
  });

  it('looks for an answer while a thread is open, and says when there is one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const [question] = thread().comments;
    shown = view({ threads: [thread({ comments: [question] })] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    panel();
    await user.click(await screen.findByRole('button', { name: 'Reply to your thread' }));
    await user.keyboard('half a tho');
    shown = view({ threads: [thread()] });
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(await screen.findByText('New comment from Rafael Costa.')).toBeTruthy();
    // what is being written stays as it is
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'half a tho');
  });

  it('folds resolved threads away and opens one again with a reply', async () => {
    const user = userEvent.setup();
    shown = view({
      threads: [thread({ status: 'RESOLVED', resolvedBy: 'Rafael', resolvedAt: at })],
    });
    panel();
    await user.click(await screen.findByText('1 resolved'));
    await user.click(screen.getByRole('button', { name: 'Reply to your thread' }));
    await user.keyboard('Wait.');
    await user.click(screen.getByRole('button', { name: 'Reply and reopen' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ intent: 'reply', threadId: 'th1', body: 'Wait.' });
    expect(await screen.findByText('Open')).toBeTruthy();
  });

  it('says so when the comments cannot be loaded, and tries again', async () => {
    const user = userEvent.setup();
    const working = globalThis.fetch;
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('no network');
    });
    panel();
    const again = await screen.findByRole('button', { name: 'Load the comments again' });
    vi.stubGlobal('fetch', working);
    await user.click(again);
    expect(await screen.findByRole('button', { name: 'Ask a question' })).toBeTruthy();
  });
});

const page = { page: 1, pageCount: 1, pageSize: 25, skip: 0, take: 25, total: 1 };
const line = {
  id: 'th1',
  status: 'OPEN' as const,
  preview: 'The delivery was quick.',
  anchorText: 'The whole task',
  comments: 2,
  lastAt: new Date(at),
  resolvedBy: null,
  last: { author: 'Rafael Costa', text: 'Yes.' },
};

describe('the comment pages have no axe violations', () => {
  it('your questions', async () => {
    renderPage({
      path: '/comments',
      url: '/comments',
      Component: Comments,
      loaderData: {
        status: 'OPEN',
        page,
        threads: [{ ...line, projectName: 'Reviews', ref: 'ABC123', answered: true }],
      },
    });
    await screen.findByText('Answered');
    await expectAccessible();
  });

  it('the project’s threads', async () => {
    const row = {
      ...line,
      task: { position: 4, externalId: 'row-4', batch: 'Batch 1' },
      ref: 'ABC123',
      annotator: 'Ann',
      gold: true,
      waiting: true,
    };
    renderPage({
      path: 'comments',
      url: '/projects/p1/comments',
      Component: ProjectComments,
      inProject: true,
      loaderData: {
        status: 'OPEN',
        page,
        threads: [
          row,
          { ...row, id: 'th2', gold: false, last: { author: 'Ann', text: null } },
          { ...row, id: 'th3', gold: false, task: null, annotator: null },
        ],
      },
    });
    await screen.findByText('Gold');
    expect(screen.getByText('on your own work')).toBeTruthy();
    await expectAccessible();
  });

  it('one thread', async () => {
    shown = view({ subjects: [], threads: [thread()] });
    renderPage({
      path: '/comments/:threadId',
      url: '/comments/th1',
      Component: CommentThread,
      loaderData: {
        threadId: 'th1',
        projectId: 'p1',
        projectName: 'Reviews',
        schema: KINDS.ner.schema,
        preview: 'Ada Lovelace was born in London.',
        own: true,
        ref: 'ABC123',
        workLink: '/work/a1',
      },
    });
    const panelSection = await screen.findByRole('region', { name: 'Comments' });
    expect(await within(panelSection).findByText('PERSON “Ada Lovelace”')).toBeTruthy();
    // nothing new is started here, only replied to
    expect(screen.queryByRole('button', { name: 'Ask a question' })).toBeNull();
    await expectAccessible();
  });
});
