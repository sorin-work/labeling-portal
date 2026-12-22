import { beforeEach, describe, expect, it } from 'vitest';

import { BUILTIN_TEMPLATES } from '~/domain/builtin-templates';
import type { ProjectSetup } from '~/domain/project-setup';
import { PROJECT_PARTS, carriedValues } from '~/domain/project-setup';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import { MAX_TEMPLATES } from '~/models/templates.server';
import { loader as newLoader, action as newAction } from '~/routes/project-new';
import { action as settingsAction } from '~/routes/project-settings';
import { loader as exportLoader } from '~/routes/template-export';
import { action as templatesAction, loader as templatesLoader } from '~/routes/templates';

import {
  addToProject,
  cookieFor,
  createMember,
  createOrg,
  createTasks,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
} from './helpers';

const RATE = 4321;
const BUDGET = 987_600;

/** A project with a value of its own in every setting, and with people, a task, dates and a budget. */
async function fullProject(orgId: string) {
  const annotator = await createMember(orgId, 'ANNOTATOR');
  const project = await prisma.project.create({
    data: {
      orgId,
      name: 'Ticket triage',
      description: 'Where a ticket goes',
      // as a browser posts a text box
      instructions: '# Read first\r\n\r\n<b>bold</b>',
      kind: 'TEXT_CLASSIFICATION',
      schema: SCHEMA_TEMPLATES.text_classification,
      prelabel: { rule: 'keywords', labels: { positive: ['great'] } },
      checks: [{ id: 'fast', rule: 'too_fast', severity: 'warning', settings: { seconds: 5 } }],
      errorCategories: [
        { key: 'tone', label: 'Wrong tone' },
        { key: 'other', label: 'Something else', needsNote: true },
      ],
      errorCategoryRequired: true,
      status: 'ACTIVE',
      overlap: 3,
      timeLimitMinutes: 12,
      reviewRequired: true,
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
      payMode: 'HOURLY',
      rateCents: RATE,
      dueDate: new Date('2027-05-06T00:00:00Z'),
      budgetCents: BUDGET,
      workLayout: 'WIDE',
      workLayoutLocked: true,
      llmCheck: {
        create: {
          enabled: true,
          rules: ['The label fits the text'],
          model: 'claude-haiku-5-5',
          samplePercent: 25,
          onFail: 'SPOT_CHECK',
          dailyLimit: 30,
        },
      },
      llmSuggester: {
        create: {
          enabled: true,
          guidance: 'Sarcasm is negative',
          model: 'claude-haiku-5-5',
          holdoutPercent: 20,
          dailyLimit: 40,
        },
      },
    },
  });
  await addToProject(project.id, annotator);
  await prisma.projectMember.updateMany({
    where: { projectId: project.id },
    data: { tags: ['french'] },
  });
  await createTasks(project.id, [{ text: 'A row of a customer' }]);
  return project;
}

async function manager(orgId: string) {
  const user = await createMember(orgId, 'PROJECT_MANAGER', { name: 'Pat' });
  return { user, cookie: await cookieFor(user, orgId) };
}

const saveTemplate = (cookie: string, projectId: string, form: Record<string, string> = {}) =>
  run(
    settingsAction,
    makeRequest(`/projects/${projectId}/settings`, {
      cookie,
      form: { intent: 'template', name: 'Triage', description: 'For tickets', ...form },
    }),
    { projectId },
  );

type Picked = {
  ref: string;
  name: string;
  description: string;
  setup: ProjectSetup;
  pay: { payMode: string; rateCents: number } | null;
};
type NewPage = {
  templates: Array<{ ref: string; name: string; builtin: boolean }>;
  picked: Picked | null;
  problem: string | null;
};
const openNew = async (cookie: string, ref?: string) => {
  const path = ref ? `/projects/new?template=${ref}` : '/projects/new';
  const result = await run(newLoader, makeRequest(path, { cookie }));
  return { status: statusOf(result), page: payload<NewPage>(result) };
};

