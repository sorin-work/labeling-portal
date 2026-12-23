import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { redirect } from 'react-router';
import { describe, expect, it } from 'vitest';

import { categoriesFor, categoryLabel } from '~/domain/error-categories';
import { auditResults, type AuditedItem } from '~/domain/quality-audit';
import QualityAudit, { type loader as auditLoader } from '~/routes/quality-audit';
import QualityAuditItem, { type loader as itemLoader } from '~/routes/quality-audit-item';
import QualityAuditNew, { type loader as newLoader } from '~/routes/quality-audit-new';
import QualityAudits, { type loader as listLoader } from '~/routes/quality-audits';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS, type Kind } from './fixtures';
import { renderPage } from './render';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;
type ItemData = Data<typeof itemLoader>;

const at = new Date('2026-11-20T10:00:00Z');

const answers = {
  text_classification: { labels: ['positive'] },
  image_classification: { labels: ['person', 'car'] },
  ner: { spans: [{ start: 0, end: 12, label: 'PERSON' }] },
  pairwise: {
    preference: 'A',
    scores: { a: { helpful: 4, correct: 5 }, b: { helpful: 2, correct: 1 } },
    rationale: 'A names a prime, B does not.',
  },
  bbox: {
    boxes: [{ x: 10, y: 20, w: 30, h: 40, label: 'car' }],
    imageWidth: 640,
    imageHeight: 480,
  },
  form: { values: { fits: false, wrong: ['colour'], items: 2, clear: 4 } },
  conversation: {
    turns: [{ turn: 3, ratings: { helpful: 5, correct: 4 }, tags: ['made up'] }],
    wrongTurn: 3,
    overall: { overall: 4 },
  },
  ranking: {
    ranking: [['r1', 'r3'], ['r2']],
    scores: { r1: { helpful: 4 }, r2: { helpful: 1 }, r3: { helpful: 5 } },
    rationale: 'Nine can be divided by three.',
  },
} as const;

function itemData(kind: Kind, id = 'i2', more: Partial<ItemData> = {}): ItemData {
  const position = Number(id.slice(1));
  return {
    project: { id: 'p1', name: 'Reviews' },
    audit: { id: 'au1', name: 'May delivery', createdAt: at, total: 3 },
    auditSchema: KINDS[kind].schema,
    schema: KINDS[kind].schema,
    instructionsHtml: '<p>Label the tone.</p>',
    item: {
      id,
      position,
      reviewStatus: 'FIXED',
      annotator: 'Ann Annotator',
      submittedAt: at,
      activeSeconds: 95,
      revision: 0,
    },
    record: null,
    auditedBy: null,
    editable: true,
    refusal: null,
    categories: categoriesFor(KINDS[kind].schema.kind),
    task: { id: 't1', position: 7, externalId: 'row-7', batch: 'Batch 1', data: KINDS[kind].data },
    timeline: [
      {
        key: 'submitted',
        at,
        text: 'Ann Annotator handed in the answer',
        note: null,
        answer: 'submitted',
        afterDraw: false,
      },
      {
        key: 'review:r1',
        at,
        text: 'Rita Reviewer corrected the answer, quality score 3 of 5',
        note: 'Read the last line.',
        answer: 'review:r1',
        afterDraw: false,
      },
      {
        key: 'drawn',
        at,
        text: 'Drawn for this audit',
        note: null,
        answer: 'drawn',
        afterDraw: false,
      },
    ],
    answers: {
      drawn: answers[kind],
      submitted: answers[kind],
      'review:r1': answers[kind],
    } as never,
    changes: [],
    nav: { previous: position > 1 ? `i${position - 1}` : null, next: `i${position + 1}` },
    ...more,
  };
}

function open(
  loaderData: unknown,
  action?: (args: { request: Request }) => unknown,
  Component: unknown = QualityAuditItem,
) {
  return renderPage({
    path: '/projects/:projectId/audits/:auditId/items/:itemId',
    url: '/projects/p1/audits/au1/items/i2',
    Component,
    loaderData,
    action,
    more: [{ path: '/projects/:projectId/audits/:auditId', Component: () => <h1>The audit</h1> }],
  });
}

