import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { InstructionChangeFields } from '~/components/instructions/change-fields';
import { compareTexts, describeTextDiff } from '~/domain/text-diff';
import ProjectInstructions, {
  type loader as instructionsLoader,
} from '~/routes/project-instructions';
import ProjectOverview, { type loader as overviewLoader } from '~/routes/project-overview';
import Review from '~/routes/review';

import { expectAccessible } from './axe';
import { renderPage } from './render';
import { review } from './review-fixture';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-12-20T10:00:00Z');
const LONG = 'word '.repeat(120);
const BEFORE = `# Rules\n\nIrony is neutral.\n\nFirst rule here.\nSecond rule here.\n${LONG}start\n<b>old</b>`;
const AFTER = `# Rules\n\nIrony is negative.\n\nSecond rule here.\nFirst rule here.\n${LONG}end\n<img src=x onerror=alert(1)>`;

function comparison(from = 1, to = 3) {
  const diff = compareTexts(BEFORE, AFTER);
  return { from, to, diff, summary: describeTextDiff(diff) };
}

const versions = [7, 6, 5, 4, 3, 2, 1].map((number) => ({
  number,
  note: number === 3 ? 'Irony is negative now' : '',
  mustConfirm: number === 3,
  by: number === 1 ? null : 'Pat Manager',
  createdAt: at,
}));

const reading: Data<typeof instructionsLoader> = {
  projectId: 'p1',
  current: 3,
  known: 1,
  mustRead: true,
  confirmedAt: null,
  comparison: comparison(),
  notes: versions.filter((v) => v.number === 2 || v.number === 3),
  back: null,
  canConfirm: true,
  instructionsHtml: '<h3>Rules</h3><p>Irony is negative.</p>',
};

