import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { redirect } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Answer } from '~/domain/answers';
import { NO_CHOICE, WORK_LAYOUTS, type WorkViewData, shownLayout } from '~/domain/work-layout';
import MyWorkRevise, { type loader as reviseLoader } from '~/routes/my-work-revise';
import Work, { type loader as workLoader } from '~/routes/work';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS, type Kind } from './fixtures';
import { renderPage } from './render';

type WorkData = Awaited<ReturnType<typeof workLoader>>;

const view = (more: Partial<WorkViewData> = {}): WorkViewData => ({
  project: { layout: 'STANDARD', locked: false },
  choice: NO_CHOICE,
  ...more,
});

function workData(kind: Kind, more: Partial<WorkData> = {}, id = 'a1'): WorkData {
  const { schema, data } = KINDS[kind];
  return {
    userTag: 'tag-u1',
    view: view(),
    instructionsChanged: false,
    firstTask: false,
    takeBack: null,
    assignment: {
      id,
      claimedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      extensionsLeft: 3,
      extensionPayNote: null,
      draft: null,
      draftNote: null,
      draftSeconds: 0,
    },
    project: { id: 'p1', name: 'Reviews' },
    instructionsHtml: '<p>Read the task and label it.</p>',
    schema,
    checks: { list: [], timeLimitMinutes: 30, secondsBefore: 0 },
    task: { ref: `ref-${id}`, batch: 'Batch 1', data },
    doneToday: 3,
    suggestion: null,
    ...more,
  };
}

const openWork = (loaderData: unknown, action?: () => unknown) =>
  renderPage({
    path: '/work/:assignmentId',
    url: '/work/a1',
    Component: Work,
    loaderData,
    action,
  });

const frame = () => document.querySelector<HTMLElement>('.work-view')!;
const instructions = () => document.querySelector<HTMLElement>('.instructions')!;
const answerOnPage = () =>
  JSON.parse(document.querySelector<HTMLInputElement>('input[name=answer]')!.value) as Answer;

/** What the page posted to /layout-choice, in order. */
let saved: Array<Record<string, string>>;
let saveWorks: boolean;

const NO_COMMENTS = {
  ok: true,
  own: true,
  people: [
    { name: 'Rafael Costa', role: 'Reviewer' },
    { name: 'Priya Natarajan', role: 'Project manager' },
  ],
  subjects: [{ assignmentId: 'a1', annotator: null, sees: true }],
  threads: [],
};

