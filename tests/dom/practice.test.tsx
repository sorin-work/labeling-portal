import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import type { Answer } from '~/domain/answers';
import { practiceFeedback } from '~/domain/practice';
import type { TaskSchema } from '~/domain/task-schema';
import { NO_CHOICE } from '~/domain/work-layout';
import NewPracticeTask, { type loader as newLoader } from '~/routes/practice-task-new';
import PracticeTaskPage, { type loader as taskLoader } from '~/routes/practice-task';
import PracticeTasks, { type loader as listLoader } from '~/routes/practice-tasks';
import PracticeTry, { type loader as tryLoader } from '~/routes/practice-try';
import ProjectPractice, { type loader as roundLoader } from '~/routes/project-practice';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;
type TryData = Data<typeof tryLoader>;

const schema = KINDS.text_classification.schema as TaskSchema;
const RIGHT: Answer = { labels: ['positive'] };
const at = new Date('2026-12-20T10:00:00Z');

const view = { project: { layout: 'STANDARD' as const, locked: false }, choice: NO_CHOICE };

/** What the loader answers after `given`, or for a task not answered yet. */
function tryPage(given: Answer | null, tries: number, more: Partial<TryData> = {}): TryData {
  const { data } = KINDS.text_classification;
  return {
    projectId: 'p1',
    id: 'x1',
    number: 1,
    of: 2,
    next: 'x2',
    schema,
    data,
    tries,
    opened: 'mark',
    view,
    instructionsHtml: '<p>Look at the tone.</p>',
    feedback: given && {
      answer: given,
      rightAnswer: RIGHT,
      explanationHtml: '<p>The box was <strong>intact</strong>.</p>',
      ...practiceFeedback(schema, data, RIGHT, given),
    },
    ...more,
  };
}

/** A round of one task that remembers what was answered, like the server. */
function showTry() {
  const posted: Array<Record<string, FormDataEntryValue>> = [];
  let last: Answer | null = null;
  renderPage({
    path: '/projects/:projectId/practice/:practiceId',
    url: '/projects/p1/practice/x1',
    Component: PracticeTry,
    loaderData: (params: { practiceId: string }, url: string) =>
      params.practiceId === 'x1'
        ? tryPage(url.includes('again') ? null : last, posted.length)
        : tryPage(null, 0, { id: 'x2', number: 2, next: null }),
    action: async ({ request }) => {
      const form = Object.fromEntries(await request.formData());
      posted.push(form);
      last = JSON.parse(String(form.answer)) as Answer;
      return new Response(null, { status: 302, headers: { Location: '/projects/p1/practice/x1' } });
    },
  });
  return posted;
}

describe('a practice task', () => {
  it('is answered, explained and tried again from the keyboard', async () => {
    const user = userEvent.setup();
    const posted = showTry();
    await screen.findByRole('heading', { name: 'Practice task 1 of 2' });
    // no clock, no score, and nothing to send yet
    expect(document.body.textContent).not.toMatch(/\d:\d\d|score|pass/i);
    const check = screen.getByRole('button', { name: 'Check my answer' });
    expect(check).toHaveProperty('disabled', true);
    await user.keyboard('2');
    await user.keyboard('{Control>}{Enter}{/Control}');

    const outcome = await screen.findByRole('heading', {
      name: 'Not quite: one thing is different from the right answer.',
    });
    expect(posted).toMatchObject([
      { answer: JSON.stringify({ labels: ['negative'] }), tries: '0', opened: 'mark' },
    ]);
    // the button is gone, so the focus is where the news is, and it is read out
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const said = screen
      .getAllByRole('status')
      .map((region) => region.textContent)
      .join(' ');
    expect(said).toContain('Not quite');
    expect(screen.getByText('intact')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What is different' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Right answer' })).toBeTruthy();

    await user.keyboard('t');
    await screen.findByRole('button', { name: 'Check my answer' });
    const title = screen.getByRole('heading', { name: 'Practice task 1 of 2' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.queryByText('intact')).toBeNull();
    await user.keyboard('1');
    await user.click(screen.getByRole('button', { name: 'Check my answer' }));
    await screen.findByRole('heading', { name: 'That is right.' });
    expect(posted[1]).toMatchObject({ tries: '1' });
    expect(screen.queryByRole('heading', { name: 'What is different' })).toBeNull();

    await user.keyboard('n');
    await screen.findByRole('heading', { name: 'Practice task 2 of 2' });
  });

  it('does not take the focus when the page is opened on an old answer', async () => {
    renderPage({
      path: '/projects/:projectId/practice/:practiceId',
      url: '/projects/p1/practice/x1',
      Component: PracticeTry,
      loaderData: tryPage({ labels: ['negative'] }, 1),
    });
    const outcome = await screen.findByRole('heading', { name: /^Not quite/ });
    expect(document.activeElement).not.toBe(outcome);
    await expectAccessible();
  });

  it('has no axe violations while it waits for an answer', async () => {
    showTry();
    await screen.findByRole('button', { name: 'Check my answer' });
    await expectAccessible();
  });
});