describe('the page that shows what changed', () => {
  const open = (data: Data<typeof instructionsLoader>, action?: () => unknown) =>
    renderPage({
      path: '/projects/:projectId/instructions',
      url: '/projects/p1/instructions',
      Component: ProjectInstructions,
      loaderData: data,
      action,
    });

  it('has the comparison next to the full text, said in words as well as in colour', async () => {
    open(reading);
    expect(
      await screen.findByRole('region', { name: /What changed since version 1/ }),
    ).toBeTruthy();
    const list = within(screen.getByRole('list', { name: 'Changes, line by line' }));
    const lines = list.getAllByRole('listitem').map((li) => li.textContent);
    expect(lines.some((t) => t?.includes('Line 3, before the change: '))).toBe(true);
    expect(lines.some((t) => t?.includes('[gone: neutral'))).toBe(true);
    expect(lines.some((t) => t?.includes('[new: negative'))).toBe(true);
    expect(lines.some((t) => /moved (from|to) line \d/.test(t ?? ''))).toBe(true);
    expect(lines.some((t) => /\[\d+ characters that stayed\]/.test(t ?? ''))).toBe(true);
    expect(screen.getByRole('region', { name: 'The full text' }).textContent).toContain(
      'Irony is negative.',
    );
    await expectAccessible();
  });

  it('shows the source as text: nothing of either version becomes markup', async () => {
    open(reading);
    const list = await screen.findByRole('list', { name: 'Changes, line by line' });
    expect(list.querySelector('img, b')).toBeNull();
    expect(list.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('sends the version that is on the page', async () => {
    const sent: Array<[string, FormDataEntryValue]> = [];
    renderPage({
      path: '/projects/:projectId/instructions',
      url: '/projects/p1/instructions',
      Component: ProjectInstructions,
      loaderData: reading,
      action: async ({ request }) => {
        sent.push(...(await request.formData()).entries());
        return { error: 'The instructions changed again while you were reading.' };
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'I have read this' }));
    expect(await screen.findByText(/changed again while you were reading/)).toBeTruthy();
    expect(Object.fromEntries(sent)).toEqual({ version: '3', intent: 'confirm' });
  });

  it('is only the text for a newcomer, and has no button for who does not label', async () => {
    open({ ...reading, known: null, comparison: null, canConfirm: false, mustRead: false });
    expect(await screen.findByText('Irony is negative.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Changes, line by line' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'I have read this' })).toBeNull();
    await expectAccessible();
  });
});

describe('the overview', () => {
  const overview: Data<typeof overviewLoader> = {
    queueMessage: null,
    needsQualification: false,
    activeAssignmentId: null,
    canAnnotate: true,
    practice: { done: 0, of: 0 },
    progress: null,
    choices: { title: 'Labels (pick one)', items: ['positive', 'negative'] },
    mustRead: true,
    versions,
    comparison: comparison(),
    confirmations: { confirmed: 1, annotators: 3, asking: true },
    project: {
      id: 'p1',
      status: 'ACTIVE',
      name: 'Reviews',
      description: '',
      overlap: 1,
      timeLimitMinutes: 30,
      dailyTaskLimit: null,
      review: 'Every submission',
    },
    instructionsHtml: '<p>Irony is negative.</p>',
  };
  const open = (data: Partial<Data<typeof overviewLoader>> = {}) =>
    renderPage({
      path: '',
      url: '/projects/p1',
      Component: ProjectOverview,
      loaderData: { ...overview, ...data },
      inProject: true,
    });

  it('says why there is no work and lists the versions, with a comparison', async () => {
    open();
    expect(
      (await screen.findByRole('link', { name: 'Read the instructions' })).getAttribute('href'),
    ).toBe('/projects/p1/instructions');
    expect(screen.queryByRole('button', { name: 'Start labeling' })).toBeNull();
    expect(screen.getByText(/1 of 3 annotators confirmed version 7/)).toBeTruthy();
    expect(screen.getByText('2 earlier versions')).toBeTruthy();
    expect((screen.getByLabelText('Compare') as HTMLSelectElement).value).toBe('1');
    expect((screen.getByLabelText('with') as HTMLSelectElement).value).toBe('3');
    expect(screen.getByText(/^Version 1 compared with version 3/).getAttribute('role')).toBe(
      'status',
    );
    await expectAccessible();
  });

  it('lets a claim they hold go on, and has no card for a single version', async () => {
    open({
      activeAssignmentId: 'a1',
      versions: versions.slice(-1),
      comparison: null,
      confirmations: null,
    });
    await screen.findByText('Irony is negative.');
    expect(screen.queryByRole('link', { name: 'Read the instructions' })).toBeNull();
    expect(screen.queryByText('Versions of the instructions')).toBeNull();
  });
});

describe('the settings form', () => {
  function Form() {
    const [text, setText] = useState('Old text');
    return (
      <main>
        <label>
          Instructions
          <textarea value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <InstructionChangeFields saved="Old text" text={text} />
      </main>
    );
  }

  it('asks about the change only while there is one, and the confirmation is off', async () => {
    render(<Form />);
    expect(screen.queryByRole('group')).toBeNull();
    const area = screen.getByLabelText('Instructions');
    await userEvent.type(area, ' and more');
    const box = screen.getByRole('checkbox', { name: /have to confirm/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await expectAccessible();
    await userEvent.clear(area);
    await userEvent.type(area, 'Old text');
    expect(screen.queryByRole('group')).toBeNull();
  });
});

describe('the review page', () => {
  it('says that the answer was made under older instructions, with what changed since', async () => {
    renderPage({
      path: '/review/:assignmentId',
      url: '/review/a1',
      Component: Review,
      loaderData: {
        ...review('text_classification'),
        olderInstructions: { text: 'Made under version 1.', comparison: comparison() },
      },
    });
    const heading = await screen.findByRole('heading', { name: 'Older instructions' });
    const panel = heading.parentElement as HTMLElement;
    expect(within(panel).getByText('Made under version 1.')).toBeTruthy();
    await userEvent.click(within(panel).getByText('What changed since version 1'));
    expect(within(panel).getByRole('list', { name: 'Changes, line by line' })).toBeTruthy();
    await expectAccessible();
  });
});