beforeEach(() => {
  saved = [];
  saveWorks = true;
  vi.stubGlobal('fetch', async (url: string, init: { body: FormData }) => {
    // the comment panel beside the task: nobody wrote anything
    if (url.startsWith('/comment-threads')) return Response.json(NO_COMMENTS);
    if (url !== '/layout-choice') return Response.json({ ok: true, draftSeconds: 0 });
    saved.push(Object.fromEntries(init.body) as Record<string, string>);
    return Response.json({ ok: saveWorks }, { status: saveWorks ? 200 : 503 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('every layout', () => {
  for (const layout of WORK_LAYOUTS) {
    for (const kind of KIND_NAMES) {
      it(`${layout.toLowerCase()} for ${kind} is accessible, with the choices open`, async () => {
        openWork(workData(kind, { view: view({ project: { layout, locked: false } }) }));
        await userEvent.click(await screen.findByRole('button', { name: 'View' }));
        // a form has no separate source, so split is drawn as standard
        expect(frame().dataset.layout).toBe(shownLayout(layout, kind));
        await expectAccessible();
      });
    }
  }
});

describe('switching the layout', () => {
  it('keeps the interface, the answer and its undo history', async () => {
    const user = userEvent.setup();
    openWork(workData('ner'));
    const text = await screen.findByRole('group', { name: 'Text to label' });
    act(() => text.focus());
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}{Enter}');
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{Enter}');
    const answer = answerOnPage();
    expect(answer).toMatchObject({ spans: [{ start: 0, end: 12 }, { start: 25 }] });

    await user.click(screen.getByRole('button', { name: 'View' }));
    for (const name of ['Focus', 'Split', 'Wide', 'Standard']) {
      await user.click(screen.getByRole('radio', { name }));
      expect(frame().dataset.layout).toBe(name.toUpperCase());
      // the very same element: nothing was mounted again
      expect(screen.getByRole('group', { name: 'Text to label' })).toBe(text);
      expect(answerOnPage()).toEqual(answer);
    }
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(answerOnPage()).toEqual({ spans: [] });
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(answerOnPage()).toMatchObject({ spans: [{ start: 0, end: 12 }] });
  });

  it('keeps boxes, their undo history, the selection and the zoom', async () => {
    const user = userEvent.setup();
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 640, 400));
    const data = workData('bbox');
    data.assignment.draft = { boxes: [], imageWidth: 640, imageHeight: 400 };
    openWork(data);
    await user.click(await screen.findByRole('button', { name: 'New box' }));
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoom = screen.getByLabelText('Zoom').textContent;
    const moved = () =>
      document.querySelector<HTMLElement>('[data-viewport] > div')!.style.transform;
    const place = moved();
    const answer = answerOnPage();
    const picture = screen.getByRole('img', { name: 'Task to label' });
    expect(zoom).not.toBe('100%');
    expect(answer).toMatchObject({ boxes: [{ label: 'car' }] });

    await user.click(screen.getByRole('button', { name: 'View' }));
    for (const name of ['Focus', 'Split', 'Wide', 'Standard']) {
      await user.click(screen.getByRole('radio', { name }));
      expect(screen.getByRole('img', { name: 'Task to label' })).toBe(picture);
      expect(screen.getByLabelText('Zoom').textContent).toBe(zoom);
      expect(moved()).toBe(place);
      expect(answerOnPage()).toEqual(answer);
      expect(document.querySelector('[data-box="0"]')?.getAttribute('aria-pressed')).toBe('true');
    }
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(answerOnPage()).toMatchObject({ boxes: [] });
    rect.mockRestore();
  });

  it('keeps a half filled rubric', async () => {
    const user = userEvent.setup();
    const data = workData('pairwise');
    openWork(data);
    await user.type(await screen.findByLabelText('Rationale'), 'Seven is prime');
    await user.keyboard('{Tab}');
    await user.click(screen.getByRole('radio', { name: 'A is better' }));
    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('radio', { name: 'Split' }));
    expect(screen.getByLabelText('Rationale')).toHaveProperty('value', 'Seven is prime');
    expect(screen.getByRole('radio', { name: 'A is better' })).toHaveProperty('checked', true);
  });

  it('is saved for the kind, with size and spacing, and holds for the next task', async () => {
    const user = userEvent.setup();
    openWork(
      (params: { assignmentId?: string }) => workData('ner', {}, params.assignmentId),
      () => redirect('/work/a2'),
    );
    await user.click(await screen.findByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('radio', { name: 'Wide' }));
    await user.click(screen.getByRole('radio', { name: 'Largest' }));
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    await waitFor(() =>
      expect(saved.at(-1)).toEqual({
        kind: 'ner',
        layout: 'WIDE',
        textSize: 'LARGEST',
        density: 'COMPACT',
      }),
    );
    // the loader still answers with the old choice, as when a save is on its way
    await user.click(screen.getByRole('button', { name: 'Submit and next' }));
    await screen.findByText('ref ref-a2');
    expect(frame().dataset).toMatchObject({
      layout: 'WIDE',
      textSize: 'LARGEST',
      density: 'COMPACT',
    });
  });

  it('says so when the choice could not be saved, and stays on the task', async () => {
    const user = userEvent.setup();
    saveWorks = false;
    openWork(workData('text_classification'));
    await user.click(await screen.findByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('radio', { name: 'Focus' }));
    await screen.findByText(/could not be saved/);
    expect(frame().dataset.layout).toBe('FOCUS');
    saveWorks = true;
    await user.click(screen.getByRole('radio', { name: 'As the project has it' }));
    await waitFor(() => expect(screen.queryByText(/could not be saved/)).toBeNull());
    expect(frame().dataset.layout).toBe('STANDARD');
  });

  it('is not offered in a project that locks it; size and spacing still are', async () => {
    const user = userEvent.setup();
    openWork(
      workData('ner', {
        view: view({
          project: { layout: 'WIDE', locked: true },
          choice: { ...NO_CHOICE, layout: 'FOCUS' },
        }),
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'View' }));
    expect(frame().dataset.layout).toBe('WIDE');
    expect(screen.queryByRole('radio', { name: 'Focus' })).toBeNull();
    expect(screen.getByText(/same layout for everyone/)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Large' }));
    // the own layout for other projects is not lost by it
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ layout: 'FOCUS', textSize: 'LARGE' }));
    await expectAccessible();
  });
});

