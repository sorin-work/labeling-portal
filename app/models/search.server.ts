import { Prisma, type ProjectStatus, type TaskKind } from '@prisma/client';

import {
  appPages,
  CLIENT_PAGES,
  projectActions,
  projectPages,
  projectRights,
  type ProjectCondition,
} from '~/domain/pages';
import { assignmentRef, refSuffix } from '~/domain/reference';
import {
  arrangeResults,
  cleanQuery,
  EXACT,
  matchScore,
  pairScore,
  readPlace,
  searchWords,
  typedNumber,
  type Place,
  type Scored,
  type SearchResult,
} from '~/domain/search';
import { THEME_SEARCH, THEMES } from '~/domain/theme';
import type { CurrentUser } from '~/lib/auth.server';
import { prisma, utc } from '~/lib/db.server';
import { titleCase } from '~/lib/format';
import { can, ROLE_LABELS, type Capability } from '~/lib/permissions';

import { countAdjudication } from './adjudication.server';
import { CLIENT_TASKS, clientProjectsWhere } from './client-access.server';
import { sharedAuditCount } from './client-view.server';
import { visibleProjectsWhere } from './projects.server';
import { qualityAuditTab } from './quality-audits.server';
import { listTemplates } from './templates.server';
import { canStoreExports } from './scheduled-exports.server';

/**
 * The search behind Ctrl+K (docs/architecture.md, "Search").
 *
 * Every result is a link to a page or a form a page has, and is only found by
 * who may open that page. Everything about a project starts from the projects
 * the person may open, so what is outside them is not looked at, or looked up
 * by an index together with everything else and left out in the same
 * statement. Annotators and clients have no page of a task, so for them no
 * task is looked for at all: a number, an id and an external id find nothing,
 * whether they exist or not, in the same time.
 *
 * No result holds anything of a task's row.
 */

/** Results of one sort. Whoever sees this many can type another letter. */
const MOST = 6;
/** Projects whose pages are looked at when the words name a project and a page. */
const MOST_PROJECTS = 4;

type FoundProject = {
  id: string;
  name: string;
  status: ProjectStatus;
  kind: TaskKind;
  agreementThreshold: number | null;
};

const PROJECT_FIELDS = {
  id: true,
  name: true,
  status: true,
  kind: true,
  agreementThreshold: true,
} as const satisfies Prisma.ProjectSelect;

const best = (found: Scored[], most = MOST) =>
  [...found].sort((a, b) => b.score - a.score).slice(0, most);

/**
 * What `query` finds for this person, best first. `at` is the address of the
 * page they are on: its project comes with its pages and what can be done to
 * it. Without a query it says what there is here.
 */
export async function search(
  current: CurrentUser,
  query: string,
  at: string,
): Promise<SearchResult[]> {
  const typed = cleanQuery(query);
  const words = searchWords(typed);
  const place = readPlace(at);
  const { role } = current.membership;
  const may = (capability: Capability) => can(role, capability);
  const client = role === 'CLIENT';
  const projects = await prisma.project.findMany({
    where: client ? clientProjectsWhere(current) : visibleProjectsWhere(current),
    orderBy: { createdAt: 'desc' },
    select: PROJECT_FIELDS,
  });
  const here = await projectHere(current, place, projects);

  const pages = appPages(may, client).flatMap(({ to, label, also }): Scored[] => {
    const score = words.length > 0 ? matchScore(words, label, also) : here ? 0 : 1;
    return score > 0 ? [{ group: 'pages', label, to, score }] : [];
  });
  // the menu does these itself, and the page stays (components/command-menu)
  const themes = THEMES.filter((theme) => theme !== current.theme).flatMap((theme): Scored[] => {
    const { label, also } = THEME_SEARCH[theme];
    const score = matchScore(words, label, also);
    return score > 0 ? [{ group: 'you', label, to: '/theme', post: { theme }, score }] : [];
  });
  if (words.length === 0) {
    return arrangeResults([
      ...(here ? await partsOf(current, here, here, words, place) : []),
      ...pages,
    ]);
  }

  const named = best(
    projects.flatMap((project): Scored[] => {
      const score = matchScore(words, project.name);
      if (score === 0) return [];
      return [
        {
          group: 'projects',
          label: project.name,
          detail: client || project.status === 'ACTIVE' ? undefined : titleCase(project.status),
          to: `${client ? '/client' : ''}/projects/${project.id}`,
          // what is over comes after what goes on
          score: project.status === 'ARCHIVED' ? score / 2 : score,
        },
      ];
    }),
  );
  const [parts, batches, people, templates, tasks] = await Promise.all([
    projectParts(current, projects, here, words, place),
    findBatches(current, projects, words),
    may('manageUsers') ? findPeople(current, words) : [],
    may('manageProjects') ? findTemplates(current, words) : [],
    may('manageProjects') || may('review')
      ? findTasks(typed, projects, here)
      : findOwnWork(current, typed),
  ]);
  return arrangeResults([
    ...parts,
    ...tasks,
    ...named,
    ...pages,
    ...themes,
    ...batches,
    ...people,
    ...templates,
  ]);
}

