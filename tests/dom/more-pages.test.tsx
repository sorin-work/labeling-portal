import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { NO_CHOICE } from '~/domain/work-layout';
import MyWorkRevise, { type loader as reviseLoader } from '~/routes/my-work-revise';
import Earnings, { type loader as earningsLoader } from '~/routes/earnings';
import PayLines, { type loader as payLinesLoader } from '~/routes/pay-lines';
import Payouts, { type loader as payoutsLoader } from '~/routes/payouts';
import ProjectQualification, {
  type loader as qualificationLoader,
} from '~/routes/project-qualification';
import ProjectQuality, { type loader as qualityLoader } from '~/routes/project-quality';
import ProjectSettings, { type loader as settingsLoader } from '~/routes/project-settings';
import Review from '~/routes/review';
import TaskDetail, { type loader as taskLoader } from '~/routes/task-detail';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS, type Kind } from './fixtures';
import { renderPage } from './render';
import { answers, llmCheck as check, review } from './review-fixture';

type Data<L extends (...args: never[]) => unknown> = Awaited<ReturnType<L>>;

const at = new Date('2026-11-20T10:00:00Z');

describe('pages have no axe violations', () => {
  for (const kind of KIND_NAMES) {
    it(`review, ${kind}`, async () => {
      renderPage({
        path: '/review/:assignmentId',
        url: '/review/a1',
        Component: Review,
        loaderData: review(kind),
      });
      await screen.findByText('Approve');
      await expectAccessible();
    });
  }
});

function revise(kind: Kind, mode: 'revise' | 'compare'): Data<typeof reviseLoader> {
  return {
    userTag: 'tag-u1',
    mode,
    corrected: mode === 'compare' ? (answers[kind] as never) : null,
    goldCheck: null,
    id: 'a1',
    projectName: 'Reviews',
    schema: KINDS[kind].schema,
    checks: { list: [], timeLimitMinutes: 30, secondsBefore: 0 },
    data: KINDS[kind].data,
    answer: answers[kind] as never,
    draft: null,
    draftNote: null,
    draftSeconds: 0,
    takenBack: false,
    feedback: 'Please look again at the second half.',
    categories: ['Something was missed'],
    editable: mode === 'revise',
    view: { project: { layout: 'STANDARD', locked: false }, choice: NO_CHOICE },
    instructionsHtml: '<p>Read the task and label it.</p>',
    instructionsChanged: false,
    dispute: null,
    disputeUntil: new Date(at.getTime() + 14 * 86_400_000),
    disputeClosed: null,
  };
}

function qualification(kind: Kind): Data<typeof qualificationLoader> {
  return {
    userId: 'u1',
    project: { id: 'p1', name: 'Reviews' },
    schema: KINDS[kind].schema,
    status: {
      qualified: false,
      required: true,
      attempts: 1,
      attemptsLeft: 2,
      lastScore: 50,
      passPercent: 80,
      taskCount: 2,
    },
    justFailed: false,
    practice: 2,
    instructionsHtml: '<p>Label each example.</p>',
    tasks: [
      { id: 'q1', data: KINDS[kind].data },
      { id: 'q2', data: KINDS[kind].data },
    ],
  };
}

function task(kind: Kind): Data<typeof taskLoader> {
  const submission = (id: string, annotator: string) => ({
    id,
    annotator,
    status: 'SUBMITTED' as const,
    reviewStatus: 'APPROVED' as const,
    ref: id.toUpperCase(),
    sampleNote: null,
    heldBy: null,
    claimedAt: at,
    submittedAt: at,
    activeSeconds: 80,
    llmCheck: check,
    goldScore: null,
    goldAttributes: null,
    skipReason: null,
    release: null,
    spotCheckable: false,
    answer: answers[kind] as never,
    corrected: false,
    reviews: [],
  });
  return {
    projectId: 'p1',
    schema: KINDS[kind].schema,
    gold: null,
    openBatches: [],
    canOpenBatch: true,
    canUseAsGold: false,
    adjudication: null,
    exactly: null,
    canEscalate: false,
    clientReturn: null,
    task: {
      id: 't1',
      externalId: 'row-7',
      position: 7,
      status: 'COMPLETE',
      isGold: false,
      goldRetired: false,
      data: KINDS[kind].data,
      row: KINDS[kind].data,
      consensus: answers[kind] as never,
      majority: null,
      agreement: 1,
      extraSlots: 0,
      source: 'majority',
      importedFrom: null,
      adjudicated: null,
      batch: { id: 'b1', name: 'Batch 1' },
    },
    assignments: [submission('a1', 'Ann'), submission('a2', 'Bob')],
  };
}

