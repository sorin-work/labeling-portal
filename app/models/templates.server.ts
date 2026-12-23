import { suggestSettings } from './llm-suggest.server';
import { Prisma, type PayMode, type Project, type ProjectTemplate } from '@prisma/client';

import { BUILTIN_TEMPLATES } from '~/domain/builtin-templates';
import { readSetup, setupOfProject, type ProjectSetup } from '~/domain/project-setup';
import { KIND_TO_ENUM } from '~/domain/task-schema';
import {
  readTemplateFile,
  readTemplateLabel,
  type LabelErrors,
  type TemplateLabel,
} from '~/domain/template-file';
import { prisma } from '~/lib/db.server';

import { logActivity } from './activity.server';
import { checkSettings } from './llm-check.server';

/**
 * Project templates of an organisation (docs/architecture.md, "Project
 * templates"). Every function takes the organisation and looks nowhere else.
 * The routes have checked that the person may manage projects.
 */

/** Enough for every kind of project a team starts, and a bound on the gallery. */
export const MAX_TEMPLATES = 200;

export type TemplateListing = {
  /** what `?template=` says: the id, or the `ref` of one that comes with the app */
  ref: string;
  name: string;
  description: string;
  kind: ProjectTemplate['kind'];
  /** one of the app's own, which nobody can rename or remove */
  builtin: boolean;
};

/** The organisation's own templates by name, then the ones that come with the app. */
export async function listTemplates(orgId: string): Promise<TemplateListing[]> {
  const own = await prisma.projectTemplate.findMany({
    where: { orgId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, description: true, kind: true },
  });
  return [
    ...own.map(({ id, ...rest }) => ({ ref: id, ...rest, builtin: false })),
    ...BUILTIN_TEMPLATES.map(({ ref, name, description, setup }) => ({
      ref,
      name,
      description,
      kind: KIND_TO_ENUM[setup.schema.kind],
      builtin: true,
    })),
  ];
}

/** The organisation's own templates with who saved them and when, for the page that manages them. */
export function ownTemplates(orgId: string) {
  return prisma.projectTemplate.findMany({
    where: { orgId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      description: true,
      kind: true,
      createdAt: true,
      createdBy: { select: { name: true } },
    },
  });
}

export type PickedTemplate = TemplateLabel & {
  ref: string;
  setup: ProjectSetup;
  /** null when it does not say: one from a file or from the app */
  pay: { payMode: PayMode; rateCents: number; reviewRateCents: number | null } | null;
  /** made-up rows for the preview; only the app's own templates have any */
  examples: Array<Record<string, unknown>>;
};

/**
 * A template to start a project from. One of another organisation is as
 * missing as one that never was. `unreadable` is a stored template whose
 * schema this version cannot read any more.
 */
export async function findTemplate(
  orgId: string,
  ref: string,
): Promise<PickedTemplate | 'missing' | 'unreadable'> {
  const builtin = BUILTIN_TEMPLATES.find((template) => template.ref === ref);
  if (builtin) return { ...builtin, pay: null };
  const row = await prisma.projectTemplate.findFirst({ where: { id: ref, orgId } });
  if (!row) return 'missing';
  const { setup } = readSetup(row.setup);
  if (!setup) return 'unreadable';
  const { name, description, payMode, rateCents, reviewRateCents } = row;
  return {
    ref,
    name,
    description,
    setup,
    pay: payMode === null || rateCents === null ? null : { payMode, rateCents, reviewRateCents },
    examples: [],
  };
}

/** The name of a template for the audit trail, if the organisation can use it. */
export async function templateName(orgId: string, ref: string): Promise<string | null> {
  const builtin = BUILTIN_TEMPLATES.find((template) => template.ref === ref);
  if (builtin) return builtin.name;
  const row = await prisma.projectTemplate.findFirst({
    where: { id: ref, orgId },
    select: { name: true },
  });
  return row?.name ?? null;
}

type Saved = { ok: true; id: string; name: string } | { ok: false; errors: LabelErrors };

const isTaken = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
const taken = (name: string): LabelErrors => ({
  name: `There is already a template called “${name}”. Choose another name, or remove that one first`,
});

/** Runs a write that can meet a name that is taken; the index decides, so two at once cannot both win. */
async function withFreeName<T>(
  name: string,
  write: () => Promise<T>,
): Promise<T | { ok: false; errors: LabelErrors }> {
  try {
    return await write();
  } catch (error) {
    if (isTaken(error)) return { ok: false, errors: taken(name) };
    throw error;
  }
}

async function addTemplate(
  tx: Prisma.TransactionClient,
  orgId: string,
  actorId: string,
  template: TemplateLabel & { setup: ProjectSetup; pay: PickedTemplate['pay'] },
): Promise<Saved> {
  const { name, description, setup, pay } = template;
  if ((await tx.projectTemplate.count({ where: { orgId } })) >= MAX_TEMPLATES) {
    return {
      ok: false,
      errors: {
        name: `An organisation can have ${MAX_TEMPLATES} templates. Remove one you no longer need first`,
      },
    };
  }
  const row = await tx.projectTemplate.create({
    data: {
      orgId,
      name,
      description,
      kind: KIND_TO_ENUM[setup.schema.kind],
      setup: setup as unknown as Prisma.InputJsonValue,
      payMode: pay?.payMode,
      rateCents: pay?.rateCents,
      reviewRateCents: pay?.reviewRateCents,
      createdById: actorId,
    },
  });
  return { ok: true, id: row.id, name };
}

