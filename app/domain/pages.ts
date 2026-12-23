import type { ProjectStatus } from '@prisma/client';

import type { Capability } from '~/lib/permissions';

import { STATUS_FROM } from './project-status';

/**
 * The pages somebody can go to from anywhere, and what can be done to a
 * project from its pages. The header, the tabs of a project and the search
 * (models/search.server.ts) all read these tables, so a page is never in one
 * and missing in the other. Who may see a row is the rule the page itself
 * asks in its loader; `tests/integration/search.test.ts` opens every result
 * of every role.
 */

/** Other words people look for a page by. They are matched and never shown. */
type AlsoCalled = { also?: string };

// ---------- the app ----------

export type AppPage = AlsoCalled & {
  to: string;
  label: string;
  /** 'staff' is everybody who is not a client */
  needs: Capability | 'staff' | 'everyone';
  /** a link in the header, in this order */
  header?: boolean;
};

export const APP_PAGES: readonly AppPage[] = [
  { to: '/client', label: 'Projects', needs: 'followProjects', header: true, also: 'start home' },
  { to: '/', label: 'Dashboard', needs: 'staff', header: true, also: 'start home' },
  { to: '/projects', label: 'Projects', needs: 'staff', header: true },
  { to: '/my-work', label: 'My work', needs: 'annotate', header: true, also: 'submissions' },
  { to: '/earnings', label: 'Earnings', needs: 'viewEarnings', header: true, also: 'pay money' },
  { to: '/payouts', label: 'Payouts', needs: 'viewPayouts', header: true, also: 'pay report run' },
  {
    to: '/people',
    label: 'People',
    needs: 'manageUsers',
    header: true,
    also: 'invite roles users',
  },
  { to: '/teams', label: 'Teams', needs: 'manageTeams', header: true },
  { to: '/audit', label: 'Audit', needs: 'viewAudit', header: true, also: 'trail log history' },
  { to: '/projects/new', label: 'New project', needs: 'manageProjects', also: 'create' },
  {
    to: '/projects/numbers',
    label: 'All projects in numbers',
    needs: 'manageProjects',
    also: 'progress forecast cost budget agreement months portfolio',
  },
  { to: '/templates', label: 'Templates', needs: 'manageProjects' },
  {
    to: '/projects/move',
    label: 'Move work over from another tool',
    needs: 'manageProjects',
    also: 'import label studio migrate',
  },
  {
    to: '/payouts/lines',
    label: 'Bonuses and corrections',
    needs: 'viewPayouts',
    also: 'pay adjustments',
  },
  { to: '/comments', label: 'Your questions', needs: 'annotate', also: 'comments' },
  { to: '/notifications', label: 'Notifications', needs: 'everyone' },
  // for admins only, as the page itself is
  { to: '/server', label: 'Server', needs: 'manageUsers', also: 'status jobs backup disk mail' },
  {
    to: '/account',
    label: 'Account',
    needs: 'everyone',
    also: 'password two-step sign-in tokens sessions mail settings theme dark light',
  },
];

/** The rows of `APP_PAGES` for one person. */
export function appPages(may: (capability: Capability) => boolean, client: boolean): AppPage[] {
  return APP_PAGES.filter(({ needs }) => {
    if (needs === 'everyone') return true;
    return needs === 'staff' ? !client : may(needs);
  });
}

// ---------- a project ----------

/** What the pages of a project ask about a person. */
export type ProjectRights = Record<'manage' | 'review' | 'quality' | 'export', boolean>;

export function projectRights(may: (capability: Capability) => boolean): ProjectRights {
  return {
    manage: may('manageProjects'),
    review: may('review'),
    quality: may('viewQuality'),
    export: may('exportLabels'),
  };
}

/** What has to be true of the project before a page is worth a link. */
export type ProjectCondition =
  /** the rule for low agreement is on, or tasks still wait for it */
  | 'lowAgreement'
  /** there are quality audits this person may see, or they may make one */
  | 'audits'
  /** its tasks compare two answers */
  | 'compares'
  /** the server can keep files */
  | 'storage';