describe('more pages have no axe violations', () => {
  for (const kind of KIND_NAMES) {
    for (const mode of ['revise', 'compare'] as const) {
      it(`revise (${mode}), ${kind}`, async () => {
        renderPage({
          path: '/my-work/:assignmentId',
          url: '/my-work/a1',
          Component: MyWorkRevise,
          loaderData: revise(kind, mode),
        });
        await screen.findAllByText(/Reviews/);
        await expectAccessible();
      });
    }
    it(`qualification test, ${kind}`, async () => {
      renderPage({
        path: '/projects/:projectId/qualification',
        url: '/projects/p1/qualification',
        Component: ProjectQualification,
        loaderData: qualification(kind),
        inProject: true,
      });
      await screen.findAllByRole('button', { name: /Submit/ });
      await expectAccessible();
    });
    it(`task detail, ${kind}`, async () => {
      renderPage({
        path: '/projects/:projectId/tasks/:taskId',
        url: '/projects/p1/tasks/t1',
        Component: TaskDetail,
        loaderData: task(kind),
        inProject: true,
      });
      await screen.findByText(/Ann/);
      await expectAccessible();
    });
  }
});

describe('a gold task', () => {
  it('shows its panel once, and the attributes beside the score', async () => {
    const problems = vi.spyOn(console, 'error');
    const page = task('bbox');
    renderPage({
      path: '/projects/:projectId/tasks/:taskId',
      url: '/projects/p1/tasks/t1',
      Component: TaskDetail,
      loaderData: {
        ...page,
        gold: {
          isGold: true,
          isQualification: false,
          answer: answers.bbox as never,
          retiredAt: null,
          source: null,
          copies: [],
          revisions: [],
          rescore: null,
          retireImpact: null,
          names: {},
        },
        assignments: page.assignments.map((a, i) => ({
          ...a,
          goldScore: 1,
          goldAttributes: i === 0 ? { same: 3, total: 4 } : null,
        })),
      } satisfies Data<typeof taskLoader>,
      inProject: true,
    });
    await screen.findByText('Attributes 3 of 4');
    expect(screen.getAllByText('Gold task')).toHaveLength(1);
    await expectAccessible();
    expect(problems.mock.calls.filter(([words]) => /same key/.test(String(words)))).toEqual([]);
    problems.mockRestore();
  });
});

const settings: Data<typeof settingsLoader> = {
  sorting: {
    clientName: 'Oak Street Shop',
    ownLabels: 'pilot, support',
    known: { clients: ['Wayfarer Travel'], labels: ['medical'] },
  },
  modelColumns: { saved: { a: 'model_a', b: 'model_b' }, fields: ['model_a', 'model_b', 'topic'] },
  version: 'v1',
  errorCategories: {
    list: [
      { key: 'missed', label: 'Something was missed' },
      { key: 'other', label: 'Something else', needsNote: true },
      { key: 'old', label: 'Too short', removed: true },
    ],
    required: false,
  },
  project: {
    id: 'p1',
    status: 'ACTIVE',
    name: 'Reviews',
    description: 'Product reviews',
    instructions: 'Mark people and places.',
    schema: JSON.stringify(KINDS.ner.schema, null, 2),
    overlap: 2,
    timeLimitMinutes: 30,
    reviewRequired: true,
    reviewSamplePercent: 100,
    disputeWindowDays: 14,
    goldFeedback: true,
    qualificationRequired: false,
    qualificationPassPercent: 80,
    payMode: 'PER_TASK',
    rate: '0.25',
    reviewRate: '0.05',
    queueOrder: 'IMPORT',
    goldEvery: null,
    agreementThreshold: null,
    maxExtraAnnotators: 0,
    dailyTaskLimit: null,
    workLayout: 'STANDARD',
    workLayoutLocked: false,
  },
  limits: { dueDate: '2027-01-10', budget: '250.00' },
  stages: { saved: null, base: 'null', people: [{ userId: 'u9', role: 'REVIEWER', name: 'Rita' }] },
  usage: {
    tasks: 10,
    answers: { submission: 4 },
    names: new Map([['PERSON', { submission: 3 }]]),
    multiLabel: {},
    ties: {},
    scored: {},
    dimensions: new Map(),
    inputs: new Map(),
    options: new Map(),
    attributes: new Map(),
    attributeGaps: new Map(),
  },
  checks: {
    schema: KINDS.ner.schema,
    list: [
      { id: 'c1', rule: 'too_fast', severity: 'warning', settings: { seconds: 10 } },
      { id: 'c2', rule: 'count', severity: 'block', settings: { min: 1, of: 'EVENT' } },
    ],
    idle: { c2: 'Not in the schema: EVENT' },
  },
  previewTasks: [{ id: 't1', name: 'row-7', data: KINDS.ner.data }],
  prelabel: {
    text: '{"rule":"phrases","entities":{"PERSON":["Ada"]}}',
    rules: [
      {
        name: 'phrases',
        title: 'Phrases per entity type',
        example: '{"rule":"phrases","entities":{"PERSON":["Ada Lovelace"]}}',
      },
    ],
  },
};