/** What the form of a new project posts when nothing in it is changed (see tests/dom/templates.test.tsx). */
function formOf(picked: Picked, name = 'July tickets'): Record<string, string | string[]> {
  const { setup, pay } = picked;
  const on = (value: boolean) => (value ? 'on' : '');
  return {
    name,
    description: picked.description,
    instructions: setup.instructions,
    schema: JSON.stringify(setup.schema),
    overlap: String(setup.overlap),
    timeLimitMinutes: String(setup.timeLimitMinutes),
    reviewRequired: on(setup.reviewRequired),
    reviewSamplePercent: String(setup.reviewSamplePercent),
    disputeWindowDays: String(setup.disputeWindowDays),
    goldFeedback: on(setup.goldFeedback),
    queueOrder: setup.queueOrder,
    goldEvery: String(setup.goldEvery ?? ''),
    dailyTaskLimit: String(setup.dailyTaskLimit ?? ''),
    agreementThreshold: String(setup.agreementThreshold ? setup.agreementThreshold * 100 : ''),
    maxExtraAnnotators: String(setup.maxExtraAnnotators),
    qualificationRequired: on(setup.qualificationRequired),
    qualificationPassPercent: String(setup.qualificationPassPercent),
    payMode: pay?.payMode ?? 'PER_TASK',
    rate: ((pay?.rateCents ?? 0) / 100).toFixed(2),
    workLayout: setup.workLayout,
    workLayoutLocked: on(setup.workLayoutLocked),
    template: picked.ref,
    carried: JSON.stringify(carriedValues(setup)),
    carry: Object.keys(carriedValues(setup)),
  };
}
const create = (cookie: string, form: Record<string, string | string[]>) =>
  run(newAction, makeRequest('/projects/new', { cookie, form }));

const importFile = (cookie: string, content: unknown, name = '') =>
  run(
    templatesAction,
    makeRequest('/templates', {
      cookie,
      form: {
        intent: 'import',
        name,
        file: new File([typeof content === 'string' ? content : JSON.stringify(content)], 't.json'),
      },
    }),
  );
const problemsOf = (result: unknown) => payload<{ problems: string[] }>(result).problems;
const manage = (cookie: string, form: Record<string, string>) =>
  run(templatesAction, makeRequest('/templates', { cookie, form }));
const actions = async () =>
  (await prisma.activity.findMany({ select: { action: true } })).map((a) => a.action).sort();

