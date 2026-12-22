import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ClientsCard } from '~/components/client/clients-card';
import { CommentPanel } from '~/components/comment-panel';
import ClientBatch, { type loader as batchLoader } from '~/routes/client-batch';
import ClientOverview, { type loader as overviewLoader } from '~/routes/client-overview';
import ClientProjects, { type loader as projectsLoader } from '~/routes/client-projects';
import ClientQuality, { type loader as qualityLoader } from '~/routes/client-quality';
import ClientQuestion, { type loader as questionLoader } from '~/routes/client-question';
import ClientQuestions, { type loader as questionsLoader } from '~/routes/client-questions';
import ClientReturn, { type loader as returnLoader } from '~/routes/client-return';
import ClientReturns, { type loader as returnsLoader } from '~/routes/client-returns';
import ClientTask, { type loader as taskLoader } from '~/routes/client-task';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS } from './fixtures';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-12-10T10:00:00Z');
const page = { page: 1, pageCount: 1, pageSize: 50, total: 2, skip: 0, take: 50 };

const batch = (more: Partial<Data<typeof batchLoader>['batch']> = {}) => ({
  id: 'b1',
  name: 'Messages of May',
  total: 2,
  finished: 2,
  decision: null,
  changed: 0,
  round: 3,
  marks: 0,
  open: 0,
  ...more,
});

const batchData = (more: Partial<Data<typeof batchLoader>> = {}): Data<typeof batchLoader> => ({
  projectId: 'p1',
  batch: batch(),
  view: 'all',
  page,
  tasks: [
    { id: 't1', externalId: 'm-1', preview: 'How many bags?', result: 'luggage', mark: undefined },
    {
      id: 't2',
      externalId: null,
      preview: 'A refund, please',
      result: null,
      mark: { note: 'This is a payment.', state: 'marked' },
    },
  ],
  verdicts: [
    {
      id: 'v1',
      decision: 'SENT_BACK',
      comment: 'Two are off.',
      tasks: 2,
      createdAt: at,
      by: 'Clio',
    },
  ],
  ...more,
});

const openBatch = (data: Data<typeof batchLoader>, action?: (a: { request: Request }) => unknown) =>
  renderPage({
    path: '/client/projects/:projectId/batches/:batchId',
    url: '/client/projects/p1/batches/b1',
    Component: ClientBatch,
    loaderData: data,
    action,
  });

describe('the page of a batch, for a client', () => {
  it('accepts with the round it was drawn for', async () => {
    const posted: Array<Record<string, unknown>> = [];
    openBatch(batchData(), async ({ request }) => {
      posted.push(Object.fromEntries(await request.formData()));
      return null;
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept the batch' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ intent: 'accept', round: '3', comment: '' });
    await expectAccessible();
  });

  it('sends back the marked tasks, or all of them, with a comment', async () => {
    openBatch(batchData({ batch: batch({ marks: 1 }) }));
    const marked = await screen.findByRole('radio', { name: 'The marked task' });
    expect((marked as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('button', { name: 'Accept the batch' })).toBeNull();
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: /What is wrong/ }).required,
    ).toBe(true);
    expect(screen.getByRole('button', { name: /Take off\s*the mark from this task/ })).toBeTruthy();
    await expectAccessible();
  });

  it('asks for nothing while the reviewers are on it, and says how many are left', async () => {
    openBatch(batchData({ batch: batch({ decision: 'SENT_BACK', open: 1 }) }));
    expect(await screen.findByText(/1 task is left/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Send back|Accept/ })).toBeNull();
    await expectAccessible();
  });

  it('says that an accepted batch changed, and takes it again', async () => {
    openBatch(batchData({ batch: batch({ decision: 'ACCEPTED', changed: 2 }) }));
    expect(await screen.findByText(/the results of 2 tasks changed after that/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept it as it is now' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Changed since accepted' }).getAttribute('href')).toBe(
      '/client/projects/p1/batches/b1?show=changed',
    );
  });

  it('is empty in words', async () => {
    openBatch(batchData({ tasks: [], batch: batch({ finished: 0 }), verdicts: [] }));
    expect(await screen.findByText('No finished tasks yet')).toBeTruthy();
    await expectAccessible();
  });
});