describe('the focus layout', () => {
  const focus = view({ choice: { ...NO_CHOICE, layout: 'FOCUS' } });

  it('has the instructions behind a key, and gives focus back', async () => {
    const user = userEvent.setup();
    openWork(workData('text_classification', { view: focus }));
    const label = await screen.findByRole('radio', { name: /positive/ });
    expect(instructions().hidden).toBe(true);
    const button = screen.getByRole('button', { name: 'Instructions (e)' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => label.focus());
    await user.keyboard('e');
    expect(instructions().hidden).toBe(false);
    expect(document.activeElement).toBe(instructions());
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await expectAccessible();
    await user.keyboard('e');
    expect(instructions().hidden).toBe(true);
    expect(document.activeElement).toBe(label);
    await user.click(button);
    expect(instructions().hidden).toBe(false);
  });

  it('does not take the letter from a text box', async () => {
    const user = userEvent.setup();
    openWork(workData('pairwise', { view: focus }));
    await user.type(await screen.findByLabelText('Rationale'), 'better');
    expect(instructions().hidden).toBe(true);
  });

  it('still shows warnings, taking back and errors', async () => {
    const user = userEvent.setup();
    const data = workData('ner', {
      view: focus,
      takeBack: { id: 'a0', until: new Date(Date.now() + 60_000).toISOString() },
    });
    data.assignment.expiresAt = new Date(Date.now() + 60_000).toISOString();
    data.assignment.draftNote = 'One span was left out.';
    openWork(data, () => ({ error: 'This task is no longer yours.' }));
    const main = within(await screen.findByRole('main'));
    expect(main.getByText(/Less than two minutes left/)).toBeTruthy();
    expect(main.getByRole('button', { name: 'I need more time' })).toBeTruthy();
    expect(main.getByRole('button', { name: 'Take back the last task' })).toBeTruthy();
    expect(main.getByText('One span was left out.')).toBeTruthy();
    expect(main.getByRole('timer')).toBeTruthy();
    await user.click(main.getByRole('button', { name: 'Submit and next' }));
    await main.findByText('This task is no longer yours.');
    // none of them is in a part that the stylesheet hides here
    for (const element of document.querySelectorAll('.work-extra')) {
      expect(element.querySelector('button, [role]')).toBeNull();
    }
  });

  it('opens changed instructions by itself, and keeps the notice when they are closed', async () => {
    const user = userEvent.setup();
    openWork(workData('ner', { view: focus, instructionsChanged: true }));
    await screen.findByText(/instructions were updated/);
    expect(instructions().hidden).toBe(false);
    await user.keyboard('e');
    expect(instructions().hidden).toBe(true);
    expect(screen.getByText(/instructions were updated/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Read the instructions' }));
    expect(instructions().hidden).toBe(false);
    expect(document.activeElement).toBe(instructions());
  });

  it('opens them for someone who has not handed anything in yet', async () => {
    openWork(workData('ner', { view: focus, firstTask: true }));
    await screen.findByText('Submit and next');
    expect(instructions().hidden).toBe(false);
  });

  it('goes to the instructions and back with the same key in the other layouts', async () => {
    const user = userEvent.setup();
    openWork(workData('text_classification'));
    const label = await screen.findByRole('radio', { name: /positive/ });
    act(() => label.focus());
    await user.keyboard('e');
    expect(document.activeElement).toBe(instructions());
    await user.keyboard('e');
    expect(document.activeElement).toBe(label);
    expect(instructions().hidden).toBe(false);
  });
});

describe('the revise page', () => {
  function revise(kind: Kind, given: WorkViewData): Awaited<ReturnType<typeof reviseLoader>> {
    return {
      userTag: 'tag-u1',
      mode: 'revise',
      corrected: null,
      goldCheck: null,
      id: 'a1',
      projectName: 'Reviews',
      view: given,
      instructionsHtml: '<p>Read the task and label it.</p>',
      instructionsChanged: false,
      checks: { list: [], timeLimitMinutes: 30, secondsBefore: 0 },
      schema: KINDS[kind].schema,
      data: KINDS[kind].data,
      answer: { spans: [{ start: 0, end: 12, label: 'PERSON' }] },
      draft: null,
      draftNote: null,
      draftSeconds: 0,
      feedback: 'The place is missing.',
      categories: ['Something was missed'],
      takenBack: false,
      dispute: null,
      disputeUntil: null,
      disputeClosed: null,
      editable: true,
    };
  }

  it('has the same layouts, and a switch keeps the changes', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/my-work/:assignmentId',
      url: '/my-work/a1',
      Component: MyWorkRevise,
      loaderData: revise('ner', view({ project: { layout: 'WIDE', locked: false } })),
    });
    await user.click(await screen.findByRole('button', { name: /^Remove PERSON/ }));
    expect(answerOnPage()).toEqual({ spans: [] });
    expect(frame().dataset.layout).toBe('WIDE');
    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.click(screen.getByRole('radio', { name: 'Focus' }));
    expect(frame().dataset.layout).toBe('FOCUS');
    expect(answerOnPage()).toEqual({ spans: [] });
    expect(screen.getByText('The place is missing.')).toBeTruthy();
    await expectAccessible();
    act(() => screen.getByRole('group', { name: 'Text to label' }).focus());
    await user.keyboard('e');
    expect(instructions().hidden).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(answerOnPage()).toMatchObject({ spans: [{ label: 'PERSON' }] });
  });
});