describe('the round', () => {
  const show = (loaderData: Data<typeof roundLoader>) =>
    renderPage({
      path: '/projects/:projectId/practice',
      url: '/projects/p1/practice',
      Component: ProjectPractice,
      loaderData,
      inProject: true,
    });

  it('says what is done and what comes next', async () => {
    show({
      projectId: 'p1',
      paid: 'PER_TASK',
      manages: false,
      round: [
        { id: 'x1', number: 1, state: 'later' },
        { id: 'x2', number: 2, state: 'open' },
      ],
    });
    expect((await screen.findByRole('link', { name: 'Go on' })).getAttribute('href')).toBe(
      '/projects/p1/practice/x2',
    );
    expect(screen.getByText('Right on a later try')).toBeTruthy();
    expect(screen.getByText(/first try at each task is paid/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Manage/ })).toBeNull();
    await expectAccessible();
  });

  it('says when there is nothing in it', async () => {
    show({ projectId: 'p1', paid: null, manages: false, round: [] });
    await screen.findByText('Nothing to practise yet');
    await expectAccessible();
  });
});

describe('the practice tasks of a project', () => {
  const task = (n: number, more: object = {}) => ({
    id: `x${n}`,
    position: n,
    preview: `Text ${n}`,
    answer: 'positive',
    notReady: null,
    tried: 0,
    wrong: 0,
    byVersion: [],
    ...more,
  });
  const list = (tasks: object[]) =>
    ({
      projectId: 'p1',
      archived: false,
      fields: ['text'],
      takesFiles: false,
      paid: false,
      rate: { payMode: 'PER_TASK', rateCents: 25 },
      of: 2,
      tasks,
      people: tasks.length ? [{ userId: 'u1', name: 'Ann', done: 2, right: 1, lastAt: at }] : [],
    }) as unknown as Data<typeof listLoader>;
  const show = (loaderData: Data<typeof listLoader>) =>
    renderPage({
      path: '/projects/:projectId/practice-tasks',
      url: '/projects/p1/practice-tasks',
      Component: PracticeTasks,
      loaderData,
      inProject: true,
    });

  it('call out what most people get wrong, by version, and who practised', async () => {
    show(
      list([
        task(1, {
          tried: 4,
          wrong: 3,
          byVersion: [
            { version: 1, tried: 3, wrong: 3 },
            { version: 2, tried: 1, wrong: 0 },
          ],
        }),
        task(2, { notReady: 'no_explanation' }),
        task(3, { notReady: 'removed' }),
      ]),
    );
    const first = (await screen.findByText('Most get it wrong')).closest('li')!;
    expect(within(first).getByText(/version 1/).textContent).toBe(
      'Instructions version 1: 3 of 3 wrong at first',
    );
    expect(screen.getByText('Needs an explanation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bring back practice task 3' })).toBeTruthy();
    expect(screen.getByText(/Practised 2 of 2, 1 right at once/)).toBeTruthy();
    await expectAccessible();
  });

  it('say what is wrong with a file', async () => {
    const problem = {
      error: 'Nothing was added.',
      errors: [{ line: 2, message: 'No reason' }],
      more: 3,
    };
    renderPage({
      path: '/projects/:projectId/practice-tasks',
      url: '/projects/p1/practice-tasks',
      // as after a post: jsdom cannot send a file
      Component: (props: Parameters<typeof PracticeTasks>[0]) => (
        <PracticeTasks {...props} actionData={{ problem }} />
      ),
      loaderData: list([]),
      inProject: true,
    });
    expect(await screen.findByText('line 2: No reason')).toBeTruthy();
    expect(screen.getByText('and 3 more')).toBeTruthy();
    await expectAccessible();
  });
});

describe('writing a practice task', () => {
  it('asks for the task, then the answer and the reason', async () => {
    const user = userEvent.setup();
    let sent: Record<string, FormDataEntryValue> | null = null;
    const loaderData: Data<typeof newLoader> = { projectId: 'p1', schema, internalImageHosts: [] };
    renderPage({
      path: '/projects/:projectId/practice-tasks/new',
      url: '/projects/p1/practice-tasks/new',
      Component: NewPracticeTask,
      loaderData,
      action: async ({ request }) => {
        sent = Object.fromEntries(await request.formData());
        return { error: 'Said no' };
      },
      inProject: true,
    });
    await user.type(await screen.findByLabelText('text'), 'Good stuff');
    await user.click(screen.getByRole('button', { name: 'Go on to the right answer' }));
    await user.click(await screen.findByRole('radio', { name: /positive/ }));
    await user.type(screen.getByLabelText('Why this is the right answer'), 'It is **good**');
    expect(screen.getByText('good', { selector: 'strong' })).toBeTruthy();
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Add the practice task' }));
    await screen.findByText('Said no');
    expect(sent).toMatchObject({
      'field:text': 'Good stuff',
      answer: JSON.stringify(RIGHT),
      explanation: 'It is **good**',
    });
    // another text needs another answer
    await user.type(screen.getByLabelText('text'), '!');
    expect(screen.queryByRole('button', { name: 'Add the practice task' })).toBeNull();
  });

  it.each(Object.keys(KINDS) as Array<keyof typeof KINDS>)(
    'shows the right answer of a %s task for an edit',
    async (kind) => {
      const loaderData = {
        projectId: 'p1',
        schema: KINDS[kind].schema,
        missing: 'no_explanation',
        task: { id: 'x1', position: 1, data: KINDS[kind].data, answer: null, explanation: '' },
      } as unknown as Data<typeof taskLoader>;
      renderPage({
        path: '/projects/:projectId/practice-tasks/:practiceId',
        url: '/projects/p1/practice-tasks/x1',
        Component: PracticeTaskPage,
        loaderData,
        inProject: true,
      });
      await screen.findByText(/People get this task once/);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
      await expectAccessible();
    },
  );
});