describe('a task, for a client', () => {
  const data = (kind: (typeof KIND_NAMES)[number]): Data<typeof taskLoader> => ({
    projectId: 'p1',
    schema: KINDS[kind].schema,
    task: {
      id: 't1',
      externalId: 'm-1',
      data: KINDS[kind].data,
      result: null,
      batch: { id: 'b1', name: 'Messages of May' },
      answers: [
        { by: 'Annotator 1', answer: null },
        { by: 'Annotator 2', answer: null },
      ],
      canMark: true,
      mark: 'Not this.',
      acceptedAs: null,
      history: [{ id: 'r1', note: 'Wrong.', state: 'kept', reply: 'The guideline says so.' }],
      before: null,
      after: 't2',
    },
  });

  it.each(KIND_NAMES)('shows %s and takes no answer', async (kind) => {
    renderPage({
      path: '/client/projects/:projectId/tasks/:taskId',
      url: '/client/projects/p1/tasks/t1',
      Component: ClientTask,
      loaderData: data(kind),
    });
    expect(await screen.findByRole('heading', { name: 'Annotator 2' })).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /What is wrong/ }).value).toBe(
      'Not this.',
    );
    expect(screen.getByRole('link', { name: 'Next task' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Previous task' })).toBeNull();
    await expectAccessible();
  });
});

describe('the other pages of clients', () => {
  it('list the projects with what waits', async () => {
    const loaderData: Data<typeof projectsLoader> = {
      projects: [
        { id: 'p1', name: 'Mail', kind: 'NER', status: 'PAUSED', total: 0, finished: 0, ready: 0 },
        { id: 'p2', name: 'Chat', kind: 'NER', status: 'ACTIVE', total: 9, finished: 8, ready: 2 },
      ],
    };
    renderPage({ path: '/client', url: '/client', Component: ClientProjects, loaderData });
    expect(await screen.findByText('2 batches wait for you')).toBeTruthy();
    // 8 of 9 is not yet 89%
    expect(screen.getByText('8 of 9 finished (88%)')).toBeTruthy();
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    await expectAccessible();
  });

  it('show the batches, and the download only where it is allowed', async () => {
    const loaderData = (formats: Data<typeof overviewLoader>['formats']) => ({
      projectId: 'p1',
      total: 2,
      finished: 2,
      batches: [batch()],
      formats,
    });
    const show = (formats: Data<typeof overviewLoader>['formats']) =>
      renderPage({
        path: '/client/projects/:projectId',
        url: '/client/projects/p1',
        Component: ClientOverview,
        loaderData: loaderData(formats),
      });
    const { unmount } = show([{ name: 'csv', label: 'CSV', hint: 'One row per task.' }]);
    expect(await screen.findByRole('button', { name: /Download/ })).toBeTruthy();
    expect(screen.getByText('Waiting for you')).toBeTruthy();
    await expectAccessible();
    unmount();
    show(null);
    expect(await screen.findByText('Messages of May')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull();
  });

  it('show an audit with what was wrong', async () => {
    const loaderData: Data<typeof qualityLoader> = {
      audits: [
        {
          id: 'a1',
          scope: 'A random sample of the finished work in the project',
          closedAt: at,
          population: 100,
          drawn: 30,
          audited: 30,
          wrong: 3,
          rate: 0.1,
          interval: { low: 0.03, high: 0.26 },
          few: false,
          census: false,
          categories: [
            { label: 'Wrong label', items: 3, bySeverity: { MINOR: 1, MAJOR: 2, CRITICAL: 0 } },
          ],
        },
      ],
    };
    renderPage({
      path: '/client/projects/:projectId/quality',
      url: '/client/projects/p1/quality',
      Component: ClientQuality,
      loaderData,
    });
    expect(await screen.findByRole('rowheader', { name: 'Wrong label' })).toBeTruthy();
    expect(screen.getByText('3 of 30 checked')).toBeTruthy();
    await expectAccessible();
  });

  it('list questions, and take a reply with the key of the page', async () => {
    const list: Data<typeof questionsLoader> = {
      projectId: 'p1',
      status: 'OPEN',
      page,
      threads: [
        {
          id: 'q1',
          externalId: 'm-1',
          preview: 'How many bags?',
          comments: 2,
          lastAt: at,
          last: 'Which desk?',
          waiting: true,
        },
      ],
    };
    const { unmount } = renderPage({
      path: '/client/projects/:projectId/questions',
      url: '/client/projects/p1/questions',
      Component: ClientQuestions,
      loaderData: list,
    });
    expect(await screen.findByText('Waits for you')).toBeTruthy();
    await expectAccessible();
    unmount();

    const thread: Data<typeof questionLoader> = {
      projectId: 'p1',
      replyKey: '0b0c7a52-1111-4222-8333-444455556666',
      thread: {
        id: 'q1',
        status: 'RESOLVED',
        about: 'The whole task',
        externalId: 'm-1',
        preview: 'How many bags?',
        taskId: null,
        comments: [
          { id: 'c1', author: 'Annotator 1', mine: false, body: 'Which desk?', createdAt: at },
          { id: 'c2', author: 'Reviewer 1', mine: false, body: null, createdAt: at },
        ],
      },
    };
    const posted: Array<Record<string, unknown>> = [];
    renderPage({
      path: '/client/projects/:projectId/questions/:threadId',
      url: '/client/projects/p1/questions/q1',
      Component: ClientQuestion,
      loaderData: thread,
      action: async ({ request }) => {
        posted.push(Object.fromEntries(await request.formData()));
        return { ok: false, error: 'This thread is full.' };
      },
    });
    const box = await screen.findByRole('textbox', { name: /Your reply/ });
    expect(screen.getByText('This comment was removed.')).toBeTruthy();
    await userEvent.type(box, 'The luggage desk.');
    await userEvent.click(screen.getByRole('button', { name: 'Reply and reopen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This thread is full.');
    expect(posted).toEqual([
      { key: '0b0c7a52-1111-4222-8333-444455556666', body: 'The luggage desk.' },
    ]);
    // what was typed is still there
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /Your reply/ }).value).toBe(
      'The luggage desk.',
    );
    await expectAccessible();
  });
});