/** The project of the page they are on, if they may open it. */
async function projectHere(
  current: CurrentUser,
  place: Place,
  projects: FoundProject[],
): Promise<FoundProject | null> {
  const find = (id: string | undefined) => projects.find((project) => project.id === id) ?? null;
  const client = current.membership.role === 'CLIENT';
  switch (place.kind) {
    case 'elsewhere':
      return null;
    case 'project':
      return client ? null : find(place.id);
    case 'clientProject':
      return client ? find(place.id) : null;
    case 'work':
    case 'revise':
    case 'review': {
      if (client) return null;
      const assignment = await prisma.assignment.findFirst({
        where: {
          id: place.id,
          ...(place.kind === 'review' && can(current.membership.role, 'review')
            ? { projectId: { in: projects.map((project) => project.id) } }
            : { userId: current.user.id }),
        },
        select: { projectId: true },
      });
      return find(assignment?.projectId);
    }
  }
}

// ---------- pages of projects, and what can be done to them ----------

/** The pages and actions the words mean: of the project they are in, and of one that is named. */
async function projectParts(
  current: CurrentUser,
  projects: FoundProject[],
  here: FoundProject | null,
  words: string[],
  place: Place,
): Promise<Scored[]> {
  const others = projects.filter((project) => project !== here);
  // looked at one after the other, so a few names that fit do not mean a hundred queries
  const found: Scored[] = here ? await partsOf(current, here, here, words, place) : [];
  let withParts = 0;
  for (const project of others) {
    const parts = await partsOf(current, project, here, words, place);
    if (parts.length === 0) continue;
    found.push(...best(parts, 4));
    if (++withParts === MOST_PROJECTS) break;
  }
  return found;
}

async function partsOf(
  current: CurrentUser,
  project: FoundProject,
  here: FoundProject | null,
  words: string[],
  place: Place,
): Promise<Scored[]> {
  const { role } = current.membership;
  const client = role === 'CLIENT';
  const may = (capability: Capability) => can(role, capability);
  const isHere = project === here;
  const base = `${client ? '/client' : ''}/projects/${project.id}`;
  const group = isHere ? ('here' as const) : ('projects' as const);

  /** `untyped` is the score while nothing is typed: what can be done first, then the tabs. */
  const scoreOf = (
    { label, also }: { label: string; also?: string },
    { untyped, anywhere = false }: { untyped: number; anywhere?: boolean },
  ): number => {
    if (words.length === 0) return untyped;
    return Math.max(
      isHere || anywhere ? matchScore(words, label, also) : 0,
      pairScore(words, project.name, label, also),
    );
  };

  const found: Scored[] = [];
  if (client) {
    for (const page of CLIENT_PAGES) {
      const score = scoreOf(page, { untyped: 1 });
      if (score === 0) continue;
      if (page.when === 'sharedAudits' && (await sharedAuditCount(project.id)) === 0) continue;
      found.push({ group, label: page.label, detail: project.name, to: base + page.path, score });
    }
    return found;
  }
  for (const action of projectActions(may, project.status)) {
    // the page of the task they hold is where "Next task" leads
    if (action.key === 'next-task' && place.kind === 'work') continue;
    const score = scoreOf(action, { untyped: 2, anywhere: action.anywhere });
    if (score === 0) continue;
    const { label, path, fields: post, confirm } = action;
    found.push({ group, label, detail: project.name, to: base + path, post, confirm, score });
  }
  for (const page of projectPages(projectRights(may))) {
    const score = scoreOf(page, { untyped: page.tab ? 1 : 0 });
    if (score === 0) continue;
    if (page.when && !(await holds(current, project, page.when))) continue;
    found.push({ group, label: page.label, detail: project.name, to: base + page.path, score });
  }
  return found;
}

