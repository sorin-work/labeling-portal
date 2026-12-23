import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { MovedFrom } from '~/components/move-report';
import type { MoveReport } from '~/domain/moving/common';
import type { MovePreview } from '~/models/move.server';
import MovePage, { type loader as moveLoader } from '~/routes/project-move';

import { expectAccessible } from './axe';
import { renderPage } from './render';

afterEach(cleanup);

const loaderData: Awaited<ReturnType<typeof moveLoader>> = {
  projects: [{ id: 'p1', name: 'Reviews', kind: 'Text classification' }],
  target: '',
  takesFiles: false,
  once: '0-0-0-0-1',
};

const preview: MovePreview = {
  tool: 'label_studio',
  kind: 'Named entities',
  rows: 43,
  answered: 40,
  open: 2,
  leftOut: 1,
  asks: [],
  merged: 3,
  blank: 0,
  labels: [
    { label: 'Person', count: 30, known: true },
    { label: 'Place', count: 12, known: false },
  ],
  questions: [],
  fields: ['text'],
  examples: [{ line: 1, text: 'Mira Holm moved', answer: '“Mira Holm” (Person)' }],
  notes: ['Predictions of 4 tasks are not taken over.'],
  problems: [
    { line: 7, loss: 'no_answer', message: 'Two entities overlap, and here they cannot' },
    { line: 9, loss: 'left_out', message: 'It has no data' },
  ],
  more: 5,
  unit: 'item',
  missingPictures: 0,
  canKeepPictures: false,
  seen: 'hash-1',
};

/** Opens the page; the n-th sent form gets the n-th answer. Returns the pressed buttons. */
function show(answers: Array<ReturnType<typeof data>>, over: Partial<typeof loaderData> = {}) {
  const pressed: string[] = [];
  let sent = 0;
  renderPage({
    path: '/projects/move',
    url: '/projects/move',
    Component: MovePage,
    loaderData: { ...loaderData, ...over },
    // each answer is an object of its own, as it is when it comes from a server
    action: () => {
      const { data: body, init } = answers[Math.min(sent++, answers.length - 1)];
      return data(structuredClone(body), init ?? undefined);
    },
  });
  const onSubmit = (event: SubmitEvent) => {
    // vitest cannot turn a file field of jsdom into a request, so it stays behind
    screen.getByLabelText('File').removeAttribute('name');
    const button = event.submitter as HTMLButtonElement | null;
    pressed.push(`${button?.name}=${button?.value}`);
  };
  document.addEventListener('submit', onSubmit, true);
  onTestFinished(() => document.removeEventListener('submit', onSubmit, true));
  return pressed;
}

async function look(user: ReturnType<typeof userEvent.setup>) {
  // jsdom does not count a file that a test chose
  (await screen.findByLabelText('File')).removeAttribute('required');
  await user.click(screen.getByRole('button', { name: 'Look at the file' }));
}

/** The name comes from the file, which jsdom does not have. */
const nameIt = async (user: ReturnType<typeof userEvent.setup>) =>
  user.type(await screen.findByLabelText('Name of the new project'), 'Moved');

describe('the page that moves work over', () => {
  it('shows what is in the file before there is a button that creates anything', async () => {
    const user = userEvent.setup();
    const pressed = show([data({ preview })]);
    await screen.findByLabelText('File');
    expect(screen.queryByRole('button', { name: /Create the project/ })).toBeNull();
    await look(user);

    const title = await screen.findByRole('heading', { name: 'Label Studio, named entities' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    const panel = title.closest('section')!;
    expect(panel.textContent).toContain('40 tasks with an answer, 2 without one, 1 left out.');
    expect(panel.textContent).toContain('Place · 12 (not in the project)');
    expect(screen.getByRole('heading', { name: 'What does not come over (7)' })).toBeTruthy();
    const problems = within(screen.getByRole('list', { name: 'Problems' }));
    expect(problems.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'item 7 (without its answer): Two entities overlap, and here they cannot',
      'item 9 (not taken in): It has no data',
      'and 5 more',
    ]);
    await expectAccessible();

    await nameIt(user);
    await user.click(screen.getByRole('button', { name: 'Create the project with 42 tasks' }));
    expect(pressed).toEqual(['intent=move-read', 'intent=move']);
  });

  it('asks for another look after anything was changed', async () => {
    const user = userEvent.setup();
    show([data({ preview })]);
    await look(user);
    await nameIt(user);
    await user.click(screen.getByRole('radio', { name: /^Gold/ }));
    expect(screen.queryByRole('button', { name: /Create the project/ })).toBeNull();
    expect(screen.getByText(/Before your last change/)).toBeTruthy();
    // looking first is only for answers that become results
    expect(screen.queryByLabelText(/A reviewer looks/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Look at the file again' }));
    expect(await screen.findByRole('button', { name: /Create the project/ })).toBeTruthy();
  });

  it('asks only what the file does not say', async () => {
    const user = userEvent.setup();
    const plans = {
      chosen: 'region:label',
      all: [
        { key: 'region:label', label: 'label', tasks: 4 },
        { key: 'whole', label: 'tone', tasks: 3 },
      ],
    };
    show([
      data({ error: 'Give the names of the numbers.', asks: ['names'] }, { status: 400 }),
      data({
        preview: { ...preview, asks: ['size'], plans, missingPictures: 2, canKeepPictures: true },
      }),
    ]);
    await screen.findByLabelText('File');
    expect(screen.queryByLabelText('What the numbers stand for')).toBeNull();
    await look(user);
    expect(await screen.findByText('Give the names of the numbers.')).toBeTruthy();
    expect(screen.getByLabelText('What the numbers stand for')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Look at the file' }));
    expect(await screen.findByLabelText('Which question')).toBeTruthy();
    expect(screen.getByLabelText('Width')).toBeTruthy();
    expect(screen.getByLabelText('Where the pictures are')).toBeTruthy();
    expect(screen.getByRole('button', { name: /without tasks, to send its/ })).toBeTruthy();
    // it was answered once and stays
    expect(screen.getByLabelText('What the numbers stand for')).toBeTruthy();
    await expectAccessible();
  });

  it('asks about rows that are there already in place of the button', async () => {
    const user = userEvent.setup();
    const duplicates = {
      rows: 42,
      inProject: 3,
      inFile: 0,
      leftOut: 0,
      complete: true,
      unit: 'item',
      examples: [],
    };
    show([
      data({ preview }),
      data({ preview, error: 'There already.', duplicates }, { status: 409 }),
    ]);
    await look(user);
    await nameIt(user);
    await user.click(screen.getByRole('button', { name: /Create the project/ }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Create the project with/ })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Leave them out, import 39 rows' })).toBeTruthy();
    // answers from elsewhere are not paid, so nobody is warned about that
    expect(document.body.textContent).not.toContain('paid again');
    await expectAccessible();
  });
});

describe('the page of a batch from another tool', () => {
  it('says what its answers count for and what did not come over', async () => {
    const report: MoveReport = {
      as: 'done',
      answered: 40,
      open: 2,
      leftOut: 0,
      unit: 'item',
      problems: [{ line: 7, loss: 'no_answer', message: 'Two entities overlap' }],
      more: 0,
    };
    const { container } = render(<MovedFrom tool="label_studio" report={report} />);
    expect(container.textContent).toContain('Moved over from Label Studio: 40 tasks');
    expect(container.textContent).toContain('not for pay, speed or anybody’s scores');
    expect(screen.getByText('What did not come over (1)')).toBeTruthy();
    await expectAccessible(container);
  });
});