const annotator = (userId: string, name: string, flagged: boolean) => ({
  userId,
  name,
  submitted: 12,
  reviewed: 10,
  reviewable: 11,
  reviewedSubmissions: 10,
  reviewedShare: 0.91,
  approved: 9,
  sentBack: 1,
  skipped: 1,
  approvalRate: 0.9,
  avgQaScore: 4.2,
  avgSeconds: 70,
  tasksPerHour: 40,
  goldAttempts: 6,
  goldAccuracy: flagged ? 0.5 : 0.95,
  flagged,
  spotChecks: flagged ? 2 : 0,
  spotCheckSendBacks: flagged ? 1 : 0,
});

const quality: Data<typeof qualityLoader> = {
  gold: { accuracy: 0.9, answers: 12 },
  resultsLink: true,
  runsLink: true,
  wrong: {
    decisions: 4,
    named: 3,
    spotChecks: 1,
    table: {
      columns: [
        { key: 'missed', label: 'Something was missed', removed: false },
        { key: 'old', label: 'Too short', removed: true },
      ],
      annotators: [{ userId: 'u2', name: 'Bob', counts: [3, 1], total: 4 }],
      weeks: [
        { week: '2026-11-09', counts: [0, 1], total: 1 },
        { week: '2026-11-16', counts: [3, 0], total: 3 },
      ],
    },
  },
  projectId: 'p1',
  annotators: [annotator('u1', 'Ann', false), annotator('u2', 'Bob', true)],
  skipReasons: [{ reason: 'Content is broken or unreadable', count: 2 }],
  agreement: {
    categorical: true,
    words: { about: null, mean: 'Mean task agreement', meanHint: 'Across completed tasks' },
    fleiss: 0.61,
    pairs: [{ a: 'Ann', b: 'Bob', kappa: 0.6, shared: 8 }],
    meanTaskAgreement: 0.8,
    completedTasks: 8,
    adjudicatedTasks: 1,
    majorityTasks: 7,
    importedTasks: 0,
    waitingAdjudication: 0,
  },
  daily: [
    { day: '2026-11-18', submitted: 5, accepted: 4 },
    { day: '2026-11-19', submitted: 7, accepted: 6 },
  ],
  suggestions: {
    tasks: 4,
    annotators: [{ userId: 'u1', name: 'Ann', withSuggestion: 4, unchanged: 3, avgSeconds: 40 }],
    againstGold: [{ source: 'keywords', tasks: 2, score: 0.5 }],
    goldStandsOut: true,
  },
  groups: null,
  checks: [
    {
      id: 'c1',
      title: 'Working time too short',
      about: 'at least 10 seconds',
      severity: 'warning',
      fired: 4,
      ignored: 3,
    },
    { id: 'c0', title: 'Repeated text', about: '', severity: null, fired: 1, ignored: 0 },
  ],
  lowestGold: [
    {
      taskId: 't1',
      position: 3,
      externalId: 'row-3',
      preview: 'Ada Lovelace was…',
      answers: 4,
      average: 0.5,
    },
  ],
};