/** Asks the project only what a page that was found depends on. */
async function holds(
  current: CurrentUser,
  project: FoundProject,
  condition: ProjectCondition,
): Promise<boolean> {
  switch (condition) {
    case 'lowAgreement':
      return project.agreementThreshold !== null || (await countAdjudication(project.id)) > 0;
    case 'audits':
      return (await qualityAuditTab(current, project.id)).show;
    case 'compares':
      return comparesTwo(project.kind);
    case 'storage':
      return canStoreExports();
  }
}

/** As `comparedSides` says it of a schema; the kind is enough and the schema is long. */
function comparesTwo(kind: TaskKind): boolean {
  switch (kind) {
    case 'PAIRWISE':
      return true;
    case 'TEXT_CLASSIFICATION':
    case 'IMAGE_CLASSIFICATION':
    case 'NER':
    case 'BBOX':
    case 'FORM':
    case 'CONVERSATION':
      return false;
  }
}

// ---------- batches, people, templates ----------

/** Every word is somewhere in one of the columns, as plain text and whatever the case. */
function holdsWords(columns: Prisma.Sql[], words: string[]): Prisma.Sql {
  const text = Prisma.sql`lower(concat_ws(' ', ${Prisma.join(columns)}))`;
  return Prisma.join(
    words.map((word) => Prisma.sql`strpos(${text}, ${word}::text) > 0`),
    ' AND ',
  );
}

async function findBatches(
  current: CurrentUser,
  projects: FoundProject[],
  words: string[],
): Promise<Scored[]> {
  const { role } = current.membership;
  const client = role === 'CLIENT';
  if ((!client && !can(role, 'manageProjects')) || projects.length === 0) return [];
  const names = new Map(projects.map((project) => [project.id, project.name]));
  // a client is shown no batch that only holds gold tasks or test questions
  const theirs = client
    ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM "Task" t WHERE t."batchId" = b.id
        AND t."isGold" = ${CLIENT_TASKS.isGold}
        AND t."isQualification" = ${CLIENT_TASKS.isQualification})`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{ id: string; name: string; projectId: string }>>`
    SELECT b.id, b.name, b."projectId" FROM "Batch" b
    WHERE b."projectId" = ANY(${[...names.keys()]}::text[])
      AND ${holdsWords([Prisma.sql`b.name`], words)} ${theirs}
    ORDER BY strpos(lower(b.name), ${words.join(' ')}::text) = 1 DESC, b."createdAt" DESC, b.id
    LIMIT ${MOST}`;
  return rows.map(({ id, name, projectId }) => ({
    group: 'batches',
    label: name,
    detail: names.get(projectId),
    to: `${client ? '/client' : ''}/projects/${projectId}/batches/${id}`,
    score: Math.max(1, matchScore(words, name)),
  }));
}

async function findPeople(current: CurrentUser, words: string[]): Promise<Scored[]> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; name: string; email: string; role: keyof typeof ROLE_LABELS }>
  >`
    SELECT u.id, u.name, u.email, m.role::text AS role
    FROM "Membership" m JOIN "User" u ON u.id = m."userId"
    WHERE m."orgId" = ${current.membership.orgId}
      AND ${holdsWords([Prisma.sql`u.name`, Prisma.sql`u.email`], words)}
    ORDER BY strpos(lower(u.name), ${words.join(' ')}::text) = 1 DESC, u.name, u.id
    LIMIT ${MOST}`;
  return rows.map(({ id, name, email, role }) => ({
    group: 'people',
    label: name,
    detail: ROLE_LABELS[role],
    note: email,
    to: `/people#person-${id}`,
    score: Math.max(1, matchScore(words, name)),
  }));
}

/** Saved ones and those that come with the app, as the gallery of a new project has them. */
async function findTemplates(current: CurrentUser, words: string[]): Promise<Scored[]> {
  return best(
    (await listTemplates(current.membership.orgId)).flatMap(({ ref, name }): Scored[] => {
      const score = matchScore(words, name, 'template');
      if (score === 0) return [];
      const to = `/projects/new?template=${encodeURIComponent(ref)}`;
      return [{ group: 'templates', label: name, detail: 'Start a project from it', to, score }];
    }),
  );
}

// ---------- tasks and submissions ----------

type FoundTask = { id: string; projectId: string; position: number; externalId: string | null };

