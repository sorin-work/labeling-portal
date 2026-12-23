import { describe, expect, it } from 'vitest';

import { serverStatus, type StatusFacts, type StatusItem } from '~/domain/server-status';
import { formatDateTime } from '~/lib/format';

const now = new Date('2026-12-23T18:00:00Z');
const at = new Date('2026-12-23T14:00:00Z');
const project = { id: 'p1', name: 'Reviews' };

const FINE: StatusFacts = {
  now,
  requests: { enough: false, broken: false },
  jobs: { oldestDue: null, working: false, inWeb: true, failed: [], more: false },
  mail: { on: true, since: null, last: null },
  webhooks: [],
  backups: { items: [], lastGood: { file: 'labeling.dump', finishedAt: at } },
  llm: { key: true, trouble: null },
  metrics: { on: true, reason: null },
};

const items = (facts: Partial<StatusFacts>) => serverStatus({ ...FINE, ...facts }, formatDateTime);
const item = (id: StatusItem['id'], facts: Partial<StatusFacts>) =>
  items(facts).find((i) => i.id === id);

describe('serverStatus', () => {
  it('has nothing to do on a server that is well', () => {
    expect(items({}).map((i) => [i.id, i.state])).toEqual([
      ['jobs', 'fine'],
      ['mail', 'fine'],
      ['backups', 'fine'],
      ['llm', 'fine'],
      ['errors', 'fine'],
      ['speed', 'fine'],
      ['metrics', 'fine'],
    ]);
    expect(items({}).some((i) => i.todo)).toBe(false);
  });

  it('puts what needs doing first, always with what to do', () => {
    const all = items({
      requests: {
        enough: true,
        broken: true,
        slowMs: 4200,
        slowest: { route: '/projects/:projectId/quality', ms: 3900 },
      },
      jobs: {
        oldestDue: at,
        working: false,
        inWeb: false,
        failed: [
          { id: 'j1', kind: 'prelabel', at, project },
          { id: 'j2', kind: 'forecast', at, project: null },
        ],
        more: true,
      },
      mail: { on: false, reason: null },
      webhooks: [
        { id: 'w1', host: 'hooks.example.com', off: false, since: at, project },
        { id: 'w2', host: 'other.example.com', off: true, since: at, project },
      ],
      backups: { items: [{ kind: 'backup-late', hours: 50, lastGoodAt: at }], lastGood: null },
      llm: { key: true, trouble: { at, error: 'billing', project } },
      metrics: { on: false, reason: 'METRICS_TOKEN needs more.' },
    });
    expect(all.at(-1)).toMatchObject({ id: 'mail', state: 'off' });
    const open = all.slice(0, -1);
    expect(open.map((i) => i.state)).toEqual(open.map(() => 'look'));
    expect(open).toHaveLength(8);
    expect(open.filter((i) => !i.todo)).toEqual([]);
    const said = JSON.stringify(all);
    expect(said).toContain('JOBS_IN_WEB is false');
    expect(said).toContain(
      'The suggestion rule over a batch in Reviews, 23 Dec, 14:00 UTC, job j1',
    );
    expect(said).toContain('The daily forecast, 23 Dec, 14:00 UTC, job j2');
    expect(said).toContain('/projects/p1/webhooks/w1');
    expect(said).toContain('One request in twenty took 4.2 seconds or longer');
  });

  it('tells jobs that stand still from jobs that are behind', () => {
    const jobs = { ...FINE.jobs, oldestDue: at };
    expect(item('jobs', { jobs })?.says).toMatch(/^Nothing has worked on them since 23 Dec, 14:00/);
    expect(item('jobs', { jobs: { ...jobs, working: true } })?.says).toMatch(/^They are behind/);
    const soon = new Date(now.getTime() - 60_000);
    expect(item('jobs', { jobs: { ...jobs, oldestDue: soon } })?.state).toBe('fine');
  });

  it('tells a server that takes no mail from one mail that was refused', () => {
    const last = { at, again: true, error: 'The mail server could not be reached.' };
    expect(item('mail', { mail: { on: true, since: at, last } })).toMatchObject({
      says: 'Mail has not gone out since 23 Dec, 14:00 UTC. The mail server could not be reached.',
      todo: expect.stringContaining('SMTP_URL'),
    });
    const one = { at, again: false, error: 'The mail server refused the address (code 550).' };
    expect(item('mail', { mail: { on: true, since: null, last: one } })).toMatchObject({
      says: 'A mail of 23 Dec, 14:00 UTC did not go out. The mail server refused the address (code 550).',
      list: [{ to: '/people' }],
    });
    expect(item('mail', { mail: { on: false, reason: 'MAIL_FROM is missing.' } })).toMatchObject({
      state: 'look',
      todo: 'MAIL_FROM is missing.',
    });
  });

  it('says about backups what the dashboard says', () => {
    expect(item('backups', { backups: null })?.state).toBe('off');
    const failed = { kind: 'backup-failed', at, message: 'pg_dump: error' } as const;
    expect(item('backups', { backups: { items: [failed], lastGood: null } })?.says).toBe(
      'The last dump failed, 23 Dec, 14:00 UTC: pg_dump: error.',
    );
  });
});
