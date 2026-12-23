import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Answer } from '~/domain/answers';
import { payCsv } from '~/domain/pay-csv';
import type { TaskSchema } from '~/domain/task-schema';
import type { CurrentUser } from '~/lib/auth.server';
import { markOpened, readOpened } from '~/lib/practice-opened.server';
import { setGoldAnswers } from '~/models/gold-answers.server';
import { promoteToGold } from '~/models/gold.server';
import { importFile } from '~/models/import.server';
import { closePayRun, payRunRows, payRunWithLines } from '~/models/pay-runs.server';
import { openBefore, ownExtras, payReport, projectsExtras } from '~/models/pay-report.server';
import { payablePeople } from '~/models/pay-lines.server';
import {
  copyToPractice,
  importPractice,
  makePracticeCopies,
  planPractice,
  writePractice,
} from '~/models/practice-make.server';
import {
  answerPractice,
  editPractice,
  practiceReport,
  setPracticePaid,
  setPracticeRemoved,
} from '~/models/practice.server';
import { updateProject } from '~/models/projects.server';
import { action as editAction, loader as editLoader } from '~/routes/practice-task';
import { action as newAction } from '~/routes/practice-task-new';
import { action as listAction, loader as listLoader } from '~/routes/practice-tasks';
import { action as tryAction, loader as tryLoader } from '~/routes/practice-try';
import { loader as membersLoader } from '~/routes/project-members';
import { loader as overviewLoader } from '~/routes/project-overview';
import { loader as roundLoader } from '~/routes/project-practice';
import { loader as qualificationLoader } from '~/routes/project-qualification';
import { action as tasksAction } from '~/routes/project-tasks';
import { action as taskAction } from '~/routes/task-detail';

import { signedIn } from './client-world';
import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  createTestProject,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
  submitWork,
} from './helpers';

const RIGHT = { labels: ['positive'] };
const WRONG = { labels: ['negative'] };
const WHY = 'Because the secret reason says so';

const bytes = (rows: object[]) =>
  new TextEncoder().encode(rows.map((row) => JSON.stringify(row)).join('\n'));

async function office(overrides: Parameters<typeof createTestProject>[1] = {}) {
  const org = await createOrg();
  const project = await createTestProject(org.id, { reviewRequired: false, ...overrides });
  const pm = await createMember(org.id, 'PROJECT_MANAGER');
  const admin = await createMember(org.id, 'ADMIN');
  const ann = await createMember(org.id, 'ANNOTATOR', { name: 'Ann' });
  const ben = await createMember(org.id, 'ANNOTATOR', { name: 'Ben' });
  await addToProject(project.id, ann, ben);
  const fresh = () => prisma.project.findUniqueOrThrow({ where: { id: project.id } });
  const as = (who: { id: string }): Promise<CurrentUser> => signedIn(org.id, who.id);
  const cookie = (who: { id: string }) => cookieFor(who, org.id);
  const params = { projectId: project.id };
  return {
    ...{ org, project, pm, admin, ann, ben, fresh, as, cookie, params },
    /** practice tasks with these texts, all of them positive */
    practice: async (...texts: string[]) => {
      const rows = texts.map((text) => ({ text, _answer: RIGHT, _explanation: WHY }));
      const made = await importPractice(await as(pm), await fresh(), {
        bytes: bytes(rows),
        filename: 'practice.jsonl',
      });
      if (!made.ok) throw new Error(JSON.stringify(made));
      return prisma.practiceTask.findMany({
        where: { projectId: project.id },
        orderBy: { position: 'asc' },
      });
    },
    answer: async (
      who: { id: string },
      id: string,
      given: object,
      more: { tries?: number; activeSeconds?: number; opened?: string; now?: Date } = {},
    ) =>
      answerPractice(
        await as(who),
        await fresh(),
        id,
        { answer: given, tries: 0, activeSeconds: 0, opened: '', ...more },
        more.now,
      ),
    get: async (
      who: { id: string },
      page: Parameters<typeof run>[0],
      more: Record<string, string> = {},
      search = '',
    ) =>
      run(page, makeRequest(`/x${search}`, { cookie: await cookie(who) }), { ...params, ...more }),
    post: async (
      who: { id: string },
      page: Parameters<typeof run>[0],
      form: Record<string, string | string[] | File>,
      more: Record<string, string> = {},
    ) =>
      run(page, makeRequest('/x', { cookie: await cookie(who), form: form as never }), {
        ...params,
        ...more,
      }),
  };
}