/**
 * Saves the setup of a project, as it is stored now, as a template. The
 * project does not change. `left` names the rules that do not run in the
 * project and are therefore not in the template.
 */
export async function saveAsTemplate(
  project: Pick<Project, 'id' | 'orgId'>,
  form: { name: unknown; description: unknown },
  actorId: string,
): Promise<
  { ok: true; id: string; name: string; left: string[] } | { ok: false; errors: LabelErrors }
> {
  const label = readTemplateLabel(form.name, form.description);
  if (!label.ok) return label;
  return withFreeName(label.value.name, () =>
    prisma.$transaction(async (tx) => {
      const row = await tx.project.findUniqueOrThrow({
        where: { id: project.id },
        include: {
          llmCheck: { select: { projectId: true } },
          llmSuggester: { select: { projectId: true } },
        },
      });
      const { enabled: _, ...rules } = await checkSettings(project.id, tx);
      const { enabled: _on, ...suggester } = await suggestSettings(project.id, tx);
      const { setup, left } = setupOfProject({
        ...row,
        llmCheck: row.llmCheck ? rules : null,
        llmSuggester: row.llmSuggester ? suggester : null,
      });
      const saved = await addTemplate(tx, project.orgId, actorId, {
        ...label.value,
        setup,
        pay: {
          payMode: row.payMode,
          rateCents: row.rateCents,
          reviewRateCents: row.reviewRateCents,
        },
      });
      if (!saved.ok) return saved;
      await logActivity(tx, {
        orgId: project.orgId,
        projectId: project.id,
        actorId,
        action: 'template.saved',
        detail: { templateId: saved.id, name: saved.name, projectName: row.name },
      });
      return { ...saved, left };
    }),
  );
}

export type ImportedTemplate =
  | { ok: true; id: string; name: string; setup: ProjectSetup }
  | { ok: false; problems: string[]; more: number };

/** Stores a template from an uploaded file, under another name when one is given. */
export async function importTemplate(
  orgId: string,
  upload: { bytes: Uint8Array; name: string },
  actorId: string,
): Promise<ImportedTemplate> {
  const read = readTemplateFile(upload.bytes);
  if (!read.ok) return read;
  const { template } = read;
  const label = readTemplateLabel(upload.name.trim() || template.name, template.description);
  const refused = (errors: LabelErrors): ImportedTemplate => ({
    ok: false,
    problems: Object.values(errors),
    more: 0,
  });
  if (!label.ok) return refused(label.errors);
  const saved = await withFreeName(label.value.name, () =>
    prisma.$transaction(async (tx): Promise<Saved> => {
      const added = await addTemplate(tx, orgId, actorId, {
        ...label.value,
        setup: template.setup,
        pay: null,
      });
      if (!added.ok) return added;
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'template.imported',
        detail: { templateId: added.id, name: added.name },
      });
      return added;
    }),
  );
  return saved.ok ? { ...saved, setup: template.setup } : refused(saved.errors);
}

/**
 * Gives a template another name or description. The write names the name it
 * replaces, so of two people renaming at once one is told and none is
 * overwritten. A save that changes nothing is no event.
 */
export async function changeTemplate(
  orgId: string,
  id: string,
  form: { name: unknown; description: unknown },
  actorId: string,
): Promise<Saved | 'missing'> {
  const label = readTemplateLabel(form.name, form.description);
  if (!label.ok) return label;
  const { name, description } = label.value;
  return withFreeName(name, () =>
    prisma.$transaction(async (tx): Promise<Saved | 'missing'> => {
      const before = await tx.projectTemplate.findFirst({
        where: { id, orgId },
        select: { name: true, description: true },
      });
      if (!before) return 'missing';
      if (before.name === name && before.description === description) return { ok: true, id, name };
      const { count } = await tx.projectTemplate.updateMany({
        where: { id, orgId, ...before },
        data: { name, description },
      });
      if (count === 0) {
        return { ok: false, errors: { name: 'Somebody else just changed it. Try again' } };
      }
      await logActivity(tx, {
        orgId,
        actorId,
        action: 'template.changed',
        detail: { templateId: id, from: before.name, name },
      });
      return { ok: true, id, name };
    }),
  );
}

/** Removes a template. Projects made from it keep what they have; false when it was gone already. */
export async function removeTemplate(orgId: string, id: string, actorId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.projectTemplate.findFirst({
      where: { id, orgId },
      select: { name: true },
    });
    if (!row) return false;
    const { count } = await tx.projectTemplate.deleteMany({ where: { id, orgId } });
    if (count === 0) return false;
    await logActivity(tx, {
      orgId,
      actorId,
      action: 'template.removed',
      detail: { templateId: id, name: row.name },
    });
    return true;
  });
}