describe('what the reviewers get', () => {
  it('is a list, where a manager can keep the rest', async () => {
    const loaderData = (canManage: boolean): Data<typeof returnsLoader> => ({
      projectId: 'p1',
      canManage,
      page,
      batches: [
        { id: 'b1', name: 'Messages of May', comment: 'Two are off.', by: 'Clio', open: 2 },
      ],
      tasks: [
        {
          id: 'r1',
          position: 4,
          externalId: 'm-4',
          preview: 'How many bags?',
          batch: 'Messages of May',
          note: 'A booking.',
          sentBackAt: at,
        },
      ],
    });
    const show = (canManage: boolean) =>
      renderPage({
        path: 'client-returns',
        url: '/projects/p1/client-returns',
        Component: ClientReturns,
        loaderData: loaderData(canManage),
        inProject: true,
      });
    const { unmount } = show(true);
    await userEvent.click(await screen.findByText('Keep all that is left'));
    expect(screen.getByRole('button', { name: 'Keep these 2 results' })).toBeTruthy();
    await expectAccessible();
    unmount();
    show(false);
    expect(await screen.findByText('“A booking.”')).toBeTruthy();
    expect(screen.queryByText('Keep all that is left')).toBeNull();
  });

  const returned = (
    kind: (typeof KIND_NAMES)[number],
    more: Partial<Data<typeof returnLoader>> = {},
  ): Data<typeof returnLoader> => ({
    projectId: 'p1',
    schema: KINDS[kind].schema,
    id: 'r1',
    task: {
      id: 't1',
      position: 4,
      externalId: 'm-4',
      data: KINDS[kind].data,
      result: null,
      complete: true,
    },
    batch: 'Messages of May',
    client: { by: 'Clio', at, comment: 'Two are off.', note: 'Not this.' },
    answers: [],
    settled: null,
    refusal: null,
    ...more,
  });
  const showReturn = (data: Data<typeof returnLoader>, action?: never) =>
    renderPage({
      path: 'client-returns/:returnId',
      url: '/projects/p1/client-returns/r1',
      Component: ClientReturn,
      loaderData: data,
      inProject: true,
      action,
    });

  it.each(KIND_NAMES)('is a task they can correct (%s)', async (kind) => {
    showReturn(returned(kind));
    expect(await screen.findByRole('button', { name: 'Keep the result' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Correct it' }));
    expect(screen.getByRole('button', { name: 'Correct the result' })).toBeTruthy();
    await expectAccessible();
  });

  it('sends the corrected answer and the reply', async () => {
    const posted: Array<Record<string, unknown>> = [];
    showReturn(returned('text_classification'), (async ({ request }: { request: Request }) => {
      posted.push(Object.fromEntries(await request.formData()));
      return null;
    }) as never);
    await userEvent.click(await screen.findByRole('radio', { name: 'Correct it' }));
    await userEvent.click(screen.getByRole('radio', { name: /negative/ }));
    await userEvent.type(screen.getByRole('textbox', { name: /Answer to the client/ }), 'Right.');
    await userEvent.click(screen.getByRole('button', { name: 'Correct the result' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      intent: 'correct',
      reply: 'Right.',
      answer: '{"labels":["negative"]}',
    });
  });

  it('is closed to who labeled it, and to everyone once settled', async () => {
    const { unmount } = showReturn(
      returned('text_classification', { refusal: 'You labeled this task.' }),
    );
    expect(await screen.findByText('You labeled this task.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /the result/ })).toBeNull();
    unmount();
    showReturn(
      returned('text_classification', {
        settled: { by: 'Rita', at, corrected: true, reply: 'You are right.' },
      }),
    );
    expect(await screen.findByText('You are right.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /the result/ })).toBeNull();
    await expectAccessible();
  });
});

describe('what managers set', () => {
  it('is who the clients are and whether they download', async () => {
    const clio = { id: 'c1', name: 'Clio', email: 'clio@example.test' };
    renderPage({
      path: '/x',
      url: '/x',
      Component: () => (
        <>
          <h1>Members</h1>
          <ClientsCard
            settings={{
              open: false,
              mayExport: false,
              clients: [clio],
              candidates: [{ ...clio, id: 'c2', name: 'Other' }],
            }}
          />
        </>
      ),
      loaderData: {},
    });
    expect(await screen.findByRole('button', { name: /Remove\s*Clio/ })).toBeTruthy();
    expect(screen.getByText(/They do not see the project now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow downloads' })).toBeTruthy();
    expect(
      within(screen.getByRole('combobox', { name: 'Client to add' })).getByText('Other'),
    ).toBeTruthy();
    await expectAccessible();
  });

  it('is which thread a client reads, after a question that says what they will read', async () => {
    const thread = {
      id: 'q1',
      status: 'OPEN',
      about: 'The whole task',
      anchor: { on: 'task' },
      gone: null,
      onWork: true,
      mine: false,
      openedBy: 'Ann',
      resolvedBy: null,
      resolvedAt: null,
      full: false,
      mayResolve: true,
      canOpenToClients: true,
      comments: [1, 2].map((n) => ({
        id: `c${n}`,
        author: 'Ann',
        mine: false,
        byAnnotator: true,
        removed: false,
        body: `Comment ${n}`,
        mentions: [],
        createdAt: at.toISOString(),
        edited: false,
        editableUntil: null,
        mayRemove: false,
      })),
    };
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: { body?: BodyInit }) => {
        if (init?.body) {
          const body = new URLSearchParams(init.body as URLSearchParams);
          const form = init.body instanceof FormData ? init.body : body;
          sent.push(String(form.get('intent')));
        }
        return Promise.resolve(
          Response.json({
            ok: true,
            threads: [thread],
            people: [],
            mayOpen: true,
            thread: { ...thread, toClients: true, canCloseToClients: true },
            unknown: [],
          }),
        );
      }),
    );
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    renderPage({
      path: '/x',
      url: '/x',
      Component: () => (
        <>
          <h1>Task</h1>
          <CommentPanel
            place={{ taskId: 't1' }}
            schema={KINDS.text_classification.schema}
            data={{ text: 'x' }}
          />
        </>
      ),
      loaderData: {},
    });
    const open = await screen.findByRole('button', { name: 'Open to the client…' });
    await userEvent.click(open);
    expect(ask.mock.calls[0][0]).toContain('all 2 comments');
    expect(sent).toEqual([]);
    await userEvent.click(open);
    await waitFor(() => expect(sent).toEqual(['open-to-clients']));
    vi.unstubAllGlobals();
    ask.mockRestore();
  });
});