describe('project templates', () => {
  beforeEach(resetDb);

  it('make the same project again, without its people, tasks, dates and budget', async () => {
    const org = await createOrg();
    const { cookie, user } = await manager(org.id);
    const source = await fullProject(org.id);

    const saved = await saveTemplate(cookie, source.id);
    expect(locationOf(saved)).toBe(`/projects/${source.id}/settings`);
    const row = await prisma.projectTemplate.findFirstOrThrow();
    expect(row).toMatchObject({
      orgId: org.id,
      name: 'Triage',
      description: 'For tickets',
      kind: 'TEXT_CLASSIFICATION',
      rateCents: RATE,
      createdById: user.id,
    });

    // picking it creates nothing
    const { page } = await openNew(cookie, row.id);
    expect(await prisma.project.count()).toBe(1);

    const made = await create(cookie, formOf(page.picked!));
    const copy = await prisma.project.findFirstOrThrow({
      where: { name: 'July tickets' },
      include: { members: true, batches: true, tasks: true, llmCheck: true, llmSuggester: true },
    });
    expect(locationOf(made)).toBe(`/projects/${copy.id}`);
    // every column that PROJECT_PARTS says a template takes, whichever they are by now
    const original = await prisma.project.findUniqueOrThrow({ where: { id: source.id } });
    for (const column of Object.keys(original) as Array<keyof typeof original>) {
      const fate = PROJECT_PARTS[column];
      if (fate === 'setup' || fate === 'pay' || fate === 'schema') {
        expect(copy[column], column).toEqual(original[column]);
      }
    }
    expect(copy).toMatchObject({
      status: 'DRAFT',
      description: 'For tickets',
      dueDate: null,
      budgetCents: null,
      members: [],
      batches: [],
      tasks: [],
      // the rules came along, the switch did not
      llmCheck: {
        enabled: false,
        rules: ['The label fits the text'],
        model: 'claude-haiku-5-5',
        samplePercent: 25,
        onFail: 'SPOT_CHECK',
        dailyLimit: 30,
      },
      llmSuggester: { enabled: false, guidance: 'Sarcasm is negative', holdoutPercent: 20 },
    });
    // its instructions start their own versions, so work says what it was made under
    expect(
      await prisma.instructionVersion.findMany({ where: { projectId: copy.id } }),
    ).toMatchObject([{ number: 1, text: copy.instructions, mustConfirm: false }]);
    const created = await prisma.activity.findFirstOrThrow({ where: { projectId: copy.id } });
    expect(created).toMatchObject({ action: 'project.created', detail: { template: 'Triage' } });
  });

  it('copies the same settings as a duplicate does', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    await run(
      settingsAction,
      makeRequest(`/projects/${source.id}/settings`, { cookie, form: { intent: 'duplicate' } }),
      { projectId: source.id },
    );
    const original = await prisma.project.findUniqueOrThrow({ where: { id: source.id } });
    const copy = await prisma.project.findFirstOrThrow({
      where: { name: 'Ticket triage (copy)' },
      include: { members: true, llmCheck: true, llmSuggester: true },
    });
    for (const column of Object.keys(original) as Array<keyof typeof original>) {
      const fate = PROJECT_PARTS[column];
      if (fate === 'setup' || fate === 'pay' || fate === 'schema') {
        expect(copy[column], column).toEqual(original[column]);
      }
    }
    expect(copy).toMatchObject({ dueDate: null, budgetCents: null, status: 'DRAFT' });
    // what someone can do goes along with them
    expect(copy.members).toMatchObject([{ tags: ['french'] }]);
    expect(copy.llmCheck).toMatchObject({ enabled: false, samplePercent: 25 });
    expect(copy.llmSuggester).toMatchObject({ enabled: false, holdoutPercent: 20 });
  });

  it('can be changed before saving, and leave behind what no longer fits', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    await saveTemplate(cookie, source.id);
    const { id } = await prisma.projectTemplate.findFirstOrThrow();
    const picked = (await openNew(cookie, id)).page.picked!;

    // another label set: the suggestion rule names one that is gone
    const schema = { ...SCHEMA_TEMPLATES.text_classification, labels: ['billing', 'other'] };
    const form = { ...formOf(picked), schema: JSON.stringify(schema), overlap: '1' };
    const made = await create(cookie, { ...form, carry: ['prelabel', 'checks'] });
    expect(statusOf(made)).toBe(302);
    const project = await prisma.project.findFirstOrThrow({
      where: { name: 'July tickets' },
      include: { llmCheck: true },
    });
    expect(project).toMatchObject({ overlap: 1, schema, prelabel: null, llmCheck: null });
    expect(project.checks).toHaveLength(1);
    // the template is as it was
    expect((await openNew(cookie, id)).page.picked).toEqual(picked);
  });

  it('refuses a new project with a mistake and keeps what was ticked', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const picked = (await openNew(cookie, 'app-content-moderation')).page.picked!;
    const result = await create(cookie, { ...formOf(picked, 'x'), carry: ['checks'] });
    expect(statusOf(result)).toBe(400);
    expect(payload(result)).toMatchObject({
      errors: { name: expect.any(String) },
      ticked: ['checks'],
    });
    expect(await prisma.project.count()).toBe(0);
  });

  it('come with the app, and each makes a project', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const { page } = await openNew(cookie);
    expect(page.templates.filter((t) => t.builtin).length).toBe(BUILTIN_TEMPLATES.length);
    for (const template of BUILTIN_TEMPLATES) {
      const picked = (await openNew(cookie, template.ref)).page.picked!;
      expect(picked.pay).toBeNull();
      const made = await create(cookie, formOf(picked, `From ${template.name}`));
      expect(statusOf(made), template.name).toBe(302);
      const project = await prisma.project.findFirstOrThrow({
        where: { name: `From ${template.name}` },
      });
      expect(project).toMatchObject({ rateCents: 0, schema: template.setup.schema });
      expect(project.checks).toEqual(template.setup.checks);
    }
  });

  it('leave rules behind that do not run in the project, and still save', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    await prisma.project.update({
      where: { id: source.id },
      data: { prelabel: { rule: 'keywords', labels: { gone: ['x'] } } },
    });
    expect(statusOf(await saveTemplate(cookie, source.id))).toBe(302);
    const row = await prisma.projectTemplate.findFirstOrThrow();
    expect(row.setup).toMatchObject({ prelabel: null });
    // so its own file is one that can be imported again
    const file = (await run(exportLoader, makeRequest('/x', { cookie }), {
      templateId: row.id,
    })) as Response;
    expect(statusOf(await importFile(cookie, await file.text(), 'Again'))).toBe(302);
  });

  it('have one name each, also when two people save at once', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    const both = await Promise.all([
      saveTemplate(cookie, source.id),
      saveTemplate(cookie, source.id),
    ]);
    expect(both.map(statusOf).sort()).toEqual([302, 400]);
    const refused = both.find((result) => statusOf(result) === 400);
    expect(payload(refused)).toMatchObject({
      templateErrors: { name: expect.stringContaining('already a template called “Triage”') },
    });
    expect(await prisma.projectTemplate.count()).toBe(1);
    expect(statusOf(await saveTemplate(cookie, source.id, { name: 'x' }))).toBe(400);
  });

  it('stop at a fixed number for one organisation', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    await prisma.projectTemplate.createMany({
      data: Array.from({ length: MAX_TEMPLATES }, (_, i) => ({
        orgId: org.id,
        name: `T ${i}`,
        kind: 'NER' as const,
        setup: {},
      })),
    });
    const result = await saveTemplate(cookie, source.id);
    expect(payload(result)).toMatchObject({
      templateErrors: { name: expect.stringContaining('can have 200 templates') },
    });
    // one whose schema cannot be read any more says so and leaves the form empty
    const { id } = await prisma.projectTemplate.findFirstOrThrow();
    const { status, page } = await openNew(cookie, id);
    expect(status).toBe(404);
    expect(page).toMatchObject({ picked: null, problem: 'unreadable' });
  });

  it('are renamed and removed by managers, with entries in the audit trail', async () => {
    const org = await createOrg();
    const { cookie } = await manager(org.id);
    const source = await fullProject(org.id);
    await saveTemplate(cookie, source.id);
    await saveTemplate(cookie, source.id, { name: 'Second' });
    const row = await prisma.projectTemplate.findFirstOrThrow({ where: { name: 'Triage' } });
    const change = (name: string, description = 'For tickets') =>
      manage(cookie, { intent: 'change', templateId: row.id, name, description });

    const clash = await change('Second');
    expect(statusOf(clash)).toBe(400);
    expect(payload(clash)).toMatchObject({ changed: { id: row.id } });
    // the same again is no event
    expect(statusOf(await change('Triage'))).toBe(302);
    expect(await actions()).toEqual(['template.saved', 'template.saved']);

    expect(statusOf(await change('Tickets', ''))).toBe(302);
    expect(await prisma.projectTemplate.findUnique({ where: { id: row.id } })).toMatchObject({
      name: 'Tickets',
      description: '',
    });
    await manage(cookie, { intent: 'remove', templateId: row.id });
    await manage(cookie, { intent: 'remove', templateId: row.id });
    expect(await prisma.projectTemplate.count()).toBe(1);
    expect(await actions()).toEqual([
      'template.changed',
      'template.removed',
      'template.saved',
      'template.saved',
    ]);
    expect(await prisma.project.count()).toBe(1);
    expect((await openNew(cookie, row.id)).page.problem).toBe('missing');
  });

  describe('as a file', () => {
    async function exported() {
      const org = await createOrg('One');
      const { cookie } = await manager(org.id);
      const source = await fullProject(org.id);
      await saveTemplate(cookie, source.id);
      const row = await prisma.projectTemplate.findFirstOrThrow();
      const response = (await run(exportLoader, makeRequest('/x', { cookie }), {
        templateId: row.id,
      })) as Response;
      return { org, cookie, source, row, response, text: await response.text() };
    }

    it('hold no rate, person, id, due date or budget', async () => {
      const { org, source, row, response, text } = await exported();
      expect(response.headers.get('Content-Disposition')).toBe(
        'attachment; filename="triage.template.json"',
      );
      for (const secret of [
        String(RATE),
        String(BUDGET),
        'HOURLY',
        '2027-05',
        'A row of a customer',
        'example.test',
        'Pat',
        org.id,
        source.id,
        row.id,
      ]) {
        expect(text).not.toContain(secret);
      }
      const settings = Object.keys(JSON.parse(text).settings);
      for (const name of settings) {
        expect(PROJECT_PARTS[name as keyof typeof PROJECT_PARTS], name).toBe('setup');
      }
      expect(await actions()).toEqual(['export.template', 'template.saved']);
    });

    it('make the same project in another organisation, once a rate is set', async () => {
      const { text, row } = await exported();
      const other = await createOrg('Two');
      const { cookie } = await manager(other.id);
      expect(statusOf(await importFile(cookie, text))).toBe(302);
      const copy = await prisma.projectTemplate.findFirstOrThrow({ where: { orgId: other.id } });
      expect(copy).toMatchObject({ name: 'Triage', payMode: null, rateCents: null });
      expect(copy.setup).toEqual(row.setup);
      const picked = (await openNew(cookie, copy.id)).page.picked!;
      expect(picked.pay).toBeNull();
      await create(cookie, formOf(picked));
      expect(await prisma.project.findFirstOrThrow({ where: { orgId: other.id } })).toMatchObject({
        rateCents: 0,
        overlap: 3,
        queueOrder: 'SHUFFLED',
      });
      expect(await actions()).toContain('template.imported');
    });

    it('are refused when anything in them is wrong, and nothing is stored', async () => {
      const { cookie, text } = await exported();
      const good = JSON.parse(text);
      const taken = await importFile(cookie, text);
      expect(problemsOf(taken)[0]).toContain('already a template called “Triage”');
      const bad: Array<[unknown, string]> = [
        ['not json', 'not JSON'],
        [{ ...good, version: 9 }, 'newer version'],
        [{ ...good, settings: { ...good.settings, overlap: 50 } }, 'at most 10'],
        [{ ...good, settings: { ...good.settings, rateCents: 5 } }, 'never part of a template'],
        [{ ...good, settings: { ...good.settings, instructions: 'a\u0000' } }, 'cannot be stored'],
        [{ ...good, settings: { ...good.settings, schema: { kind: 'form' } } }, 'schema:'],
      ];
      for (const [file, problem] of bad) {
        const result = await importFile(cookie, file, 'Another name');
        expect(statusOf(result)).toBe(400);
        expect(problemsOf(result).join('\n')).toContain(problem);
      }
      const large = await importFile(cookie, 'x'.repeat(2 * 1024 * 1024 + 100_000));
      expect(statusOf(large)).toBe(413);
      expect(problemsOf(large)).toEqual(['Template files can be at most 2 MB.']);
      expect(statusOf(await manage(cookie, { intent: 'import' }))).toBe(400);
      expect(await prisma.projectTemplate.count()).toBe(1);
    });
  });

  describe('belong to one organisation', () => {
    it('so another one cannot read, use, download, rename or remove them', async () => {
      const org = await createOrg('One');
      const mine = await manager(org.id);
      const source = await fullProject(org.id);
      await saveTemplate(mine.cookie, source.id);
      const row = await prisma.projectTemplate.findFirstOrThrow();

      const other = await createOrg('Two');
      const { cookie } = await manager(other.id);
      const { page } = await openNew(cookie);
      expect(page.templates.every((t) => t.builtin)).toBe(true);
      const list = await run(templatesLoader, makeRequest('/templates', { cookie }));
      expect(payload<{ templates: unknown[] }>(list).templates).toEqual([]);

      const opened = await openNew(cookie, row.id);
      expect(opened.status).toBe(404);
      expect(opened.page).toMatchObject({ picked: null, problem: 'missing' });
      expect(JSON.stringify(opened.page)).not.toContain('Triage');
      const file = await run(exportLoader, makeRequest('/x', { cookie }), { templateId: row.id });
      expect(statusOf(file)).toBe(404);

      await manage(cookie, {
        intent: 'change',
        templateId: row.id,
        name: 'Taken over',
        description: '',
      });
      await manage(cookie, { intent: 'remove', templateId: row.id });
      expect(await prisma.projectTemplate.findUnique({ where: { id: row.id } })).toEqual(row);

      // its name does not get into the other organisation's audit trail either
      const picked = (await openNew(cookie, 'app-review-sentiment')).page.picked!;
      await create(cookie, { ...formOf(picked), template: row.id });
      const entries = await prisma.activity.findMany({ where: { orgId: other.id } });
      expect(entries.map((e) => e.action)).toEqual(['project.created']);
      expect(JSON.stringify(entries)).not.toContain('Triage');
      // and the name is free there
      const theirs = await fullProject(other.id);
      expect(statusOf(await saveTemplate(cookie, theirs.id))).toBe(302);
    });

    it('and only its managers get to them', async () => {
      const org = await createOrg();
      const source = await fullProject(org.id);
      for (const role of ['REVIEWER', 'ANNOTATOR'] as const) {
        const cookie = await cookieFor(await createMember(org.id, role), org.id);
        const results = await Promise.all([
          run(newLoader, makeRequest('/projects/new', { cookie })),
          run(templatesLoader, makeRequest('/templates', { cookie })),
          manage(cookie, { intent: 'remove', templateId: 'x' }),
          importFile(cookie, '{}'),
          run(exportLoader, makeRequest('/x', { cookie }), { templateId: 'app-chat-rating' }),
        ]);
        expect(results.map(statusOf), role).toEqual([403, 403, 403, 403, 403]);
        expect([403, 404]).toContain(statusOf(await saveTemplate(cookie, source.id)));
      }
      expect(await prisma.projectTemplate.count()).toBe(0);
    });
  });
});