type TryPage = {
  number: number;
  of: number;
  next: string | null;
  tries: number;
  opened: string;
  data: Record<string, unknown>;
  feedback: null | { right: boolean; explanationHtml: string; rightAnswer: Answer };
};

beforeEach(async () => {
  vi.useRealTimers();
  await resetDb();
});

describe('what the browser gets', () => {
  it('has neither the right answer nor the explanation before the person answered', async () => {
    const w = await office();
    const made = await importPractice(await w.as(w.pm), w.project, {
      // a column that gives the answer away stays on the server
      bytes: bytes([
        { text: 'one', truth: 'secret column', _answer: RIGHT, _explanation: WHY },
        { text: 'two', _answer: RIGHT, _explanation: WHY },
      ]),
      filename: 'practice.jsonl',
    });
    expect(made).toEqual({ ok: true, tasks: 2 });
    const [one, two] = await prisma.practiceTask.findMany({ orderBy: { position: 'asc' } });
    const secrets = ['secret', 'rightAnswer', '"answer"'];
    const hides = async (page: Parameters<typeof run>[0], id = one.id, search = '') => {
      const result = await w.get(w.ann, page, { practiceId: id }, search);
      expect(statusOf(result)).toBe(200);
      const sent = JSON.stringify(payload(result));
      for (const secret of secrets) expect(sent, secret).not.toContain(secret);
      return payload<TryPage>(result);
    };
    await hides(roundLoader);
    await hides(overviewLoader);
    await hides(qualificationLoader);
    const page = await hides(tryLoader);
    expect(page).toMatchObject({ number: 1, of: 2, tries: 0, data: { text: 'one' } });
    expect(page.feedback).toBeNull();
    expect(page.next).toBe(two.id);

    // somebody else's answer changes nothing for this person
    await w.answer(w.ben, one.id, RIGHT);
    await hides(tryLoader);
    await hides(roundLoader);

    const sent = await w.post(
      w.ann,
      tryAction,
      { answer: JSON.stringify(WRONG), tries: '0', opened: page.opened },
      { practiceId: one.id },
    );
    expect(locationOf(sent)).toBe(`/projects/${w.project.id}/practice/${one.id}`);
    const after = payload<TryPage>(await w.get(w.ann, tryLoader, { practiceId: one.id }));
    expect(after.feedback).toMatchObject({ right: false, rightAnswer: RIGHT });
    expect(after.feedback!.explanationHtml).toContain('secret reason');
    // another try hides them again, and so does the task they have not done
    await hides(tryLoader, one.id, '?again');
    await hides(tryLoader, two.id);
  });

  it('refuses an answer that is none, and says nothing about the right one', async () => {
    const w = await office();
    const [task] = await w.practice('one');
    const bad = await w.post(
      w.ann,
      tryAction,
      { answer: JSON.stringify({ labels: ['neither'] }), tries: '0' },
      { practiceId: task.id },
    );
    expect(statusOf(bad)).toBe(400);
    expect(JSON.stringify(payload(bad))).not.toContain('positive');
    expect(await prisma.practiceAnswer.count()).toBe(0);
  });

  it('gives a task without an explanation, or taken out, to nobody', async () => {
    const w = await office();
    const [one, two] = await w.practice('one', 'two');
    await prisma.practiceTask.update({ where: { id: one.id }, data: { explanation: '' } });
    await prisma.practiceTask.update({ where: { id: two.id }, data: { removedAt: new Date() } });
    for (const { id } of [one, two]) {
      expect(statusOf(await w.get(w.ann, tryLoader, { practiceId: id }))).toBe(404);
      expect(await w.answer(w.ann, id, RIGHT)).toMatchObject({ ok: false, status: 404 });
    }
    expect(payload(await w.get(w.ann, roundLoader))).toMatchObject({ round: [] });
  });

  it('is for the people of the project, and the answers for its managers', async () => {
    const w = await office();
    const [task] = await w.practice('one');
    const outside = await createMember(w.org.id, 'ANNOTATOR');
    const client = await createMember(w.org.id, 'CLIENT');
    const reviewer = await createMember(w.org.id, 'REVIEWER');
    await addToProject(w.project.id, reviewer);
    const id = { practiceId: task.id };
    for (const who of [outside, client]) {
      expect(statusOf(await w.get(who, tryLoader, id))).toBeGreaterThanOrEqual(400);
      expect(
        statusOf(await w.post(who, tryAction, { answer: JSON.stringify(RIGHT), tries: '0' }, id)),
      ).toBeGreaterThanOrEqual(400);
    }
    for (const who of [w.ann, reviewer, outside, client]) {
      expect(statusOf(await w.get(who, listLoader))).toBeGreaterThanOrEqual(400);
      expect(statusOf(await w.get(who, editLoader, id))).toBeGreaterThanOrEqual(400);
      for (const [page, form] of [
        [listAction, { intent: 'remove', id: task.id }],
        [listAction, { intent: 'pay', paid: 'on' }],
        [editAction, { answer: JSON.stringify(WRONG), explanation: 'x' }],
        [newAction, { 'field:text': 'x', answer: JSON.stringify(RIGHT), explanation: 'x' }],
      ] as const) {
        expect(statusOf(await w.post(who, page, form, id))).toBeGreaterThanOrEqual(400);
      }
    }
    // another organisation, with the id of this task under its own project
    const other = await office();
    const theirs = { projectId: other.project.id, practiceId: task.id };
    const cookie = await cookieFor(other.pm, other.org.id);
    for (const page of [tryLoader, editLoader]) {
      expect(statusOf(await run(page, makeRequest('/x', { cookie }), theirs))).toBe(404);
    }
    expect(
      await editPractice(other.project, task.id, other.pm.id, { answer: WRONG, explanation: '' }),
    ).toMatchObject({ status: 404 });
    expect(await setPracticeRemoved(other.project, task.id, other.pm.id, true)).toMatchObject({
      status: 404,
    });
    expect(await prisma.practiceTask.findUnique({ where: { id: task.id } })).toEqual(task);
    expect(await prisma.practiceAnswer.count()).toBe(0);
  });
});