/** What somebody has besides work: paid reviews, and corrections that go below zero. */
const entry = {
  id: 'l1',
  kind: 'line' as const,
  userId: 'u1',
  name: 'Ann',
  email: 'ann@example.test',
  amountCents: -500,
  reason: 'October counted a batch twice',
  projectId: null,
  projectName: null,
  day: '2026-11-03',
  madeBy: 'Ada',
  runId: null,
};
/** Two first tries at practice tasks, at the rate of the project. */
const practiceBlock = {
  projectId: 'p1',
  projectName: 'Reviews',
  payMode: 'PER_TASK' as const,
  rateCents: 25,
  tasks: 2,
  seconds: 0,
  amountCents: 50,
};

const reviewBlock = {
  projectId: 'p2',
  projectName: 'Severity',
  payMode: 'PER_TASK' as const,
  rateCents: 5,
  tasks: 4,
  seconds: 0,
  amountCents: 20,
};

const payouts: Data<typeof payoutsLoader> = {
  range: { from: '2026-11-01', to: '2026-11-20' },
  projectId: null,
  projects: [{ id: 'p1', name: 'Reviews' }],
  canClose: true,
  closeRefused: null,
  runs: [
    {
      id: 'r1',
      from: '2026-10-01',
      to: '2026-10-31',
      closedBy: 'Ada',
      closedAt: new Date('2026-11-02T09:00:00Z'),
      totalCents: 12000,
      note: '',
      lines: 3,
    },
  ],
  lines: [
    {
      userId: 'u1',
      name: 'Ann',
      email: 'ann@example.test',
      tasks: 12,
      seconds: 840,
      amountCents: 300,
      projects: [
        {
          projectId: 'p1',
          projectName: 'Reviews',
          payMode: 'PER_TASK',
          rateCents: 25,
          tasks: 12,
          seconds: 840,
          amountCents: 300,
        },
      ],
      reviews: [reviewBlock],
      decisions: 4,
      reviewCents: 20,
      practice: [practiceBlock],
      practised: 2,
      practiceCents: 50,
      entries: [entry],
      entryCents: -500,
      balanceCents: -130,
    },
  ],
  totalCents: 0,
  carriedCents: -130,
  waitingLines: 1,
  openBefore: { count: 2, from: '2026-10-31' },
  pending: 2,
};

