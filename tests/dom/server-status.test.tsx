import { render, screen, within } from '@testing-library/react';
import { UNSAFE_ErrorResponseImpl as ErrorResponse } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RequestIdNote, rememberFailedRequests } from '~/components/request-id';
import { serverStatus, type StatusFacts } from '~/domain/server-status';
import { formatDateTime } from '~/lib/format';
import ServerStatus from '~/routes/server-status';

import { expectAccessible } from './axe';
import { renderPage } from './render';

const at = new Date('2026-12-23T14:00:00Z');
const project = { id: 'p1', name: 'Reviews' };
const facts: StatusFacts = {
  now: new Date('2026-12-23T18:00:00Z'),
  requests: { enough: true, broken: true, slowMs: 80, slowest: null },
  jobs: {
    oldestDue: at,
    working: false,
    inWeb: false,
    failed: [{ id: 'j1', kind: 'prelabel', at, project }],
    more: false,
  },
  mail: { on: false, reason: null },
  webhooks: [{ id: 'w1', host: 'hooks.example.com', off: true, since: at, project }],
  backups: null,
  llm: { key: true, trouble: null },
  metrics: { on: true, reason: null },
};
const page = (of: StatusFacts) =>
  renderPage({
    path: '/server',
    url: '/server',
    Component: ServerStatus,
    loaderData: { at: of.now, items: serverStatus(of, formatDateTime) },
  });

describe('the page about the server', () => {
  it('says what needs doing, first, and has no axe violations', async () => {
    page(facts);
    await screen.findByText(/4 things need a look/);
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.slice(0, 4)).toEqual([
      'Background jobs',
      'Jobs that failed',
      'Webhooks',
      'Errors',
    ]);
    const webhook = screen.getByRole('link', { name: /hooks\.example\.com in Reviews/ });
    expect(webhook.getAttribute('href')).toBe('/projects/p1/webhooks/w1');
    await expectAccessible();
  });

  it('is calm when all is well', async () => {
    const jobs = { ...facts.jobs, oldestDue: null, failed: [] };
    page({ ...facts, jobs, webhooks: [], requests: { enough: false, broken: false } });
    await screen.findByText(/Nothing needs you right now/);
    const main = within(screen.getByRole('main'));
    expect(main.queryByText('Look at this')).toBeNull();
  });
});

describe('the number on the error page', () => {
  const number = () => document.querySelector('code')?.textContent ?? null;
  /** what the router makes of an error of the server */
  const broken = new Error('Unexpected Server Error');

  afterEach(() => {
    document.head.querySelector('meta[name="request-id"]')?.remove();
    vi.unstubAllGlobals();
  });

  it('is that of the page, only for an error of the server', () => {
    const tag = document.createElement('meta');
    tag.name = 'request-id';
    tag.content = 'abc123abc123';
    document.head.append(tag);
    const { rerender } = render(<RequestIdNote error={broken} />);
    expect(number()).toBe('abc123abc123');
    rerender(<RequestIdNote error={new ErrorResponse(503, '', null)} />);
    expect(number()).toBe('abc123abc123');
    for (const error of [new TypeError('x is undefined'), new ErrorResponse(404, '', null)]) {
      rerender(<RequestIdNote error={error} />);
      expect(number()).toBeNull();
    }
  });

  it('is that of the data once a link has failed, and not of another request', async () => {
    const answer = (status: number, id: string) =>
      new Response('', { status, headers: { 'X-Request-Id': id } });
    const answers = [answer(500, 'draft1234'), answer(200, 'fine12345'), answer(500, 'data12345')];
    vi.stubGlobal('fetch', async () => answers.shift()!);
    rememberFailedRequests();
    const { unmount } = render(<RequestIdNote error={broken} />);
    await window.fetch('/work/a1/draft', { method: 'POST' });
    await window.fetch('/projects.data');
    unmount();
    const first = render(<RequestIdNote error={broken} />);
    expect(number()).toBeNull();
    first.unmount();
    await window.fetch(new URL('http://localhost/projects/a.data?_routes=x'));
    render(<RequestIdNote error={broken} />);
    expect(number()).toBe('data12345');
  });
});