describe('trying', () => {
  it('counts the first answer, keeps the last, and stores a form posted twice once', async () => {
    const w = await office();
    await prisma.instructionVersion.create({
      data: { projectId: w.project.id, number: 4, text: 'x', createdById: w.pm.id },
    });
    const [task] = await w.practice('one');
    await Promise.all([
      w.answer(w.ann, task.id, WRONG),
      w.answer(w.ann, task.id, WRONG),
      w.answer(w.ann, task.id, RIGHT),
    ]);
    expect(await prisma.practiceAnswer.findMany()).toMatchObject([{ tries: 1, instructions: 4 }]);
    await prisma.practiceAnswer.deleteMany();
    await w.answer(w.ann, task.id, WRONG);
    await prisma.instructionVersion.create({
      data: { projectId: w.project.id, number: 5, text: 'y', createdById: w.pm.id },
    });
    await w.answer(w.ann, task.id, RIGHT, { tries: 1 });
    await w.answer(w.ann, task.id, WRONG, { tries: 1 });
    expect(await prisma.practiceAnswer.findMany()).toMatchObject([
      { firstRight: false, firstAnswer: WRONG, lastRight: true, tries: 2, instructions: 4 },
    ]);
    const { round } = payload<{ round: Array<{ state: string }> }>(await w.get(w.ann, roundLoader));
    expect(round.map((step) => step.state)).toEqual(['later']);
  });

  it('shows managers what most people get wrong, by version, and not their own tries', async () => {
    const w = await office();
    const cem = await createMember(w.org.id, 'ANNOTATOR', { name: 'Cem' });
    await addToProject(w.project.id, cem);
    const [one, two] = await w.practice('one', 'two');
    const version = (number: number) =>
      prisma.instructionVersion.create({
        data: { projectId: w.project.id, number, text: 'x', createdById: w.pm.id },
      });
    await version(1);
    await w.answer(w.ann, one.id, WRONG);
    await w.answer(w.ben, one.id, WRONG);
    await version(2);
    await w.answer(cem, one.id, RIGHT);
    await w.answer(cem, two.id, RIGHT);
    await w.answer(w.pm, one.id, WRONG);
    const report = await practiceReport(await w.fresh());
    expect(report.tasks).toMatchObject([
      {
        ...{ tried: 3, wrong: 2 },
        byVersion: [
          { version: 1, tried: 2, wrong: 2 },
          { version: 2, tried: 1, wrong: 0 },
        ],
      },
      { tried: 1, wrong: 0 },
    ]);
    expect(report.people.map(({ name, done, right }) => [name, done, right])).toEqual([
      ['Ann', 1, 0],
      ['Ben', 1, 0],
      ['Cem', 2, 2],
    ]);
    const members = payload<{
      practice: { practised: number; hard: Array<{ position: number }> };
      members: Array<{ name: string; practice: string | null }>;
    }>(await w.get(w.pm, membersLoader));
    expect(members.practice).toMatchObject({ practised: 3, hard: [{ position: 1 }] });
    expect(members.members.find((m) => m.name === 'Cem')?.practice).toBe(
      'Practised 2 of 2, 2 right at once',
    );
    // and nobody sees anything of anybody else
    const own = JSON.stringify(payload(await w.get(w.ann, roundLoader)));
    expect(own).not.toContain('Ben');
    expect(own).toContain('"wrong"');
  });

  it('holds earlier answers against a corrected right answer', async () => {
    const w = await office();
    const [task] = await w.practice('one');
    await w.answer(w.ann, task.id, WRONG);
    expect(
      await editPractice(await w.fresh(), task.id, w.pm.id, { answer: WRONG, explanation: 'Oh' }),
    ).toMatchObject({ ok: true });
    expect(await prisma.practiceAnswer.findMany()).toMatchObject([
      { firstRight: true, lastRight: true, tries: 1 },
    ]);
    expect(await prisma.activity.count({ where: { action: 'practice.edited' } })).toBe(1);
  });

  it('is kept once somebody answered, and deleted when nobody did', async () => {
    const w = await office();
    const [one, two] = await w.practice('one', 'two');
    await w.answer(w.ann, one.id, RIGHT);
    const project = await w.fresh();
    expect(await setPracticeRemoved(project, one.id, w.pm.id, true)).toEqual({
      ok: true,
      deleted: false,
    });
    expect(await setPracticeRemoved(project, one.id, w.pm.id, true)).toMatchObject({ status: 409 });
    expect(await setPracticeRemoved(project, two.id, w.pm.id, true)).toEqual({
      ok: true,
      deleted: true,
    });
    expect(await prisma.practiceTask.count()).toBe(1);
    await setPracticeRemoved(project, one.id, w.pm.id, false);
    expect(await prisma.practiceTask.findUnique({ where: { id: one.id } })).toMatchObject({
      removedAt: null,
    });
  });

  it('goes on after an edit of the schema that an old answer does not survive', async () => {
    const w = await office();
    const [task] = await w.practice('one');
    await w.answer(w.ann, task.id, WRONG);
    const schema = { kind: 'text_classification', textField: 'text', multiple: false };
    await prisma.project.update({
      where: { id: w.project.id },
      data: { schema: { ...schema, labels: ['positive', 'bad'] } },
    });
    const page = payload<TryPage>(await w.get(w.ann, tryLoader, { practiceId: task.id }));
    expect(page).toMatchObject({ tries: 1, feedback: null });
    expect(await w.answer(w.ann, task.id, RIGHT, { tries: 1 })).toEqual({ ok: true });
    await prisma.project.update({
      where: { id: w.project.id },
      data: { schema: { ...schema, labels: ['good', 'bad'] } },
    });
    // the right answer does not fit either: managers hear it, people do not get it
    expect((await practiceReport(await w.fresh())).tasks).toMatchObject([
      { notReady: 'does_not_fit' },
    ]);
    expect(payload(await w.get(w.ann, roundLoader))).toMatchObject({ round: [] });
    expect(statusOf(await w.get(w.pm, editLoader, { practiceId: task.id }))).toBe(200);
  });
});