export type ProjectPage = AlsoCalled & {
  key: string;
  /** under the project's address; empty for the overview */
  path: string;
  label: string;
  /** one of these is enough; left out: whoever may open the project */
  needs?: ReadonlyArray<keyof ProjectRights>;
  when?: ProjectCondition;
  /** a tab, in this order; the others are reached from a page of the project */
  tab?: boolean;
};

export const PROJECT_PAGES = [
  { key: 'overview', path: '', label: 'Overview', tab: true },
  {
    key: 'progress',
    path: '/progress',
    label: 'Progress',
    needs: ['quality'],
    tab: true,
    also: 'forecast cost budget',
  },
  { key: 'review', path: '/review', label: 'Review', needs: ['review'], tab: true, also: 'queue' },
  { key: 'disputes', path: '/disputes', label: 'Disputes', needs: ['review'], tab: true },
  {
    key: 'adjudication',
    path: '/adjudication',
    label: 'Adjudication',
    needs: ['review'],
    when: 'lowAgreement',
    tab: true,
  },
  {
    key: 'comments',
    path: '/comments',
    label: 'Comments',
    needs: ['review'],
    tab: true,
    also: 'questions',
  },
  {
    key: 'quality',
    path: '/quality',
    label: 'Quality',
    needs: ['quality'],
    tab: true,
    also: 'agreement kappa gold',
  },
  {
    key: 'model-runs',
    path: '/quality/runs',
    label: 'Model runs',
    needs: ['manage'],
    also: 'compare predictions precision recall f1 confusion',
  },
  { key: 'new-model-run', path: '/quality/runs/new', label: 'New model run', needs: ['manage'] },
  { key: 'audits', path: '/audits', label: 'Audits', needs: ['review'], when: 'audits', tab: true },
  { key: 'tasks', path: '/tasks', label: 'Tasks', needs: ['manage', 'review'], tab: true },
  { key: 'batches', path: '/batches', label: 'Batches', needs: ['manage'], tab: true },
  {
    key: 'export',
    path: '/export',
    label: 'Export',
    needs: ['export'],
    tab: true,
    also: 'download',
  },
  {
    key: 'members',
    path: '/members',
    label: 'Members',
    needs: ['manage'],
    tab: true,
    also: 'people tags clients',
  },
  { key: 'activity', path: '/activity', label: 'Activity', needs: ['manage'], tab: true },
  {
    key: 'settings',
    path: '/settings',
    label: 'Settings',
    needs: ['manage'],
    tab: true,
    also: 'schema rate checks stages archive duplicate',
  },
  { key: 'instructions', path: '/instructions', label: 'Instructions' },
  {
    key: 'practice',
    path: '/practice',
    label: 'Practice',
    also: 'learn training examples exercises',
  },
  {
    key: 'practice-tasks',
    path: '/practice-tasks',
    label: 'Practice tasks',
    needs: ['manage'],
    also: 'training examples explanation import',
  },
  {
    key: 'new-practice-task',
    path: '/practice-tasks/new',
    label: 'New practice task',
    needs: ['manage'],
  },
  {
    key: 'import',
    path: '/batches/new',
    label: 'Import tasks',
    needs: ['manage'],
    also: 'new batch upload file',
  },
  { key: 'automations', path: '/automations', label: 'Automations', needs: ['manage'] },
  { key: 'webhooks', path: '/webhooks', label: 'Webhooks', needs: ['manage'] },
  {
    key: 'llm-check',
    path: '/llm-check',
    label: 'Language model check',
    needs: ['manage'],
    also: 'rules llm ai',
  },
  {
    key: 'llm-suggestions',
    path: '/llm-suggestions',
    label: 'Suggestions from a language model',
    needs: ['manage'],
    also: 'llm ai',
  },
  {
    key: 'results',
    path: '/results',
    label: 'Results by model',
    needs: ['export'],
    when: 'compares',
  },
  { key: 'new-audit', path: '/audits/new', label: 'New audit', needs: ['manage'] },
  {
    key: 'client-returns',
    path: '/client-returns',
    label: 'Sent back by the client',
    needs: ['review'],
  },
  {
    key: 'new-version',
    path: '/export/versions/new',
    label: 'New version of the dataset',
    needs: ['export'],
    also: 'freeze release',
  },
  {
    key: 'new-schedule',
    path: '/export/schedules/new',
    label: 'New export on a schedule',
    needs: ['export'],
    when: 'storage',
    also: 'weekly daily bucket folder',
  },
] as const satisfies readonly ProjectPage[];

