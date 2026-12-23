import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BUILTIN_TEMPLATES } from '~/domain/builtin-templates';
import { parseProjectForm } from '~/domain/project-form';
import { carriedValues, readCarried, SETUP_PARTS, type ProjectSetup } from '~/domain/project-setup';
import { KIND_TO_ENUM, SCHEMA_TEMPLATES } from '~/domain/task-schema';
import NewProject from '~/routes/project-new';
import Templates from '~/routes/templates';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Template = {
  ref: string;
  name: string;
  description: string;
  setup: ProjectSetup;
  pay: { payMode: 'PER_TASK' | 'HOURLY'; rateCents: number } | null;
  examples: Array<Record<string, unknown>>;
};

/** Nothing in it has its usual value, so a setting that gets lost on the way is seen. */
const OWN: Template = {
  ref: 'own1',
  name: 'Ticket triage',
  description: 'Where a ticket goes',
  pay: { payMode: 'HOURLY', rateCents: 1850 },
  examples: [],
  setup: {
    schema: SCHEMA_TEMPLATES.text_classification,
    instructions: '# Read first',
    prelabel: { rule: 'keywords', labels: { positive: ['great'] } },
    checks: [{ id: 'fast', rule: 'too_fast', severity: 'warning', settings: { seconds: 5 } }],
    errorCategories: [{ key: 'tone', label: 'Wrong tone' }],
    errorCategoryRequired: true,
    modelColumns: null,
    overlap: 3,
    timeLimitMinutes: 12,
    reviewRequired: false,
    reviewSamplePercent: 40,
    reviewStages: [
      { key: 'a1', name: 'First', who: { kind: 'reviewers' }, share: 100, sendBack: 'annotator' },
      { key: 'b2', name: 'Expert', who: { kind: 'managers' }, share: 25, sendBack: 'previous' },
    ],
    disputeWindowDays: 3,
    goldFeedback: false,
    queueOrder: 'SHUFFLED',
    goldEvery: 20,
    dailyTaskLimit: 50,
    agreementThreshold: 0.7,
    maxExtraAnnotators: 2,
    qualificationRequired: true,
    qualificationPassPercent: 90,
    workLayout: 'WIDE',
    workLayoutLocked: true,
    llmCheck: {
      rules: ['The label fits the text'],
      model: 'claude-haiku-5-5',
      samplePercent: 25,
      onFail: 'SPOT_CHECK',
      dailyLimit: 30,
    },
    llmSuggester: {
      guidance: 'Sarcasm is negative',
      model: 'claude-haiku-5-5',
      holdoutPercent: 20,
      dailyLimit: 40,
    },
  },
};

const ALL: Template[] = [OWN, ...BUILTIN_TEMPLATES.map((t) => ({ ...t, pay: null }))];

function openNew(url = '/projects/new', more: string[] = []) {
  const templates = [
    ...ALL.map(({ ref, name, description, setup }) => ({
      ref,
      name,
      description,
      kind: KIND_TO_ENUM[setup.schema.kind],
      builtin: ref !== OWN.ref,
    })),
    ...more.map((name) => ({
      ref: `own-${name.at(-1)}`,
      name,
      description: '',
      kind: 'NER',
      builtin: false,
    })),
  ];
  renderPage({
    path: '/projects/new',
    url,
    Component: NewProject,
    loaderData: (_: unknown, address: string) => {
      const ref = new URL(address).searchParams.get('template');
      const picked = ALL.find((t) => t.ref === ref) ?? null;
      return { templates, picked, problem: ref && !picked ? 'missing' : null };
    },
  });
}

const form = () =>
  new FormData(screen.getByRole('button', { name: 'Create project' }).closest('form')!);

afterEach(() => vi.restoreAllMocks());