describe('making practice tasks', () => {
  it('imports all of a file or nothing', async () => {
    const w = await office();
    await w.practice('there');
    const send = async (rows: object[]) =>
      importPractice(await w.as(w.pm), await w.fresh(), {
        bytes: bytes(rows),
        filename: 'x.jsonl',
      });
    const row = (text: string) => ({ text, _answer: RIGHT, _explanation: WHY });
    expect(await send([row('new'), { text: 'x', _answer: RIGHT }])).toMatchObject({
      status: 400,
      errors: [{ line: 2 }],
    });
    expect(await send([row('new'), row('There '), row('NEW')])).toMatchObject({
      status: 409,
      errors: [{ line: 2 }, { line: 3 }],
    });
    expect(await prisma.practiceTask.count()).toBe(1);
    const form = { intent: 'import', file: new File([bytes([row('new')])], 'x.jsonl') };
    expect(locationOf(await w.post(w.pm, listAction, form))).toContain('/practice-tasks');
    expect(await prisma.practiceTask.count()).toBe(2);
    expect(await prisma.activity.count({ where: { action: 'practice.added' } })).toBe(2);
  });

  it('writes one by hand', async () => {
    const w = await office();
    const form = {
      'field:text': 'By hand',
      answer: JSON.stringify(RIGHT),
      explanation: 'I said so',
    };
    expect(locationOf(await w.post(w.pm, newAction, form))).toContain('/practice-tasks');
    expect(await prisma.practiceTask.findMany()).toMatchObject([
      { position: 1, data: { text: 'By hand' }, answer: RIGHT, explanation: 'I said so' },
    ]);
    // the same again, and one without the reason
    expect(statusOf(await w.post(w.pm, newAction, form))).toBe(409);
    expect(statusOf(await w.post(w.pm, newAction, { ...form, explanation: '' }))).toBe(400);
    await prisma.project.update({ where: { id: w.project.id }, data: { status: 'ARCHIVED' } });
    expect(statusOf(await w.post(w.pm, newAction, { ...form, 'field:text': 'b' }))).toBe(400);
  });

  it('copies finished tasks and leaves them as they were', async () => {
    const w = await office();
    const tasks = await createTasks(w.project.id, [{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
    await submitWork(w.project, w.ann.id, RIGHT);
    await submitWork(w.project, w.ann.id, WRONG);
    const before = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    const selection = { kind: 'picked' as const, ids: tasks.map((t) => t.id) };
    const plan = await planPractice(await w.fresh(), selection);
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.ids).toEqual([tasks[0].id, tasks[1].id]);
    expect(plan.plan.leftOut).toEqual([{ tasks: 1, why: 'not complete, or without a result' }]);
    // something else than what was confirmed is not done
    await prisma.task.update({
      where: { id: tasks[2].id },
      data: { status: 'COMPLETE', consensus: RIGHT },
    });
    const { digest } = plan.plan;
    const w2 = await w.fresh();
    expect(await makePracticeCopies(w2, selection, digest, w.pm.id)).toMatchObject({
      error: 'changed',
    });
    await prisma.task.update({
      where: { id: tasks[2].id },
      data: { status: 'OPEN', consensus: null as never },
    });
    expect(await makePracticeCopies(w2, selection, digest, w.pm.id)).toMatchObject({ created: 2 });
    expect(await prisma.practiceTask.findMany({ orderBy: { position: 'asc' } })).toMatchObject([
      { data: { text: 'a' }, answer: RIGHT, explanation: '' },
      { data: { text: 'b' }, answer: WRONG, explanation: '' },
    ]);
    const after = await prisma.task.findMany({ orderBy: { position: 'asc' } });
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    // people get a copy once it says why
    expect(payload(await w.get(w.ann, roundLoader))).toMatchObject({ round: [] });
  });

  it('copies one from its page, and says why another cannot be', async () => {
    const w = await office();
    const [a, b] = await createTasks(w.project.id, [{ text: 'a' }, { text: 'b' }]);
    await submitWork(w.project, w.ann.id, RIGHT);
    const copy = (id: string) =>
      w.post(w.pm, taskAction, { intent: 'practice-copy' }, { taskId: id });
    const made = locationOf(await copy(a.id));
    const task = await prisma.practiceTask.findFirstOrThrow();
    expect(made).toBe(`/projects/${w.project.id}/practice-tasks/${task.id}`);
    expect(statusOf(await copy(a.id))).toBe(409);
    expect(statusOf(await copy(b.id))).toBe(409);
    expect(
      statusOf(
        await w.post(w.ann, tasksAction, { intent: 'practice', select: 'picked', ids: a.id }),
      ),
    ).toBeGreaterThanOrEqual(400);
  });
});

describe('gold and practice', () => {
  const gold = (text: string) => ({ text, _gold: RIGHT });

  it('are never the same content, whichever was first', async () => {
    const w = await office();
    const current = await w.as(w.pm);
    const send = async (rows: object[], qualification = false) =>
      importFile(current, w.project.id, { bytes: bytes(rows), filename: 'x.jsonl', qualification });
    expect(await send([gold('is gold'), { text: 'plain' }])).toMatchObject({ ok: true });
    expect(await send([gold('a question')], true)).toMatchObject({ ok: true });
    // practice after gold: by file, by hand and as a copy, retired gold too
    await prisma.task.updateMany({ where: { isGold: true }, data: { goldRetiredAt: new Date() } });
    for (const text of ['IS  gold', 'A question']) {
      const row = { text, _answer: RIGHT, _explanation: WHY };
      expect(
        await importPractice(current, await w.fresh(), {
          bytes: bytes([row]),
          filename: 'x.jsonl',
        }),
      ).toMatchObject({ status: 409, errors: [{ line: 1 }] });
      expect(
        await writePractice(current, await w.fresh(), {
          data: { text },
          answer: RIGHT,
          explanation: WHY,
        }),
      ).toMatchObject({ ok: false, status: 409 });
      const [twin] = await createTasks(w.project.id, [{ text }]);
      await prisma.task.update({
        where: { id: twin.id },
        data: { status: 'COMPLETE', consensus: RIGHT },
      });
      expect(await copyToPractice(await w.fresh(), [twin.id], w.pm.id)).toMatchObject({
        created: [],
        leftOut: [{ tasks: 1 }],
      });
    }
    expect(await prisma.practiceTask.count()).toBe(0);

    // gold after practice: by file, as a question, as a copy and through the API
    const [known] = await w.practice('is known');
    const tasksBefore = await prisma.task.count();
    for (const qualification of [false, true]) {
      expect(await send([gold('Is KNOWN')], qualification)).toMatchObject({
        ok: false,
        status: 409,
        errors: [{ line: 1 }],
      });
    }
    expect(await prisma.task.count()).toBe(tasksBefore);
    const [done, open] = await createTasks(w.project.id, [
      { text: 'is known' },
      { text: 'is known' },
    ]);
    await prisma.task.update({
      where: { id: done.id },
      data: { status: 'COMPLETE', consensus: RIGHT },
    });
    const refused = async () => {
      const copied = await promoteToGold(await w.fresh(), [done.id], w.pm.id);
      expect(copied.created).toEqual([]);
      expect(copied.skipped).toMatchObject([{ why: expect.stringContaining('practice') }]);
      const api = { keep: async () => {} } as never;
      expect(
        await setGoldAnswers(w.project.id, [{ id: open.id, answer: RIGHT }], 'x', w.pm.id, api),
      ).toMatchObject({ ok: false, status: 409 });
    };
    await refused();
    // taking it out does not make people forget it
    await w.answer(w.ann, known.id, RIGHT);
    await setPracticeRemoved(await w.fresh(), known.id, w.pm.id, true);
    await refused();
    // plain tasks with the same content are plain tasks
    expect(await send([{ text: 'is known' }])).toMatchObject({ ok: true });
  });

  it('cannot be made at the same moment', async () => {
    const w = await office();
    const current = await w.as(w.pm);
    for (let i = 0; i < 6; i++) {
      const text = `both ${i}`;
      const project = await w.fresh();
      const results = await Promise.all([
        importFile(current, w.project.id, { bytes: bytes([gold(text)]), filename: 'x.jsonl' }),
        writePractice(current, project, { data: { text }, answer: RIGHT, explanation: WHY }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
    }
  });

  it('cannot become the same by an edit of the schema', async () => {
    const w = await office({
      schema: {
        kind: 'text_classification',
        textField: 'title',
        labels: ['positive', 'negative'],
        multiple: false,
      },
    });
    const current = await w.as(w.pm);
    const row = { text: 'the same text', _answer: RIGHT, _explanation: WHY };
    await importFile(current, w.project.id, {
      bytes: bytes([{ title: 'one', text: 'the same text', _gold: RIGHT }]),
      filename: 'x.jsonl',
    });
    await importPractice(current, await w.fresh(), {
      bytes: bytes([{ ...row, title: 'two' }]),
      filename: 'x.jsonl',
    });
    expect(await prisma.practiceTask.count()).toBe(1);
    const project = await w.fresh();
    const schema = { ...(project.schema as object), textField: 'text' } as TaskSchema;
    const saved = await updateProject(
      project.id,
      {
        ...(project as unknown as Parameters<typeof updateProject>[1]),
        schema,
      },
      w.pm.id,
    );
    expect(saved.ok).toBe(false);
    expect(await w.fresh()).toMatchObject({ schema: { textField: 'title' } });
  });
});

describe('pay', () => {
  const DAY = 24 * 3600_000;

  async function paying(mode: { payMode?: 'PER_TASK' | 'HOURLY'; rateCents?: number } = {}) {
    const w = await office();
    await prisma.project.update({
      where: { id: w.project.id },
      data: { rateCents: 25, reviewRateCents: 5, ...mode },
    });
    return w;
  }

  it('is off until the project says so, and then pays every first try once', async () => {
    const w = await paying();
    const [one, two] = await w.practice('one', 'two');
    await w.answer(w.ann, one.id, RIGHT);
    expect(await prisma.practicePay.count()).toBe(0);
    await setPracticePaid(w.project, w.pm.id, true);
    await setPracticePaid(w.project, w.pm.id, true);
    expect(await prisma.activity.count({ where: { action: 'practice.pay' } })).toBe(1);
    // what was done before stays unpaid, also when they try again
    await w.answer(w.ann, one.id, WRONG, { tries: 1 });
    expect(await prisma.practicePay.count()).toBe(0);
    await Promise.all([1, 2, 3].map(() => w.answer(w.ann, two.id, WRONG)));
    await w.answer(w.ann, two.id, RIGHT, { tries: 1 });
    expect(await prisma.practicePay.findMany()).toMatchObject([
      { userId: w.ann.id, payMode: 'PER_TASK', rateCents: 25, seconds: 0 },
    ]);
    // the rate is that of the moment
    await prisma.project.update({ where: { id: w.project.id }, data: { rateCents: 30 } });
    await w.answer(w.ben, two.id, RIGHT);
    expect((await prisma.practicePay.findMany()).map((p) => p.rateCents).sort()).toEqual([25, 30]);
    // whoever sets the rate is not paid by it
    await w.answer(w.pm, two.id, RIGHT);
    await w.answer(w.admin, two.id, RIGHT);
    expect(await prisma.practicePay.count()).toBe(2);
    await prisma.project.update({ where: { id: w.project.id }, data: { status: 'PAUSED' } });
    await w.answer(w.ben, one.id, RIGHT);
    expect(await prisma.practicePay.count()).toBe(2);
  });

  it('is a part of its own in the report, the earnings, the cost, the file and the run', async () => {
    const w = await paying();
    await setPracticePaid(w.project, w.pm.id, true);
    const [one, two] = await w.practice('one', 'two');
    await createTasks(w.project.id, [{ text: 'work' }]);
    // yesterday, which can be closed today
    const today = new Date().toISOString().slice(0, 10);
    const then = new Date(new Date(`${today}T00:00:00Z`).getTime() - 12 * 3600_000);
    await submitWork(w.project, w.ann.id, RIGHT, { now: then });
    await w.answer(w.ann, one.id, RIGHT, { now: then });
    await w.answer(w.ann, two.id, WRONG, { now: then });
    await w.answer(w.ben, one.id, WRONG, { now: then });
    const yesterday = then.toISOString().slice(0, 10);
    const range = { from: yesterday, to: yesterday };
    const { statements } = await payReport(w.org.id, range);
    const of = (who: { id: string }) => statements.find((s) => s.userId === who.id);
    // the work is what it was, and practice is not in it
    expect(of(w.ann)).toMatchObject({
      ...{ tasks: 1, amountCents: 25, practised: 2, practiceCents: 50, balanceCents: 75 },
    });
    expect(of(w.ben)).toMatchObject({ tasks: 0, amountCents: 0, balanceCents: 25 });
    expect(await ownExtras(w.org.id, w.ann.id, range)).toMatchObject({
      ...{ practised: 2, practiceCents: 50, reviewCents: 0, decisions: 0 },
      practice: [{ tasks: 2, amountCents: 50, closedAt: null }],
    });
    expect((await projectsExtras([w.project.id])).get(w.project.id)).toEqual({
      reviewCents: 0,
      practiceCents: 75,
      lineCents: 0,
    });

    const closed = await closePayRun(w.org.id, w.admin.id, range, '');
    if (!closed.ok) throw new Error(closed.error);
    expect(closed.totalCents).toBe(100);
    const pay = await prisma.practicePay.findMany();
    expect(new Set(pay.map((p) => p.payRunId))).toEqual(new Set([closed.runId]));
    const lines = await payRunWithLines(w.org.id, closed.runId);
    expect(lines!.lines.map((l) => [l.name, l.kind, l.tasks, l.amountCents])).toEqual(
      expect.arrayContaining([
        ['Ann', 'WORK', 1, 25],
        ['Ann', 'PRACTICE', 2, 50],
        ['Ben', 'PRACTICE', 1, 25],
      ]),
    );
    const file = payCsv(await payRunRows(lines!));
    expect(file.split('\n').filter((line) => line.includes('practice'))).toHaveLength(2);
    // in a closed day nothing becomes payable any more: it counts from now
    const [three] = (await w.practice('three')).slice(-1);
    await w.answer(w.ben, three.id, RIGHT, { now: then });
    const late = await prisma.practicePay.findFirstOrThrow({ where: { payRunId: null } });
    expect(late.payableAt.getTime()).toBeGreaterThanOrEqual(
      new Date(`${today}T00:00:00Z`).getTime(),
    );
    // paid is paid
    const [paid] = pay;
    for (const change of [
      prisma.practicePay.update({ where: { id: paid.id }, data: { rateCents: 1 } }),
      prisma.practicePay.update({ where: { id: paid.id }, data: { payRunId: null } }),
      prisma.practicePay.delete({ where: { id: paid.id } }),
    ]) {
      await expect(change).rejects.toThrow(/cannot be/);
    }
  });

  it('is found when no run holds it, and names who left', async () => {
    const w = await paying();
    await setPracticePaid(w.project, w.pm.id, true);
    const [one] = await w.practice('one');
    const then = new Date(Date.now() - 40 * DAY);
    await w.answer(w.ann, one.id, RIGHT, { now: then });
    const day = (back: number) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
    expect(await openBefore(w.org.id, day(10))).toBeNull();
    const closed = await closePayRun(w.org.id, w.admin.id, { from: day(20), to: day(15) }, '');
    expect(closed.ok).toBe(true);
    expect(await openBefore(w.org.id, day(10))).toEqual({ count: 1, from: day(40) });
    await prisma.membership.deleteMany({ where: { userId: w.ann.id } });
    expect(await payablePeople(w.org.id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: w.ann.id, left: true })]),
    );
  });

  it('by the hour is for time since the page was opened, once, and at most a time limit', async () => {
    const w = await paying({ payMode: 'HOURLY', rateCents: 3600 });
    await setPracticePaid(w.project, w.pm.id, true);
    const [one, two, three, four] = await w.practice('one', 'two', 'three', 'four');
    const now = new Date();
    const before = (seconds: number) => new Date(now.getTime() - seconds * 1000);
    const mark = (id: string, seconds: number, who = w.ann) =>
      markOpened({ userId: who.id, practiceTaskId: id }, before(seconds));
    const paid = async (id: string) =>
      (await prisma.practicePay.findFirst({ where: { practiceTaskId: id } }))?.seconds ?? 0;
    const send = (id: string, activeSeconds: number, opened: string) =>
      w.answer(w.ann, id, RIGHT, { activeSeconds, opened, now });
    // two pages open at once are one time
    await send(one.id, 100, mark(one.id, 100));
    expect(await paid(one.id)).toBe(100);
    await send(two.id, 90, mark(two.id, 90));
    expect(await paid(two.id)).toBe(0);
    // a mark of somebody else, or for another task, is none
    await send(three.id, 50, mark(three.id, 5000, w.ben));
    expect(await paid(three.id)).toBe(0);
    expect(await prisma.practiceAnswer.count()).toBe(3);
    await prisma.creditedInterval.deleteMany();
    await send(four.id, 9000, mark(four.id, 9000));
    expect(await paid(four.id)).toBe(w.project.timeLimitMinutes * 60);
  });

  it('knows its own marks', () => {
    const opened = { userId: 'u', practiceTaskId: 'p' };
    const at = new Date('2026-12-01T10:00:00Z');
    const mark = markOpened(opened, at);
    expect(readOpened(mark, opened)).toEqual(at);
    expect(readOpened(mark, { ...opened, userId: 'v' })).toBeNull();
    expect(readOpened(mark.replace(/^\d+/, '1'), opened)).toBeNull();
    for (const bad of ['', '.', '5', `${mark}x`]) expect(readOpened(bad, opened)).toBeNull();
  });
});