export type ProjectPageKey = (typeof PROJECT_PAGES)[number]['key'];
type KeyedPage = ProjectPage & { key: ProjectPageKey };

const allowed = (needs: ProjectPage['needs'], rights: ProjectRights) =>
  needs === undefined || needs.some((right) => rights[right]);

/** The pages of a project somebody may open. Those with a `when` still depend on the project. */
export function projectPages(rights: ProjectRights): KeyedPage[] {
  const pages: readonly KeyedPage[] = PROJECT_PAGES;
  return pages.filter((page) => allowed(page.needs, rights));
}

/** The tabs of a project for one person, as `project-layout.tsx` shows them. */
export function projectTabs(
  rights: ProjectRights,
  holds: Partial<Record<ProjectCondition, boolean>>,
): KeyedPage[] {
  return projectPages(rights).filter((page) => page.tab && (!page.when || holds[page.when]));
}

// ---------- a project, for its clients ----------

export type ClientPage = {
  key: 'overview' | 'questions' | 'quality';
  path: string;
  label: string;
  /** only while a manager shows them the results of an audit */
  when?: 'sharedAudits';
};

export const CLIENT_PAGES: readonly ClientPage[] = [
  { key: 'overview', path: '', label: 'Overview' },
  { key: 'questions', path: '/questions', label: 'Questions' },
  { key: 'quality', path: '/quality', label: 'Quality', when: 'sharedAudits' },
];

// ---------- what can be done to a project ----------

/**
 * Something a page of the project does with a form. The search posts the same
 * fields to the same address, so the page's own action checks and does it.
 */
export type ProjectAction = AlsoCalled & {
  key: string;
  label: string;
  /** where the form of the page posts to, under the project's address */
  path: string;
  fields: Record<string, string>;
  needs: Capability;
  from: readonly ProjectStatus[];
  /** found from every page by its own words, without the name of the project */
  anywhere?: boolean;
  /** what it means for others: a second Enter is asked for, with this as the reason */
  confirm?: string;
};

export const PROJECT_ACTIONS: readonly ProjectAction[] = [
  {
    key: 'next-task',
    label: 'Next task',
    path: '/work',
    fields: {},
    needs: 'annotate',
    from: ['ACTIVE'],
    anywhere: true,
    also: 'start continue labeling',
  },
  {
    key: 'next-review',
    label: 'Start reviewing',
    path: '/review',
    fields: {},
    needs: 'review',
    from: ['ACTIVE', 'PAUSED'],
    anywhere: true,
    also: 'next submission',
  },
  {
    key: 'launch',
    label: 'Launch this project',
    path: '/settings',
    fields: { intent: 'activate' },
    needs: 'manageProjects',
    from: STATUS_FROM.ACTIVE.filter((status) => status === 'DRAFT'),
    confirm: 'Its people can then claim tasks.',
    also: 'start activate',
  },
  {
    key: 'reactivate',
    label: 'Reactivate this project',
    path: '/settings',
    fields: { intent: 'activate' },
    needs: 'manageProjects',
    from: STATUS_FROM.ACTIVE.filter((status) => status !== 'DRAFT'),
    confirm: 'Its people can then claim tasks again.',
    also: 'start resume unpause',
  },
  {
    key: 'pause',
    label: 'Pause this project',
    path: '/settings',
    fields: { intent: 'pause' },
    needs: 'manageProjects',
    from: STATUS_FROM.PAUSED,
    confirm: 'Nobody can claim new tasks until it is active again.',
    also: 'stop',
  },
];

export function projectActions(
  may: (capability: Capability) => boolean,
  status: ProjectStatus,
): ProjectAction[] {
  return PROJECT_ACTIONS.filter((action) => may(action.needs) && action.from.includes(status));
}