const picked = (name: string) => (screen.getByRole('radio', { name }) as HTMLInputElement).checked;
const save = () => screen.getByRole('button', { name: 'Save and go on' }) as HTMLButtonElement;

describe('the audit view', () => {
  for (const kind of KIND_NAMES) {
    it(`for ${kind} has no axe violations, with and without findings`, async () => {
      open(itemData(kind));
      await screen.findByText('Item 2 of 3');
      await expectAccessible();
      const user = userEvent.setup();
      await user.keyboard('w12');
      expect(screen.getAllByRole('combobox')).toHaveLength(2);
      await expectAccessible();
    });
  }

  it('is worked with the keys alone, and posts what was recorded', async () => {
    const user = userEvent.setup();
    const posted: Array<Record<string, FormDataEntryValue[]>> = [];
    open(
      (params: { itemId?: string }) => itemData('text_classification', params.itemId),
      async ({ request }) => {
        const form = await request.formData();
        posted.push(Object.fromEntries([...form.keys()].map((k) => [k, form.getAll(k)])));
        return redirect('/projects/p1/audits/au1/items/i3');
      },
    );
    await screen.findByText('Item 2 of 3');
    // nothing is picked, so there is nothing to save
    expect(save().disabled).toBe(true);
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(posted).toEqual([]);

    await user.keyboard('w1');
    expect(picked('Wrong')).toBe(true);
    // "Something else" needs words and takes the cursor to them; what is typed is text
    await user.keyboard('5');
    await user.keyboard('n 1 r');
    const note = screen.getByRole('textbox', { name: 'Note on finding 2, Something else' });
    expect(document.activeElement).toBe(note);
    expect(note).toHaveProperty('value', 'n 1 r');
    expect(picked('Wrong')).toBe(true);
    // a plain Enter in a field hands nothing in
    await user.keyboard('{Enter}');
    expect(posted).toEqual([]);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await screen.findByText('Item 3 of 3');
    expect(posted).toEqual([
      {
        intent: ['save'],
        revision: ['0'],
        verdict: ['WRONG'],
        findingCategory: ['wrong_choice', 'other'],
        findingSeverity: ['MAJOR', 'MAJOR'],
        findingNote: ['', 'n 1 r'],
        note: [''],
      },
    ]);
    // the next item starts fresh
    expect(picked('Wrong')).toBe(false);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('never lets the answer be changed', async () => {
    const user = userEvent.setup();
    open(itemData('text_classification'));
    await screen.findByText('Item 2 of 3');
    await user.keyboard('2');
    // 2 is a finding here, not the second label
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.queryByRole('radio', { name: /negative/, checked: true })).toBeNull();
  });

  it('walks with n and p, and asks before it leaves something unsaved behind', async () => {
    const user = userEvent.setup();
    open((params: { itemId?: string }) => itemData('text_classification', params.itemId));
    await screen.findByText('Item 2 of 3');
    await user.keyboard('n');
    await screen.findByText('Item 3 of 3');
    await user.keyboard('p');
    await screen.findByText('Item 2 of 3');

    await user.keyboard('rn');
    const dialog = await screen.findByRole('alertdialog', { name: 'Not saved yet' });
    const stay = within(dialog).getByRole('button', { name: 'Stay here' });
    await waitFor(() => expect(document.activeElement).toBe(stay));
    await expectAccessible();
    await user.click(stay);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(picked('Right')).toBe(true);

    await user.click(screen.getByRole('link', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Leave without saving' }));
    await screen.findByText('Item 3 of 3');
    expect(picked('Right')).toBe(false);
  });

  it('shows another version as not the audited one, and goes back', async () => {
    const user = userEvent.setup();
    open(itemData('text_classification'));
    const show = await screen.findByRole('button', { name: /Show the answer: Rita Reviewer/ });
    await user.click(show);
    expect(screen.getByText(/Not the answer under audit: Rita Reviewer corrected/)).toBeTruthy();
    expect(show.getAttribute('aria-pressed')).toBe('true');
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Back to the audited answer' }));
    expect(screen.queryByText(/Not the answer under audit/)).toBeNull();
  });

  it('says why someone cannot audit it, with no form and no keys for one', async () => {
    const user = userEvent.setup();
    open(
      itemData('ner', 'i2', {
        editable: false,
        refusal: 'You reviewed this work, so someone else has to audit it.',
        record: {
          verdict: 'WRONG',
          findings: [{ category: 'missed', severity: 'CRITICAL', note: 'The place' }],
          note: '',
        },
        auditedBy: { name: 'Omar', at },
        changes: ['The answer that counts now is a different one.'],
      }),
    );
    await screen.findByText(/You reviewed this work/);
    expect(screen.queryByRole('button', { name: 'Save and go on' })).toBeNull();
    expect(screen.getByText('Something was missed')).toBeTruthy();
    expect(screen.getByText(/has changed since it was drawn/)).toBeTruthy();
    await user.keyboard('r1');
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    await expectAccessible();
  });

  it('keeps what was written in sight when somebody else was faster', async () => {
    const user = userEvent.setup();
    let taken = false;
    open(
      () =>
        taken
          ? itemData('text_classification', 'i2', {
              editable: false,
              refusal: 'Another auditor has done this item.',
              auditedBy: { name: 'Omar', at },
            })
          : itemData('text_classification'),
      () => {
        taken = true;
        return { error: 'Omar audited this item in the meantime. Yours was not saved.' };
      },
    );
    await screen.findByText('Item 2 of 3');
    await user.keyboard('we');
    await user.keyboard('my long note');
    await user.click(save());
    await screen.findByText(/Yours was not saved/);
    expect(await screen.findByText('Yours, not saved')).toBeTruthy();
    expect(screen.getByText('my long note')).toBeTruthy();
    // and nothing holds them back from leaving
    await user.keyboard('n');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('records nothing about a picture that did not load', async () => {
    const user = userEvent.setup();
    open(itemData('image_classification'));
    await screen.findByText('Item 2 of 3');
    await user.keyboard('r');
    expect(save().disabled).toBe(false);
    act(() => {
      screen.getByRole('img', { name: 'The image to classify' }).dispatchEvent(new Event('error'));
    });
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/did not load, so the answer cannot be judged/)).toBeTruthy();
  });
});

describe('the pages of the audits', () => {
  const page = { page: 1, pageCount: 1, pageSize: 50, skip: 0, take: 50, total: 2 };
  const ann = { id: 'u1', name: 'Ann' };
  const drawn: AuditedItem[] = [
    {
      annotator: ann,
      reviewer: { id: 'u2', name: 'Rita' },
      verdict: 'WRONG',
      findings: [{ category: 'missed', severity: 'MAJOR', note: '' }],
    },
    { annotator: ann, reviewer: null, verdict: null, findings: [] },
  ];
  const auditData = (more: Partial<Data<typeof auditLoader>> = {}): Data<typeof auditLoader> => ({
    projectId: 'p1',
    canManage: true,
    clients: { shown: false, refusal: null },
    audit: {
      id: 'au1',
      name: 'May delivery',
      scope: 'All accepted work in the project',
      population: 40,
      seed: 'abc',
      createdAt: at,
      createdBy: 'Paula',
      closedAt: null,
      closedBy: null,
    },
    total: 2,
    audited: 1,
    forMe: 1,
    started: false,
    nextId: 'i2',
    results: {
      ...auditResults(drawn, 40),
      categories: auditResults(drawn, 40).categories.map((c) => ({
        ...c,
        label: categoryLabel(c.category),
      })),
    },
    stuck: 1,
    people: {
      managers: ['Paula'],
      asked: [{ id: 'u3', name: 'Omar', able: true, open: 1 }],
      notAsked: [{ id: 'u4', name: 'Rita', open: 0, stuck: 0 }],
    },
    show: 'all',
    page,
    items: [
      {
        id: 'i1',
        position: 1,
        task: 4,
        externalId: 'row-4',
        preview: 'A text',
        annotator: 'Ann',
        reviewer: 'Rita',
        audited: true,
        by: 'Omar',
        verdict: 'WRONG',
        findings: ['Something was missed'],
        barred: false,
      },
      {
        id: 'i2',
        position: 2,
        task: 5,
        externalId: null,
        preview: 'Another text',
        annotator: 'Ann',
        reviewer: null,
        audited: false,
        by: null,
        verdict: null,
        findings: [],
        barred: true,
      },
    ],
    ...more,
  });
  const inProject = (path: string, Component: unknown, loaderData: unknown) =>
    renderPage({
      path: `/projects/:projectId/${path}`,
      url: `/projects/p1/${path.replace(':auditId', 'au1')}`,
      Component,
      loaderData,
      inProject: true,
    });

  it('show results with their range and what they cannot say, without axe violations', async () => {
    inProject('audits/:auditId', QualityAudit, auditData());
    await screen.findByText('May delivery');
    expect(screen.getByText('What this sample can and cannot say')).toBeTruthy();
    expect(screen.getByText(/1 of 1 audited items wrong, too few to rely on/)).toBeTruthy();
    const table = screen.getByRole('table', { name: 'By annotator' });
    expect(within(table).getByText('too few to say')).toBeTruthy();
    expect(within(table).getByText('21% to 100%')).toBeTruthy();
    expect(screen.getByText(/cannot be audited by anyone here/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Leave out the 1 item/ })).toBeTruthy();
    await expectAccessible();
  });

  it('show a reviewer who was asked neither results nor the managers’ buttons', async () => {
    inProject(
      'audits/:auditId',
      QualityAudit,
      auditData({ canManage: false, results: null, people: null, stuck: 0 }),
    );
    await screen.findByText('May delivery');
    expect(screen.queryByText('Download CSV')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close the audit' })).toBeNull();
    expect(screen.queryByText(/seed/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Start auditing' })).toBeTruthy();
    await expectAccessible();
  });

  it('list the audits, or say what one is', async () => {
    const list: Data<typeof listLoader> = {
      projectId: 'p1',
      canManage: true,
      audits: [
        {
          id: 'au1',
          name: 'May delivery',
          scope: 'All accepted work in the project',
          population: 40,
          createdAt: at,
          createdBy: 'Paula',
          closedAt: at,
          items: 20,
          audited: 20,
          wrong: 1,
        },
      ],
    };
    const { unmount } = inProject('audits', QualityAudits, list);
    await screen.findByText('1 wrong (5%)');
    await expectAccessible();
    unmount();
    inProject('audits', QualityAudits, { ...list, audits: [] });
    await screen.findByText('No audits yet');
    await expectAccessible();
  });

  it('make one: the count belongs to its filters', async () => {
    const user = userEvent.setup();
    const data: Data<typeof newLoader> = {
      projectId: 'p1',
      batches: [{ id: 'b1', name: 'May' }],
      annotators: [ann],
      reviewers: [],
      askable: [{ id: 'u3', name: 'Omar' }],
      count: 400,
      scopeError: null,
      values: {
        name: 'Audit',
        size: '50',
        batch: '',
        annotator: '',
        reviewer: '',
        from: '',
        to: '',
        auditors: [],
      },
      requestKey: '6f1c1f0e-0000-4000-8000-000000000000',
    };
    // a new object each time, as a loader gives
    inProject('audits/new', QualityAuditNew, () => ({ ...data }));
    await screen.findByText('400 submissions match.');
    expect(screen.getByText(/If one in ten of 50 turned out wrong/)).toBeTruthy();
    await expectAccessible();
    await user.selectOptions(screen.getByLabelText('Batch'), 'May');
    expect(screen.getByText(/The filters changed/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Count' }));
    await screen.findByText('400 submissions match.');
    // the choice is still there after the count
    expect(screen.getByLabelText('Batch')).toHaveProperty('value', 'b1');
    await user.clear(screen.getByLabelText('How many to draw'));
    await user.type(screen.getByLabelText('How many to draw'), '500');
    expect(screen.getByText(/Everything that matches is drawn/)).toBeTruthy();
  });
});