describe('manager pages have no axe violations', () => {
  it('project settings', async () => {
    renderPage({
      path: '/projects/:projectId/settings',
      url: '/projects/p1/settings',
      Component: ProjectSettings,
      loaderData: settings,
      inProject: true,
    });
    await screen.findAllByRole('button', { name: /Save/ });
    await expectAccessible();
  });

  it('quality', async () => {
    renderPage({
      path: '/projects/:projectId/quality',
      url: '/projects/p1/quality',
      Component: ProjectQuality,
      loaderData: quality,
      inProject: true,
    });
    await screen.findAllByText('Bob');
    await expectAccessible();
  });

  it('earnings', async () => {
    const block = {
      projectId: 'p1',
      projectName: 'Reviews',
      payMode: 'PER_TASK' as const,
      rateCents: 25,
      tasks: 12,
      seconds: 840,
      amountCents: 300,
    };
    const earnings: Data<typeof earningsLoader> = {
      range: { from: '2026-11-01', to: '2026-11-20' },
      payable: { blocks: [block], tasks: 12, seconds: 840, totalCents: 300 },
      waiting: {
        blocks: [{ ...block, tasks: 2, amountCents: 50 }],
        tasks: 2,
        seconds: 100,
        totalCents: 50,
      },
      sentBack: { blocks: [], tasks: 0, seconds: 0, totalCents: 0 },
      split: {
        unpaid: { blocks: [block], tasks: 12, seconds: 840, totalCents: 300 },
        paid: [],
      },
      extras: {
        reviews: [{ ...reviewBlock, closedAt: null }],
        decisions: 4,
        reviewCents: 20,
        practice: [{ ...practiceBlock, closedAt: null }],
        practised: 2,
        practiceCents: 50,
        entries: [{ ...entry, closedAt: null }],
        entryCents: -500,
      },
    };
    renderPage({ path: '/earnings', url: '/earnings', Component: Earnings, loaderData: earnings });
    await screen.findAllByText('Reviews');
    await expectAccessible();
    // below zero is nothing to pay, and it says so
    expect(screen.getByText(/You do not have to pay anything back/).textContent).toContain('$1.30');
    expect(screen.getByText(/October counted a batch twice/)).toBeTruthy();
    expect(
      screen.getByText('Payable for this period', { selector: 'div' }).nextSibling,
    ).toHaveProperty('textContent', '$0.00');
  });

  it('payouts', async () => {
    renderPage({ path: '/payouts', url: '/payouts', Component: Payouts, loaderData: payouts });
    await screen.findAllByText('Ann');
    await expectAccessible();
    expect(screen.getByText(/carries over into the\s+next one/).textContent).toContain(
      'Ann gets $0.00',
    );
    expect(screen.getByText('4 decisions')).toBeTruthy();
    expect(
      screen.getByText(/2 bonuses, corrections, paid reviews or paid practice tasks from before/),
    ).toBeTruthy();
  });

  it('bonuses and corrections', async () => {
    const line = {
      name: 'Ann',
      email: 'ann@example.test',
      amountCents: -50_000,
      reason: 'October counted a batch twice',
      projectName: 'Reviews',
      day: '2026-11-03',
      madeBy: 'Ada',
      madeOn: '2026-11-03',
    };
    const counted = {
      ...line,
      carried: false,
      state: 'COUNTS' as const,
      decidedBy: null,
      run: null,
    };
    const page: Data<typeof payLinesLoader> = {
      info: { page: 1, pageCount: 1, pageSize: 25, skip: 0, take: 25, total: 2 },
      limitCents: 10_000,
      lines: [
        { ...counted, id: 'l1', canCorrect: true },
        { ...counted, id: 'l2', carried: true, canCorrect: false },
        { ...counted, id: 'l3', state: 'DECLINED', decidedBy: 'Grace', canCorrect: false },
      ],
      waiting: [
        { ...line, id: 'w1', approvers: ['Grace', 'You'], canDecide: true, canWithdraw: false },
        { ...line, id: 'w2', approvers: [], canDecide: false, canWithdraw: true },
      ],
      form: {
        requestKey: '6b7c1f5e-0000-4000-8000-000000000001',
        today: '2026-11-20',
        people: [{ id: 'u1', name: 'Ann', email: 'ann@example.test', left: false }],
        projects: [{ id: 'p1', name: 'Reviews' }],
        otherAdmins: 0,
        start: null,
      },
    };
    const show = (loaderData: typeof page) =>
      renderPage({
        path: '/payouts/lines',
        url: '/payouts/lines',
        Component: PayLines,
        loaderData,
      });
    const { unmount } = show(page);
    await screen.findByText('Can be approved by Grace and You.');
    await expectAccessible();
    expect(screen.getByText(/^Nobody can approve this/)).toBeTruthy();
    // what one admin can and cannot do is said, not found out
    expect(screen.getByText(/^You are the only admin/).textContent).toContain('over $100.00');
    expect(screen.getAllByRole('link', { name: /^Put right/ })).toHaveLength(1);
    unmount();

    // a project manager reads the lines and has no form
    show({ ...page, form: null });
    await screen.findByText(/^Only admins make lines/);
    expect(screen.queryByRole('button', { name: /Approve|Withdraw|Make the line/ })).toBeNull();
  });
});

describe('a review of an image that did not load', () => {
  it('can be sent back, not approved or fixed', async () => {
    renderPage({
      path: '/review/:assignmentId',
      url: '/review/a1',
      Component: Review,
      loaderData: review('image_classification'),
    });
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toHaveProperty('disabled', false);
    act(() => {
      screen.getByRole('img', { name: 'The image to classify' }).dispatchEvent(new Event('error'));
    });
    expect(approve).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Fix it myself' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Send back' })).toHaveProperty('disabled', false);
  });
});