describe('the gallery on the new project page', () => {
  it('fills the form from a template so that posting it gives the same setup', async () => {
    openNew('/projects/new?template=own1');
    await screen.findByRole('heading', { name: 'Started from “Ticket triage”' });
    // the name is the one thing that is left to fill in
    expect(form().get('name')).toBe('');
    const posted = form();
    posted.set('name', 'July tickets');
    const parsed = parseProjectForm(posted);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const { carried, left } = readCarried(
      String(posted.get('carried')),
      posted.getAll('carry').map(String),
      parsed.value,
    );
    expect(left).toEqual([]);
    const got: Record<string, unknown> = { ...parsed.value, ...carried };
    // a new setting that is `setup` but has no field in the form fails here
    for (const part of SETUP_PARTS) expect(got[part], part).toEqual(OWN.setup[part]);
    expect(parsed.value).toMatchObject({
      description: 'Where a ticket goes',
      payMode: 'HOURLY',
      rateCents: 1850,
    });
    expect(posted.get('template')).toBe('own1');
    expect(carried).toEqual(carriedValues(OWN.setup));
    await expectAccessible();
  });

  it('is a list of links, and picking one puts the focus on what happened', async () => {
    const user = userEvent.setup();
    openNew();
    await screen.findByRole('heading', { name: 'Start from a template' });
    await expectAccessible();
    const link = screen.getByRole('link', { name: 'Chat response rating' });
    await user.click(link);
    const heading = await screen.findByRole('heading', {
      name: 'Started from “Chat response rating”',
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByText(/The template has no rate, so set one under Pay/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Image quality' })).toBeNull();
    // the preview shows one of its rows
    expect(screen.getByRole('combobox', { name: 'Shown with' })).toBeTruthy();
    expect(screen.getByText(/three quick breakfasts/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Choose another' }));
    await user.click(screen.getByRole('link', { name: 'Named entities in news' }));
    await screen.findByRole('heading', { name: 'Started from “Named entities in news”' });
    expect(JSON.parse(String(form().get('schema'))).kind).toBe('ner');
    await user.click(screen.getByRole('link', { name: 'Start empty' }));
    await screen.findByRole('heading', { name: 'Start from a template' });
    expect(form().get('instructions')).toBe('');
    expect(form().get('template')).toBeNull();
  });

  it('asks before it replaces what was entered, by typing or by a button', async () => {
    const user = userEvent.setup();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    openNew();
    const link = await screen.findByRole('link', { name: 'Image quality' });
    await user.click(screen.getByRole('button', { name: 'Bounding boxes' }));
    await user.click(link);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Start from a template' })).toBeTruthy();
    expect(JSON.parse(String(form().get('schema'))).kind).toBe('bbox');
    ask.mockReturnValue(true);
    await user.click(link);
    await screen.findByRole('heading', { name: 'Started from “Image quality”' });
    // nothing entered since: no question
    await user.click(screen.getByRole('link', { name: 'Start empty' }));
    await screen.findByRole('heading', { name: 'Start from a template' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('can be searched once there are many', async () => {
    const user = userEvent.setup();
    openNew(
      '/projects/new',
      Array.from({ length: 5 }, (_, i) => `Entités ${i}`),
    );
    const box = await screen.findByRole('searchbox', { name: 'Search the templates' });
    await user.type(box, 'entites 3');
    expect(screen.getByRole('link', { name: 'Entités 3' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Image quality' })).toBeNull();
    expect(screen.getByText(`1 of ${ALL.length + 5} templates`)).toBeTruthy();
    await user.clear(box);
    await user.type(box, 'zebra');
    expect(screen.getByText('No template has these words.')).toBeTruthy();
    await expectAccessible();
  });

  it('says so when the template is gone', async () => {
    openNew('/projects/new?template=gone');
    expect((await screen.findByText(/That template is not there/)).textContent).toContain(
      'pick another one or start empty',
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});

describe('the page of the organisation’s templates', () => {
  const template = {
    id: 't1',
    name: 'Ticket triage',
    description: 'Where a ticket goes',
    kind: 'TEXT_CLASSIFICATION',
    createdAt: new Date('2026-12-01T10:00:00Z'),
    createdBy: { name: 'Pat' },
  };
  const open = (templates: object[], action?: () => unknown) =>
    renderPage({
      path: '/templates',
      url: '/templates',
      Component: Templates,
      loaderData: { templates },
      action,
    });

  it('names the template in every action', async () => {
    open([template]);
    const row = (await screen.findByRole('heading', { name: 'Ticket triage' })).closest('li')!;
    expect(within(row).getByRole('link', { name: 'Download Ticket triage' })).toHaveProperty(
      'pathname',
      '/templates/t1/export',
    );
    expect(within(row).getByRole('link', { name: 'New project from Ticket triage' })).toBeTruthy();
    expect(within(row).getByText(/by Pat/)).toBeTruthy();
    await expectAccessible();
  });

  it('removes only after a question', async () => {
    const user = userEvent.setup();
    const action = vi.fn(() => null);
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open([template], action);
    await user.click(await screen.findByRole('button', { name: 'Remove Ticket triage' }));
    expect(ask.mock.calls[0][0]).toContain('Projects made from it do not change');
    expect(action).not.toHaveBeenCalled();
  });

  it('shows a refused name on its own row, and is accessible when empty', async () => {
    const user = userEvent.setup();
    const other = { ...template, id: 't2', name: 'Second' };
    open([template, other], () => ({ changed: { id: 't2', errors: { name: 'Taken' } } }));
    const row = (await screen.findByRole('heading', { name: 'Second' })).closest('li')!;
    await user.click(within(row).getByText(/^Rename/));
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    expect((await within(row).findByRole('alert')).textContent).toBe('Taken');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('is accessible when it is empty', async () => {
    open([]);
    await screen.findByText('No templates yet');
    await expectAccessible();
  });
});
