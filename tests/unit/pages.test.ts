import type { RouteConfigEntry } from '@react-router/dev/routes';
import { describe, expect, it } from 'vitest';

import {
  APP_PAGES,
  appPages,
  CLIENT_PAGES,
  PROJECT_ACTIONS,
  PROJECT_PAGES,
  projectActions,
  projectPages,
  projectRights,
  projectTabs,
  type ProjectPage,
} from '~/domain/pages';
import { can, ROLES } from '~/lib/permissions';

import routes from '../../app/routes';

const all = routes as RouteConfigEntry[];
const layout = all.find((r) => r.file === 'routes/app-layout.tsx')!.children!;
const under = (path: string) =>
  layout
    .find((r) => r.path === path)!
    .children!.map((r) => (r.index ? '' : `/${r.path}`))
    .filter((p) => !p.includes(':'));

/** Pages without a parameter that nobody should be sent to from somewhere else, and why. */
const NOT_IN_PROJECT: Record<string, string> = {
  '/work': 'the claim of the next task: an action',
  '/qualification': 'where the next task leads who has not passed the test',
  '/automations/new': 'a button on the automations',
  '/export/compare': 'needs two versions in its address',
  '/quality/runs/compare': 'needs the runs in its address',
};

describe('the pages somebody can go to', () => {
  it('are pages of the app, and none is forgotten', () => {
    const pages = layout.flatMap((r) =>
      r.index ? ['/'] : r.path!.includes(':') ? [] : [`/${r.path}`],
    );
    expect(APP_PAGES.map((p) => p.to).sort()).toEqual(pages.sort());
  });

  it('of a project are all in the table, or left out for a reason', () => {
    const known = [...PROJECT_PAGES.map((p) => p.path), ...Object.keys(NOT_IN_PROJECT)];
    expect(known.sort()).toEqual(under('projects/:projectId').sort());
    expect(CLIENT_PAGES.map((p) => p.path).sort()).toEqual(
      under('client/projects/:projectId').sort(),
    );
  });

  it('name the forms of pages that are there', () => {
    for (const { path } of PROJECT_ACTIONS) {
      expect(under('projects/:projectId')).toContain(path);
    }
  });
});

const tabsOf = (role: (typeof ROLES)[number], holds = {}) =>
  projectTabs(
    projectRights((c) => can(role, c)),
    holds,
  ).map((t) => t.label);
const headerOf = (role: (typeof ROLES)[number]) =>
  appPages((c) => can(role, c), role === 'CLIENT')
    .filter((p) => p.header)
    .map((p) => p.label);

describe('who gets which', () => {
  it('in the header', () => {
    expect(Object.fromEntries(ROLES.map((role) => [role, headerOf(role)]))).toEqual({
      ADMIN: [
        'Dashboard',
        'Projects',
        'My work',
        'Earnings',
        'Payouts',
        'People',
        'Teams',
        'Audit',
      ],
      PROJECT_MANAGER: ['Dashboard', 'Projects', 'Earnings', 'Payouts', 'Teams'],
      REVIEWER: ['Dashboard', 'Projects', 'Earnings'],
      ANNOTATOR: ['Dashboard', 'Projects', 'My work', 'Earnings'],
      CLIENT: ['Projects'],
    });
  });

  it('as tabs of a project', () => {
    expect(tabsOf('PROJECT_MANAGER', { lowAgreement: true, audits: true })).toEqual([
      'Overview',
      'Progress',
      'Review',
      'Disputes',
      'Adjudication',
      'Comments',
      'Quality',
      'Audits',
      'Tasks',
      'Batches',
      'Export',
      'Members',
      'Activity',
      'Settings',
    ]);
    expect(tabsOf('REVIEWER')).toEqual([
      'Overview',
      'Progress',
      'Review',
      'Disputes',
      'Comments',
      'Quality',
      'Tasks',
    ]);
    expect(tabsOf('ANNOTATOR', { lowAgreement: true, audits: true })).toEqual(['Overview']);
  });

  it('as other pages of a project: an annotator gets the instructions and practice', () => {
    const others = projectPages(projectRights((c) => can('ANNOTATOR', c))).filter(
      (page: ProjectPage) => !page.tab,
    );
    expect(others.map((p) => p.label)).toEqual(['Instructions', 'Practice']);
  });

  it('as actions, by the status the project has', () => {
    const labels = (role: (typeof ROLES)[number], status: 'DRAFT' | 'ACTIVE' | 'PAUSED') =>
      projectActions((c) => can(role, c), status).map((a) => a.label);
    expect(labels('PROJECT_MANAGER', 'ACTIVE')).toEqual(['Start reviewing', 'Pause this project']);
    expect(labels('PROJECT_MANAGER', 'PAUSED')).toEqual([
      'Start reviewing',
      'Reactivate this project',
    ]);
    expect(labels('PROJECT_MANAGER', 'DRAFT')).toEqual(['Launch this project']);
    expect(labels('ANNOTATOR', 'ACTIVE')).toEqual(['Next task']);
    expect(labels('ANNOTATOR', 'PAUSED')).toEqual([]);
    expect(labels('CLIENT', 'ACTIVE')).toEqual([]);
  });

  it('asks again before an action that others notice', () => {
    for (const action of PROJECT_ACTIONS) {
      expect(Boolean(action.confirm), action.key).toBe('intent' in action.fields);
    }
  });
});
