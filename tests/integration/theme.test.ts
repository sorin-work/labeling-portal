import { beforeEach, describe, expect, it } from 'vitest';

import type { SearchResult } from '~/domain/search';
import { action as accountAction } from '~/routes/account';
import { loader as layoutLoader } from '~/routes/app-layout';
import { loader as notFoundLoader } from '~/routes/not-found';
import { loader as searchLoader } from '~/routes/search';
import { action as themeAction, loader as themeLoader } from '~/routes/theme';

import {
  cookieFor,
  createMember,
  createOrg,
  locationOf,
  makeRequest,
  payload,
  prisma,
  resetDb,
  run,
  statusOf,
} from './helpers';

const save = (cookie: string | undefined, theme: string, headers?: Record<string, string>) =>
  run(themeAction, makeRequest('/theme', { cookie, form: { theme }, headers }));
const themeOf = async (cookie: string) =>
  payload<{ theme: string }>(await run(layoutLoader, makeRequest('/', { cookie }))).theme;

describe('light or dark', () => {
  beforeEach(resetDb);

  it('is as the system has it until somebody chooses, and is theirs alone', async () => {
    const org = await createOrg();
    const ann = await createMember(org.id, 'ANNOTATOR');
    const ben = await createMember(org.id, 'ANNOTATOR');
    const [cookie, other] = [await cookieFor(ann, org.id), await cookieFor(ben, org.id)];
    expect(await themeOf(cookie)).toBe('SYSTEM');
    expect(statusOf(await save(cookie, 'DARK'))).toBe(200);
    expect(await themeOf(cookie)).toBe('DARK');
    expect(await themeOf(other)).toBe('SYSTEM');
    // in every browser they sign in with
    expect(await themeOf(await cookieFor(ann, org.id))).toBe('DARK');
    await save(cookie, 'SYSTEM');
    expect(await themeOf(cookie)).toBe('SYSTEM');
  });

  it('is open to clients, and to somebody who has to set up the second step first', async () => {
    const org = await createOrg();
    const client = await cookieFor(await createMember(org.id, 'CLIENT'), org.id);
    expect(statusOf(await save(client, 'DARK'))).toBe(200);
    expect(await themeOf(client)).toBe('DARK');
    const admin = await cookieFor(await createMember(org.id, 'ADMIN'), org.id);
    await prisma.organization.update({ where: { id: org.id }, data: { twoStepRequired: true } });
    expect(statusOf(await save(admin, 'LIGHT'))).toBe(200);
  });

  it('refuses anything else, other sites, and who is not signed in', async () => {
    const org = await createOrg();
    const cookie = await cookieFor(await createMember(org.id, 'ANNOTATOR'), org.id);
    for (const wrong of ['', 'dark', 'BLUE']) {
      expect(statusOf(await save(cookie, wrong)), wrong).toBe(400);
    }
    expect(statusOf(await save(cookie, 'DARK', { Origin: 'https://elsewhere.test' }))).toBe(403);
    expect(locationOf(await save(undefined, 'DARK'))).toMatch(/^\/login/);
    expect(await themeOf(cookie)).toBe('SYSTEM');
    expect(locationOf(await run(themeLoader, makeRequest('/theme')))).toBe('/account');
    // no way in through the account page either
    const form = { intent: 'theme', theme: 'DARK' };
    expect(statusOf(await run(accountAction, makeRequest('/account', { cookie, form })))).toBe(400);
  });

  it('holds on the page for a wrong address too', async () => {
    const org = await createOrg();
    const cookie = await cookieFor(await createMember(org.id, 'ANNOTATOR'), org.id);
    await save(cookie, 'DARK');
    const mine = await run(notFoundLoader, makeRequest('/nope', { cookie }));
    expect([statusOf(mine), payload(mine)]).toEqual([404, { theme: 'DARK' }]);
    const signedOut = await run(notFoundLoader, makeRequest('/nope'));
    expect([statusOf(signedOut), payload(signedOut)]).toEqual([404, { theme: 'SYSTEM' }]);
  });

  it('is found by the search, for everybody, without the one they have', async () => {
    const org = await createOrg();
    for (const role of ['ANNOTATOR', 'CLIENT'] as const) {
      const cookie = await cookieFor(await createMember(org.id, role), org.id);
      const find = async (q: string) => {
        const result = await run(searchLoader, makeRequest(`/search?q=${q}`, { cookie }));
        const { results } = (await (result as Response).json()) as { results: SearchResult[] };
        return results.filter((r) => r.to === '/theme');
      };
      expect(await find('dark mode')).toEqual([
        { group: 'you', label: 'Dark theme', to: '/theme', post: { theme: 'DARK' } },
      ]);
      expect((await find('theme')).map((r) => r.label)).toEqual(['Light theme', 'Dark theme']);
      // nobody asked
      expect(await find('')).toEqual([]);
      await save(cookie, 'DARK');
      expect((await find('theme')).map((r) => r.label)).toEqual([
        'Light theme',
        'Light or dark as my system has it',
      ]);
    }
  });
});