/**
 * For who may open the page of any task in their projects. A number means the
 * project they are in, or without one any project; an id, an external id and
 * a reference are looked for in all of them. Each is a lookup by an index;
 * `left("externalId", 100)` is written the way `Task_external_id_idx` has it,
 * and what is typed is never longer.
 */
async function findTasks(
  typed: string,
  projects: FoundProject[],
  here: FoundProject | null,
): Promise<Scored[]> {
  const names = new Map(projects.map((project) => [project.id, project.name]));
  const all = [...names.keys()];
  if (all.length === 0) return [];
  const number = typedNumber(typed);
  const ref = refSuffix(typed);
  const [tasks, submissions] = await Promise.all([
    prisma.$queryRaw<FoundTask[]>`
      SELECT id, "projectId", position, "externalId" FROM (
        SELECT id, "projectId", position, "externalId" FROM "Task"
          WHERE id = ${typed} AND "projectId" = ANY(${all}::text[])
        UNION
        (SELECT id, "projectId", position, "externalId" FROM "Task"
          WHERE "projectId" = ANY(${all}::text[]) AND left("externalId", 100) = ${typed}
            AND "externalId" = ${typed} LIMIT ${MOST})
        UNION
        (SELECT id, "projectId", position, "externalId" FROM "Task"
          WHERE "projectId" = ANY(${here ? [here.id] : all}::text[]) AND position = ${number}::int
          LIMIT ${MOST})
      ) found
      LIMIT ${MOST}`,
    ref === null ? [] : submissionsByRef(ref, all),
  ]);
  const found: Scored[] = tasks.map((task) => ({
    group: 'tasks',
    label: `Task ${task.position}`,
    detail: names.get(task.projectId),
    note: task.externalId ?? undefined,
    to: `/projects/${task.projectId}/tasks/${task.id}`,
    score: EXACT,
  }));
  for (const { id, taskId, projectId } of submissions) {
    found.push({
      group: 'tasks',
      label: `Submission ${assignmentRef(id)}`,
      detail: names.get(projectId),
      to: `/projects/${projectId}/tasks/${taskId}`,
      score: EXACT,
    });
  }
  if (here) {
    // the page searches the texts too, which takes too long at every key
    found.push({
      group: 'tasks',
      label: `Look for “${typed}” in the tasks`,
      detail: here.name,
      to: `/projects/${here.id}/tasks?${new URLSearchParams({ q: typed })}`,
      keep: false,
      score: 0,
    });
  }
  return found;
}

/** `right(id, 6)` is what the index `Assignment_ref_idx` holds: written another way it is not used. */
function submissionsByRef(ref: string, projectIds: string[]) {
  return prisma.$queryRaw<Array<{ id: string; taskId: string; projectId: string }>>`
    SELECT id, "taskId", "projectId" FROM "Assignment"
    WHERE right(id, 6) = ${ref} AND "projectId" = ANY(${projectIds}::text[])
    LIMIT ${MOST}`;
}

/**
 * For annotators: a reference finds their own work. Their own rows are read
 * first and then compared, so that neither the answer nor the time it takes
 * says whether somebody else's submission has that reference. The link is the
 * same for every submission, so none of them can be told to be gold by it.
 */
async function findOwnWork(current: CurrentUser, typed: string): Promise<Scored[]> {
  const ref = refSuffix(typed);
  if (ref === null || !can(current.membership.role, 'annotate')) return [];
  const rows = await prisma.$queryRaw<
    Array<{ id: string; status: 'ACTIVE' | 'SUBMITTED'; project: string }>
  >`
    WITH own AS MATERIALIZED (
      SELECT a.id, a.status, a."projectId" FROM "Assignment" a
      WHERE a."userId" = ${current.user.id}
        AND (a.status = 'SUBMITTED' OR (a.status = 'ACTIVE' AND a."expiresAt" > ${utc(new Date())}))
    )
    SELECT own.id, own.status::text AS status, p.name AS project
    FROM own JOIN "Project" p ON p.id = own."projectId"
    WHERE right(own.id, 6) = ${ref} AND p."orgId" = ${current.membership.orgId}
    LIMIT ${MOST}`;
  return rows.map(({ id, status, project }) => ({
    group: 'tasks',
    label: `Your work ${assignmentRef(id)}`,
    detail: project,
    to: status === 'ACTIVE' ? `/work/${id}` : `/my-work/${id}`,
    score: EXACT,
  }));
}
