import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ProjectWebhook, { type loader as oneLoader } from '~/routes/project-webhook';
import ProjectWebhooks, { type loader as listLoader } from '~/routes/project-webhooks';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type ListData = Awaited<ReturnType<typeof listLoader>>;
type OneData = Awaited<ReturnType<typeof oneLoader>>;

const at = new Date('2026-12-20T10:00:00Z');
const hook = {
  id: 'w1',
  url: `https://hooks.example.test/${'a-long-path/'.repeat(12)}`,
  events: ['task.completed', 'batch.completed'],
  enabled: true,
  gaveUpAt: null,
  failingSince: null,
  createdAt: at,
  createdBy: { name: 'Priya' },
};

const openList = (over: Partial<ListData> = {}, action?: () => unknown) =>
  renderPage({
    path: '/projects/:projectId/webhooks',
    url: '/projects/p1/webhooks',
    Component: ProjectWebhooks,
    loaderData: { projectId: 'p1', hasKey: true, webhooks: [], ...over } satisfies ListData,
    action,
    inProject: true,
  });

const attempt = { id: 'd1', at, ok: false, statusCode: 500, error: 'It failed.', ms: 12 };
const message: OneData['messages'][number] = {
  id: 'm1',
  event: 'task.completed',
  subject: 'task row-1',
  state: 'FAILED',
  attempts: 1,
  createdAt: at,
  nextAttemptAt: null,
  deliveries: [attempt],
};

const openOne = (over: Partial<OneData> = {}, action?: (args: { request: Request }) => unknown) =>
  renderPage({
    path: '/projects/:projectId/webhooks/:webhookId',
    url: '/projects/p1/webhooks/w1',
    Component: ProjectWebhook,
    loaderData: {
      projectId: 'p1',
      hasKey: true,
      webhook: { ...hook, secretReadable: true },
      messages: [],
      info: { page: 1, pageCount: 1, pageSize: 20, skip: 0, take: 20, total: 0 },
      ...over,
    } satisfies OneData,
    action,
    inProject: true,
  });

afterEach(() => vi.restoreAllMocks());

describe('the list of webhooks', () => {
  it('says that nothing leaves the server before there is one', async () => {
    openList();
    expect(await screen.findByText('No webhooks yet')).toBeTruthy();
    const group = screen.getByRole('group', { name: 'Send when' });
    expect(within(group).getAllByRole('checkbox')).toHaveLength(3);
    await expectAccessible();
  });

  it('shows each with its state, and the form cannot be sent without a key', async () => {
    openList({
      hasKey: false,
      webhooks: [
        { ...hook, lastDeliveredAt: at, waiting: 2 },
        { ...hook, id: 'w2', enabled: false, gaveUpAt: at, lastDeliveredAt: null, waiting: 0 },
      ],
    });
    expect(await screen.findByText('Turned off after failures')).toBeTruthy();
    expect(screen.getByText(/2 waiting/)).toBeTruthy();
    expect(screen.getByText('TOTP_KEY')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add the webhook' })).toHaveProperty(
      'disabled',
      true,
    );
    await expectAccessible();
  });

  it('shows the secret of a new one once', async () => {
    openList({}, () => ({ made: { id: 'w9', secret: 'whsec_abc' } }));
    fireEvent.change(await screen.findByLabelText('Address'), {
      target: { value: 'https://hooks.example.test/' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add the webhook' }));
    expect(await screen.findByText('whsec_abc')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open the new webhook/ }).getAttribute('href')).toBe(
      '/projects/p1/webhooks/w9',
    );
    // the form is empty for the next one
    expect(screen.getByLabelText('Address')).toHaveProperty('value', '');
    await expectAccessible();
  });

  it('keeps what was typed when it is refused, with the reason at the field', async () => {
    openList({}, () => ({
      errors: { url: 'The address must start with https://.' },
      values: { url: 'http://hooks.example.test/', events: ['batch.completed'] },
    }));
    fireEvent.change(await screen.findByLabelText('Address'), {
      target: { value: 'http://hooks.example.test/' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add the webhook' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/must start with https/);
    expect(screen.getByLabelText('Address')).toHaveProperty('value', 'http://hooks.example.test/');
  });
});

describe('one webhook', () => {
  it('lists its deliveries with every attempt', async () => {
    openOne({
      messages: [
        message,
        { ...message, id: 'm2', state: 'WAITING', nextAttemptAt: at, subject: 'task row-2' },
        { ...message, id: 'm3', event: 'test', subject: '', state: 'DELIVERED', deliveries: [] },
      ],
    });
    expect(await screen.findByText('Did not arrive')).toBeTruthy();
    expect(screen.getByText(/next try 20 Dec/)).toBeTruthy();
    expect(screen.getAllByText(/status 500 · 12 ms/)).toHaveLength(2);
    // only what is finished and is no test can be sent again
    expect(screen.getAllByRole('button', { name: /^Send again/ })).toHaveLength(1);
    await expectAccessible();
  });

  it('posts what its buttons say', async () => {
    const posts: Array<Record<string, FormDataEntryValue>> = [];
    openOne({ messages: [message] }, async ({ request }) => {
      posts.push(Object.fromEntries(await request.formData()));
      return { message: 'Done.' };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(await screen.findByText('Done.')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Send again/ })).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Send again/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts).toMatchObject([{ intent: 'test' }, { intent: 'again', messageId: 'm1' }]);
  });

  it('asks before it deletes', async () => {
    const action = vi.fn(() => null);
    openOne({}, action);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the webhook' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  it('says why nothing is sent any more', async () => {
    openOne({
      webhook: { ...hook, enabled: false, gaveUpAt: at, secretReadable: false },
      messages: [message],
    });
    expect(await screen.findByText(/for a day no request arrived/)).toBeTruthy();
    expect(screen.getByText(/The secret of this webhook cannot be read/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Send again/ })).toHaveProperty('disabled', true);
    await expectAccessible();
  });
});
