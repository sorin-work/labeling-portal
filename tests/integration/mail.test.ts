import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { MAIL_SUBJECTS } from '~/domain/mail';
import { NOTIFICATION_KINDS, type NotificationKind } from '~/domain/notifications';
import { authenticate, getCurrentUser } from '~/lib/auth.server';
import { hashToken } from '~/lib/tokens.server';
import { MAIL_ATTEMPTS } from '~/models/mail.server';
import { runDueJobs } from '~/models/jobs.server';
import { addDailyJobs } from '~/lib/jobs.server';
import { JOB_HANDLERS } from '~/models/jobs.server';
import { notify } from '~/models/notifications.server';
import { removePerson, setPassword } from '~/models/people.server';
import { recordReview } from '~/models/reviews.server';
import { action as accountAction, loader as accountLoader } from '~/routes/account';
import { action as forgotAction, loader as forgotLoader } from '~/routes/forgot-password';
import { action as loginAction, loader as loginLoader } from '~/routes/login';
import { action as peopleAction, loader as peopleLoader } from '~/routes/people';
import { action as setAction, loader as setLoader } from '~/routes/set-password';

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
import { TestSmtp } from './smtp-server';

const smtp = new TestSmtp();
let port = 0;
const env = { ...process.env };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BASE = 'https://labels.example.test';

const later = (ms: number) => new Date(Date.now() + ms);
/** Runs everything due at `at`, and what those jobs add. */
async function work(at = later(5 * MINUTE)) {
  while ((await runDueJobs(at, { clock: () => at })).taken > 0);
}
const linkIn = (text: string) => new RegExp(`${BASE}/set-password\\?token=\\S+`).exec(text)?.[0];
const pathOf = (link: string) => link.slice(BASE.length);

beforeAll(async () => {
  port = await smtp.start();
});
afterAll(() => smtp.stop());

beforeEach(async () => {
  await resetDb();
  smtp.reset();
  process.env.SMTP_URL = `smtp://127.0.0.1:${port}`;
  process.env.SMTP_ALLOW_PLAIN = 'true';
  process.env.MAIL_FROM = 'Acme Labels <labels@example.test>';
  process.env.PUBLIC_URL = `${BASE}/`;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

const forgot = (email: string, clientAddress = '203.0.113.1') =>
  run(forgotAction, makeRequest('/forgot-password', { form: { email } }), {}, { clientAddress });
const openLink = async (link: string, cookie?: string) =>
  payload<{ link: { email: string; invited: boolean; signedInAs: string | null } | null }>(
    await run(setLoader, makeRequest(pathOf(link), { cookie })),
  ).link;
const setIt = (link: string, password = 'brand-new-1', cookie?: string) =>
  run(setAction, makeRequest(pathOf(link), { cookie, form: { password, confirm: password } }));

async function resetLink(email: string) {
  smtp.mails = [];
  await forgot(email);
  await work();
  return linkIn(smtp.mails[0].text)!;
}

describe('without a mail server', () => {
  beforeEach(() => {
    delete process.env.SMTP_URL;
  });

  it('shows none of it and queues nothing', async () => {
    const org = await createOrg();
    const admin = await createMember(org.id, 'ADMIN');
    const cookie = await cookieFor(admin, org.id);
    expect(payload(await run(loginLoader, makeRequest('/login')))).toMatchObject({ mail: false });
    expect(statusOf(await run(forgotLoader, makeRequest('/forgot-password')))).toBe(404);
    expect(statusOf(await forgot(admin.email))).toBe(404);
    expect(statusOf(await run(setLoader, makeRequest('/set-password?token=x')))).toBe(404);
    expect(statusOf(await run(setAction, makeRequest('/set-password?token=x', { form: {} })))).toBe(
      404,
    );
    expect(payload(await run(accountLoader, makeRequest('/account', { cookie })))).toMatchObject({
      mail: null,
    });
    expect(payload(await run(peopleLoader, makeRequest('/people', { cookie })))).toMatchObject({
      mail: null,
    });
    // asked for an invitation anyway: the password is still needed
    const add = await run(
      peopleAction,
      makeRequest('/people', {
        cookie,
        form: {
          intent: 'add',
          how: 'invite',
          name: 'Ann',
          email: 'a@example.test',
          role: 'ANNOTATOR',
        },
      }),
    );
    expect(statusOf(add)).toBe(400);
    await notify(prisma, [
      { userId: admin.id, orgId: org.id, kind: 'comment.mention', link: '/comments/1' },
    ]);
    expect(await prisma.notification.count()).toBe(1);
    expect(await prisma.mailNotice.count()).toBe(0);
    expect(await prisma.job.count()).toBe(0);
  });

  it('tells an admin what is missing when only the server is set', async () => {
    const org = await createOrg();
    const admin = await createMember(org.id, 'ADMIN');
    const cookie = await cookieFor(admin, org.id);
    process.env.SMTP_URL = `smtp://127.0.0.1:${port}`;
    const reason = async () =>
      payload<{ mail: { on: boolean; reason?: string } }>(
        await run(peopleLoader, makeRequest('/people', { cookie })),
      ).mail.reason;
    expect(await reason()).toBeUndefined();
    delete process.env.PUBLIC_URL;
    expect(await reason()).toContain('PUBLIC_URL');
    expect(statusOf(await run(forgotLoader, makeRequest('/forgot-password')))).toBe(404);
    delete process.env.MAIL_FROM;
    expect(await reason()).toContain('MAIL_FROM');
    process.env.SMTP_URL = 'mail:secret-password@host';
    expect(await reason()).toContain('SMTP_URL');
    expect(await reason()).not.toContain('secret-password');
  });
});

describe('a forgotten password', () => {
  async function setup() {
    const org = await createOrg('Acme');
    const user = await createMember(org.id, 'ANNOTATOR', {
      email: 'ann@example.test',
      password: 'old-password',
    });
    return { org, user };
  }

  it('answers an unknown address like a known one, and mails only the known one', async () => {
    await setup();
    const find = vi.spyOn(prisma.user, 'findUnique');
    const known = await forgot(' Ann@Example.test ');
    const unknown = await forgot('nobody@example.test');
    expect(known).toEqual(unknown);
    expect(statusOf(known)).toBe(200);
    // the same work for both: no lookup, one row each
    expect(find).not.toHaveBeenCalled();
    const jobs = await prisma.job.findMany({ orderBy: { id: 'asc' } });
    expect(jobs.map((j) => j.kind)).toEqual(['mail-reset', 'mail-reset']);

    await work();
    expect(smtp.mails.map((m) => m.to)).toEqual([['ann@example.test']]);
    // the address somebody typed is kept no longer than needed
    expect(await prisma.job.count()).toBe(0);
  });

  it('sets the password with the link once, and ends every session', async () => {
    const { org, user } = await setup();
    const cookie = await cookieFor(user, org.id, 0);
    const link = await resetLink(user.email);
    // only the hash is in the database
    const token = new URL(link).searchParams.get('token')!;
    const row = await prisma.mailToken.findFirstOrThrow();
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(await prisma.job.findMany())).not.toContain(token);

    // opening it, as a virus scanner does, uses nothing up
    expect(await openLink(link)).toMatchObject({ email: user.email, invited: false });
    expect(await openLink(link)).not.toBeNull();
    // nor does a password that is refused
    expect(statusOf(await setIt(link, 'short'))).toBe(400);

    const done = await setIt(link);
    expect(locationOf(done)).toBe('/login?password=set');
    expect(await authenticate(user.email, 'brand-new-1')).not.toBeNull();
    expect(await authenticate(user.email, 'old-password')).toBeNull();
    expect(await getCurrentUser(makeRequest('/', { cookie }))).toBeNull();

    expect(statusOf(await setIt(link, 'another-one-2'))).toBe(410);
    expect(await openLink(link)).toBeNull();
    expect(await authenticate(user.email, 'another-one-2')).toBeNull();
    const entry = await prisma.activity.findFirstOrThrow();
    expect(entry).toMatchObject({ orgId: org.id, actorId: user.id });
    expect(describeActivity(entry.action, entry.detail)).toBe(
      'set a new password with a link from a mail',
    );
  });

  it('lets one of two posts of the same link win', async () => {
    const { user } = await setup();
    const link = await resetLink(user.email);
    const answers = await Promise.all([setIt(link, 'first-one-1'), setIt(link, 'second-one-2')]);
    expect(answers.map(statusOf).sort()).toEqual([302, 410]);
    const { sessionVersion } = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(sessionVersion).toBe(1);
  });

  it('refuses a link that is too old', async () => {
    const { user } = await setup();
    const link = await resetLink(user.email);
    await prisma.mailToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await openLink(link)).toBeNull();
    expect(statusOf(await setIt(link))).toBe(410);
    expect(await authenticate(user.email, 'old-password')).not.toBeNull();
  });

  it('works for an hour', async () => {
    const { user } = await setup();
    await resetLink(user.email);
    const row = await prisma.mailToken.findFirstOrThrow();
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(HOUR);
  });

  it('is ended by a password change, by signing out everywhere and by another link', async () => {
    const { org, user } = await setup();
    const admin = await createMember(org.id, 'ADMIN');
    const byAdmin = await resetLink(user.email);
    await setPassword(org.id, admin.id, user.id, 'from-the-admin');
    expect(await openLink(byAdmin)).toBeNull();
    expect(statusOf(await setIt(byAdmin))).toBe(410);

    const own = await resetLink(user.email);
    const cookie = await cookieFor(user, org.id, 1);
    await run(accountAction, makeRequest('/account', { cookie, form: { intent: 'sessions' } }));
    expect(await openLink(own)).toBeNull();

    const first = await resetLink(user.email);
    await forgot(user.email);
    // the hour is used up: the first one still works
    expect(await openLink(first)).not.toBeNull();
    await prisma.rateLimitHit.deleteMany();
    const second = await resetLink(user.email);
    expect(await openLink(first)).not.toBeNull();
    expect(statusOf(await setIt(second))).toBe(302);
    expect(await openLink(first)).toBeNull();
  });

  it('sets the password of its own person, whoever is signed in', async () => {
    const { org, user } = await setup();
    const other = await createMember(org.id, 'ADMIN', { password: 'other-password' });
    const cookie = await cookieFor(other, org.id, 0);
    const link = await resetLink(user.email);
    expect(await openLink(link, cookie)).toMatchObject({
      email: user.email,
      signedInAs: other.email,
    });
    const done = (await setIt(link, 'brand-new-1', cookie)) as Response;
    expect(done.headers.get('Set-Cookie')).toContain('Expires=Thu, 01 Jan 1970');
    expect(await authenticate(other.email, 'other-password')).not.toBeNull();
    expect(await authenticate(user.email, 'brand-new-1')).not.toBeNull();
  });

  it('refuses tokens it never made', async () => {
    const { user } = await setup();
    await resetLink(user.email);
    const row = await prisma.mailToken.findFirstOrThrow();
    // the hash from a stolen dump is no token
    for (const token of ['', 'x', row.tokenHash, row.id, 'y'.repeat(5000)])
      expect(await openLink(`${BASE}/set-password?token=${token}`)).toBeNull();
  });

  it('still asks for the second step', async () => {
    const { user } = await setup();
    await prisma.user.update({
      where: { id: user.id },
      data: { totpEnabledAt: new Date(), totpSecret: 'sealed' },
    });
    const done = (await setIt(await resetLink(user.email))) as Response;
    // no session comes with it
    const cookie = done.headers.get('Set-Cookie')!.split(';')[0];
    expect(await getCurrentUser(makeRequest('/', { cookie }))).toBeNull();
    const signIn = (await run(
      loginAction,
      makeRequest('/login', { form: { email: user.email, password: 'brand-new-1' } }),
    )) as Response;
    expect(locationOf(signIn)).toBe('/login/two-step');
    const pending = signIn.headers.get('Set-Cookie')!.split(';')[0];
    expect(await getCurrentUser(makeRequest('/', { cookie: pending }))).toBeNull();
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.totpEnabledAt).not.toBeNull();
  });

  it('is limited per email and client address, the same for every email', async () => {
    await setup();
    for (const email of ['ann@example.test', 'nobody@example.test']) {
      for (let i = 0; i < 5; i += 1) expect(statusOf(await forgot(email))).toBe(200);
      expect(statusOf(await forgot(email))).toBe(429);
      // from elsewhere the answer is the usual one
      expect(statusOf(await forgot(email, '203.0.113.2'))).toBe(200);
    }
    // three mails an hour, wherever they were asked for
    await work();
    expect(smtp.mails).toHaveLength(3);
  });

  it('is limited per client address over all emails', async () => {
    for (let i = 0; i < 30; i += 1) expect(statusOf(await forgot(`n${i}@example.test`))).toBe(200);
    expect(statusOf(await forgot('n30@example.test'))).toBe(429);
    expect(statusOf(await forgot('n30@example.test', '203.0.113.2'))).toBe(200);
  });

  it('takes one plain address and nothing else', async () => {
    for (const email of [
      '',
      'ann',
      'ann@example.test,eve@example.test',
      'a@b.test\r\nBcc: c@d.test',
    ])
      expect(statusOf(await forgot(email)), email).toBe(400);
    expect(await prisma.job.count()).toBe(0);
  });

  it('sends nothing to someone who is in no organisation, or hours too late', async () => {
    const { org, user } = await setup();
    const admin = await createMember(org.id, 'ADMIN');
    await forgot(admin.email);
    await work(later(2 * HOUR));
    await removePerson(org.id, admin.id, user.id);
    await forgot(user.email);
    await work();
    expect(smtp.mails).toEqual([]);
    expect(await prisma.mailToken.count()).toBe(0);
  });
});

describe('an invitation', () => {
  async function setup(name = 'Acme') {
    const org = await createOrg(name);
    const admin = await createMember(org.id, 'ADMIN');
    return { org, admin, cookie: await cookieFor(admin, org.id) };
  }
  const people = (cookie: string, form: Record<string, string>) =>
    run(peopleAction, makeRequest('/people', { cookie, form }));
  const invite = (cookie: string, email = 'new@example.test', name = 'New Person') =>
    people(cookie, { intent: 'add', how: 'invite', name, email, role: 'REVIEWER' });
  const inviteOf = async (cookie: string, email = 'new@example.test') =>
    payload<{ people: Array<{ email: string; invite: { state: string; error?: string } | null }> }>(
      await run(peopleLoader, makeRequest('/people', { cookie })),
    ).people.find((p) => p.email === email)?.invite;

  it('adds the person and mails a link that sets the first password', async () => {
    const { org, cookie } = await setup();
    expect(statusOf(await invite(cookie))).toBe(200);
    expect(await inviteOf(cookie)).toMatchObject({ state: 'waiting' });
    await work();
    expect(await inviteOf(cookie)).toMatchObject({ state: 'open' });

    const [mail] = smtp.mails;
    expect(mail).toMatchObject({ from: 'labels@example.test', to: ['new@example.test'] });
    expect(mail.headers).toMatchObject({
      from: 'Acme Labels <labels@example.test>',
      to: 'new@example.test',
      subject: MAIL_SUBJECTS.invite,
      'auto-submitted': 'auto-generated',
    });
    expect(mail.text).toContain('“Acme”');
    // no other name, no role
    expect(mail.text).not.toMatch(/New Person|reviewer/i);

    const link = linkIn(mail.text)!;
    expect(await openLink(link)).toMatchObject({ invited: true });
    expect(locationOf(await setIt(link))).toBe('/login?password=set');
    const signedIn = await authenticate('new@example.test', 'brand-new-1');
    expect(signedIn?.membership).toMatchObject({ orgId: org.id, role: 'REVIEWER' });
    expect(await inviteOf(cookie)).toBeNull();
    const said = (await prisma.activity.findMany({ orderBy: { createdAt: 'asc' } })).map((a) =>
      describeActivity(a.action, a.detail),
    );
    expect(said.sort()).toEqual([
      'added New Person as reviewer and sent an invitation',
      'took up the invitation and set a password',
    ]);
  });

  it('puts no name anybody typed into a header', async () => {
    const evil = 'Acme\r\nBcc: eve@example.test\r\n\r\nhttps://evil.test';
    const { cookie } = await setup(evil);
    await invite(cookie, 'new@example.test', 'New\r\nBcc: eve@example.test');
    await work();
    const [mail] = smtp.mails;
    expect(mail.to).toEqual(['new@example.test']);
    expect(Object.keys(mail.headers).sort()).toEqual([
      'auto-submitted',
      'content-transfer-encoding',
      'content-type',
      'date',
      'from',
      'message-id',
      'mime-version',
      'subject',
      'to',
    ]);
    expect(mail.text).toContain('“Acme Bcc: eve@example.test https evil.test”');
  });

  it('refuses an account whose address is more than one', async () => {
    const { org, admin, cookie } = await setup();
    const odd = await createMember(org.id, 'REVIEWER', {
      email: 'a@example.test,eve@example.test',
    });
    await prisma.user.update({ where: { id: odd.id }, data: { invitePending: true } });
    await people(cookie, { intent: 'invite', userId: odd.id });
    await work();
    expect(smtp.mails).toEqual([]);
    expect(await inviteOf(cookie, odd.email)).toMatchObject({ state: 'failed' });
    expect(admin.id).toBeTruthy();
  });

  it('tells someone with an account to sign in, without a link that sets a password', async () => {
    const { cookie } = await setup();
    const elsewhere = await createOrg('Elsewhere');
    await createMember(elsewhere.id, 'ANNOTATOR', { email: 'new@example.test' });
    await invite(cookie);
    await work();
    expect(smtp.mails[0].headers.subject).toBe(MAIL_SUBJECTS.welcome);
    expect(linkIn(smtp.mails[0].text)).toBeUndefined();
    expect(await prisma.mailToken.count()).toBe(0);
    expect(await authenticate('new@example.test', 'password123')).not.toBeNull();
  });

  it('goes out again on request, five times an hour at most', async () => {
    const { cookie } = await setup();
    await invite(cookie);
    const { id } = await prisma.user.findUniqueOrThrow({ where: { email: 'new@example.test' } });
    // two clicks before the first one is out are one mail
    expect(statusOf(await people(cookie, { intent: 'invite', userId: id }))).toBe(200);
    await work();
    expect(smtp.mails).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) {
      expect(statusOf(await people(cookie, { intent: 'invite', userId: id }))).toBe(200);
      await work();
    }
    expect(smtp.mails).toHaveLength(4);
    expect(statusOf(await people(cookie, { intent: 'invite', userId: id }))).toBe(400);
    // whoever has a password needs none
    await setIt(linkIn(smtp.mails[0].text)!);
    await prisma.rateLimitHit.deleteMany();
    expect(statusOf(await people(cookie, { intent: 'invite', userId: id }))).toBe(400);
  });

  it('is only for admins, and only for people of their own organisation', async () => {
    const { cookie } = await setup();
    await invite(cookie);
    const { id } = await prisma.user.findUniqueOrThrow({ where: { email: 'new@example.test' } });
    const other = await createOrg('Other');
    const stranger = await cookieFor(await createMember(other.id, 'ADMIN'), other.id);
    expect(statusOf(await people(stranger, { intent: 'invite', userId: id }))).toBe(400);
    const manager = await cookieFor(await createMember(other.id, 'PROJECT_MANAGER'), other.id);
    expect(statusOf(await invite(manager, 'x@example.test'))).toBe(403);
    await work();
    expect(smtp.mails).toHaveLength(1);
  });

  it('is not sent to someone who was removed again, and their link is dead', async () => {
    const { org, admin, cookie } = await setup();
    await invite(cookie);
    await work();
    const link = linkIn(smtp.mails[0].text)!;
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'new@example.test' } });
    await people(cookie, { intent: 'invite', userId: user.id });
    await removePerson(org.id, admin.id, user.id);
    await work();
    expect(smtp.mails).toHaveLength(1);
    expect(await openLink(link)).toBeNull();
  });

  it('shows the admin why a mail did not go out, in words of our own', async () => {
    const { org, cookie } = await setup();
    smtp.refuse = (command) =>
      command.startsWith('RCPT') ? '550 no such person new@example.test here' : null;
    await invite(cookie);
    await work();
    // refused for good: not tried again
    const job = await prisma.job.findFirstOrThrow();
    expect(job).toMatchObject({ attempts: 1, lastError: expect.stringContaining('code 550') });
    expect(job.failedAt).not.toBeNull();
    const shown = await inviteOf(cookie);
    expect(shown).toMatchObject({ state: 'failed' });
    expect(shown?.error).not.toContain('new@example.test');
    const view = payload<{ mail: { trouble: { again: boolean } } }>(
      await run(peopleLoader, makeRequest('/people', { cookie })),
    );
    expect(view.mail.trouble).toMatchObject({ again: false });

    // another organisation is told nothing
    const other = await createOrg('Other');
    const stranger = await cookieFor(await createMember(other.id, 'ADMIN'), other.id);
    expect(
      payload(await run(peopleLoader, makeRequest('/people', { cookie: stranger }))),
    ).toMatchObject({ mail: { trouble: null } });
    expect(org.id).not.toBe(other.id);
  });

  it('tries again when the server is busy', async () => {
    const { cookie } = await setup();
    smtp.refuse = (command) => (command.startsWith('MAIL') ? '451 later' : null);
    await invite(cookie);
    await runDueJobs(later(MINUTE));
    expect(await inviteOf(cookie)).toMatchObject({
      state: 'waiting',
      error: 'The mail server did not take the mail (code 451).',
    });
    smtp.refuse = null;
    await work();
    expect(smtp.mails).toHaveLength(1);
    expect(linkIn(smtp.mails[0].text)).toBeDefined();
    expect(await inviteOf(cookie)).toMatchObject({ state: 'open' });
  });

  it('signs in at the server, and sends nothing in the clear unless that is allowed', async () => {
    const { cookie } = await setup();
    process.env.SMTP_URL = `smtp://ann:p%40ss@127.0.0.1:${port}`;
    delete process.env.SMTP_ALLOW_PLAIN;
    await invite(cookie);
    await runDueJobs(later(MINUTE));
    expect(smtp.logins).toEqual([]);
    expect(smtp.mails).toEqual([]);
    const job = await prisma.job.findFirstOrThrow();
    expect(job.maxAttempts).toBe(MAIL_ATTEMPTS);
    expect(job.lastError).toContain('encryption');
    process.env.SMTP_ALLOW_PLAIN = 'true';
    await work();
    expect(smtp.logins).toEqual([{ user: 'ann', password: 'p@ss' }]);
    expect(smtp.mails).toHaveLength(1);
  });

  it('still takes a password the admin types, and then sends nothing', async () => {
    const { cookie } = await setup();
    await people(cookie, {
      intent: 'add',
      how: 'password',
      name: 'New Person',
      email: 'new@example.test',
      role: 'ANNOTATOR',
      password: 'typed-by-hand',
    });
    await work();
    expect(smtp.mails).toEqual([]);
    expect(await inviteOf(cookie)).toBeNull();
    expect(await authenticate('new@example.test', 'typed-by-hand')).not.toBeNull();
  });
});

describe('notices', () => {
  const SECRET = 'SECRET';
  async function setup() {
    const org = await createOrg('Acme');
    const user = await createMember(org.id, 'ANNOTATOR', { email: 'ann@example.test' });
    const project = await createTestProject(org.id, { name: 'Sentiment' });
    return { org, user, project };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;
  const tell = (s: Setup, kind: NotificationKind, link = '/comments/c1') =>
    notify(prisma, [
      {
        userId: s.user.id,
        orgId: s.org.id,
        projectId: s.project.id,
        kind,
        link,
        // everything a kind may carry, and none of it may leave the app
        detail: {
          projectName: 'Sentiment',
          actorName: `Actor ${SECRET}`,
          position: 987654,
          ref: `REF-${SECRET}`,
          outcome: 'OVERTURNED',
          from: 0.123,
          to: 0.987,
          name: `Name ${SECRET}`,
          what: `what ${SECRET}`,
          message: `Message ${SECRET}`,
          userName: `Person ${SECRET}`,
          host: `${SECRET}.example.test`,
          dueDate: '2031-01-09',
          proposal: { kind: 'review_all' },
        },
      },
    ]);
  const choose = (s: Setup, choices: Record<string, string>) =>
    prisma.user.update({ where: { id: s.user.id }, data: { mailChoices: choices } });
  const all = (choice: string) =>
    Object.fromEntries(Object.keys(NOTIFICATION_KINDS).map((kind) => [kind, choice]));

  it('say that something happened and where, for every kind, and nothing else', async () => {
    const s = await setup();
    await choose(s, all('now'));
    for (const kind of Object.keys(NOTIFICATION_KINDS) as NotificationKind[]) {
      smtp.mails = [];
      await tell(s, kind);
      await work();
      if (kind === 'gold.rescored') {
        expect(smtp.mails, kind).toEqual([]);
        continue;
      }
      expect(smtp.mails, kind).toHaveLength(1);
      const [mail] = smtp.mails;
      expect(mail.headers.subject).toBe(MAIL_SUBJECTS.notice);
      // pay is not of one project
      if (!kind.startsWith('pay.')) expect(mail.text).toContain('“Sentiment”');
      expect(mail.text).toContain(`${BASE}/comments/c1`);
      expect(mail.raw + mail.text).not.toMatch(
        /SECRET|987654|gold|score|0\.123|0\.987|12%|99%|2031|overturned/i,
      );
    }
    expect(await prisma.mailNotice.count()).toBe(0);
  });

  it('come from a real send-back without its feedback', async () => {
    const s = await setup();
    const reviewer = await createMember(s.org.id, 'REVIEWER', { name: 'Rafael Reviewer' });
    await addToProject(s.project.id, s.user, reviewer);
    await createTasks(s.project.id, [{ text: 'the task text' }]);
    const work1 = await submitWork(s.project, s.user.id, { labels: ['positive'] });
    await choose(s, { 'review.sent_back': 'now' });
    const result = await recordReview(work1.id, reviewer.id, {
      decision: 'SEND_BACK',
      feedback: 'please look at the irony',
      qaScore: 2,
    } as never);
    expect(result).toMatchObject({ ok: true });
    await work();
    const [mail] = smtp.mails;
    expect(mail.to).toEqual(['ann@example.test']);
    expect(mail.text).toContain('Work of yours in “Sentiment” was sent back');
    expect(mail.text).toContain(`${BASE}/my-work/${work1.id}`);
    expect(mail.text).not.toMatch(/irony|the task text|positive|Rafael/);
  });

  it('are one mail for a burst, and none for what was read meanwhile', async () => {
    const s = await setup();
    await choose(s, all('now'));
    await tell(s, 'comment.reply', '/comments/1');
    await tell(s, 'comment.reply', '/comments/2');
    await tell(s, 'comment.mention', '/comments/3');
    // not before the others had their time
    await runDueJobs(later(MINUTE));
    expect(smtp.mails).toEqual([]);
    await work();
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0].text).toContain('(2 times)');

    await tell(s, 'comment.mention');
    await prisma.notification.updateMany({ data: { readAt: new Date() } });
    await work();
    expect(smtp.mails).toHaveLength(1);
    expect(await prisma.mailNotice.count()).toBe(0);
  });

  it('are not in two mails when two jobs run at once', async () => {
    const s = await setup();
    await choose(s, all('now'));
    for (let i = 0; i < 6; i += 1) await tell(s, 'comment.reply');
    const at = later(5 * MINUTE);
    await Promise.all([
      runDueJobs(at, { workerId: 'a', limit: 3 }),
      runDueJobs(at, { workerId: 'b', limit: 3 }),
    ]);
    const counted = smtp.mails.reduce(
      (sum, mail) => sum + Number(/\((\d+) times\)/.exec(mail.text)?.[1] ?? 1),
      0,
    );
    expect(counted).toBe(6);
  });

  it('wait for the daily mail at the hour of the organisation', async () => {
    const s = await setup();
    const other = await createMember(s.org.id, 'ANNOTATOR', { email: 'ben@example.test' });
    await prisma.organization.update({ where: { id: s.org.id }, data: { mailHour: 9 } });
    await tell(s, 'review.sent_back', '/my-work/1');
    await tell(s, 'project.instructions', '/projects/1');
    await tell(s, 'review.fixed', '/my-work/2');
    await tell({ ...s, user: other }, 'claim.released', '/my-work');
    await work(later(HOUR));
    expect(smtp.mails).toEqual([]);

    const day = new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);
    const at = (time: string) => new Date(`${day}T${time}:00Z`);
    await addDailyJobs(JOB_HANDLERS, at('00:01'));
    await work(at('00:02'));
    await work(at('08:59'));
    expect(smtp.mails).toEqual([]);
    await work(at('09:01'));
    expect(smtp.mails.map((m) => m.to[0]).sort()).toEqual(['ann@example.test', 'ben@example.test']);
    const mail = smtp.mails.find((m) => m.to[0] === 'ann@example.test')!;
    expect(mail.headers['content-type']).toContain('text/plain');
    expect(mail.text).toContain('sent back');
    expect(mail.text).toContain('The instructions of “Sentiment” changed.');
    // off unless chosen
    expect(mail.text).not.toContain('was corrected');

    // once a day, also when another process starts later
    await addDailyJobs(JOB_HANDLERS, at('10:00'));
    await work(at('10:01'));
    expect(smtp.mails).toHaveLength(2);
  });

  it('follow what the person chose, also when they chose it after the event', async () => {
    const s = await setup();
    await choose(s, { 'comment.mention': 'off' });
    await tell(s, 'comment.mention');
    expect(await prisma.mailNotice.count()).toBe(0);
    await choose(s, {});
    await tell(s, 'comment.mention');
    expect(await prisma.mailNotice.count()).toBe(1);
    await choose(s, { 'comment.mention': 'off' });
    await work();
    expect(smtp.mails).toEqual([]);
    expect(await prisma.mailNotice.count()).toBe(0);
  });

  it('are only those for clients once somebody is a client', async () => {
    const s = await setup();
    await choose(s, all('now'));
    await prisma.membership.updateMany({ where: { userId: s.user.id }, data: { role: 'CLIENT' } });
    await tell(s, 'review.sent_back');
    await tell(s, 'comment.mention');
    await work();
    expect(smtp.mails).toEqual([]);
    await tell(s, 'client.batch_ready', '/client/projects/p1');
    await work();
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0].text).toContain('ready for you to look at');
    expect(await prisma.mailNotice.count()).toBe(0);
  });

  it('go to nobody who left, or who never took up the invitation', async () => {
    const s = await setup();
    const admin = await createMember(s.org.id, 'ADMIN');
    await choose(s, all('now'));
    await tell(s, 'comment.mention');
    await removePerson(s.org.id, admin.id, s.user.id);
    await work();
    expect(smtp.mails).toEqual([]);
    const pending = await createMember(s.org.id, 'ANNOTATOR');
    await prisma.user.update({ where: { id: pending.id }, data: { invitePending: true } });
    await tell({ ...s, user: pending }, 'comment.mention');
    expect(await prisma.mailNotice.count()).toBe(0);
  });

  it('are not queued by a change that is rolled back', async () => {
    const s = await setup();
    await prisma
      .$transaction(async (tx) => {
        await notify(tx, [
          { userId: s.user.id, orgId: s.org.id, kind: 'comment.mention', link: '/comments/1' },
        ]);
        expect(await tx.mailNotice.count()).toBe(1);
        throw new Error('no');
      })
      .catch(() => {});
    expect(await prisma.mailNotice.count()).toBe(0);
    expect(await prisma.job.count()).toBe(0);
  });

  it('are given up after a while, and what is left over is removed', async () => {
    const s = await setup();
    await choose(s, all('now'));
    smtp.refuse = (command) => (command.startsWith('MAIL') ? '451 later' : null);
    await tell(s, 'comment.mention');
    await work(later(5 * MINUTE));
    expect(await prisma.mailNotice.count()).toBe(1);
    const reset = await prisma.mailToken.create({
      data: {
        userId: s.user.id,
        purpose: 'RESET',
        tokenHash: 'h',
        sessionVersion: 0,
        expiresAt: new Date(),
      },
    });
    const end = later(9 * 24 * HOUR);
    await addDailyJobs(JOB_HANDLERS, end);
    await runDueJobs(end, { clock: () => end, limit: 100 });
    expect(await prisma.mailNotice.count()).toBe(0);
    expect(await prisma.mailToken.count({ where: { id: reset.id } })).toBe(0);
    // it is still in the app
    expect(await prisma.notification.count()).toBe(1);
  });
});

describe('the settings', () => {
  it('keep what a person chose, for the kinds of their role only', async () => {
    const org = await createOrg();
    const user = await createMember(org.id, 'ANNOTATOR');
    const cookie = await cookieFor(user, org.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { mailChoices: { 'webhook.off': 'daily' } },
    });
    const saved = await run(
      accountAction,
      makeRequest('/account', {
        cookie,
        form: {
          intent: 'mail',
          'mail:review.sent_back': 'now',
          'mail:comment.reply': 'off',
          'mail:comment.mention': 'nonsense',
          'mail:webhook.off': 'now',
          'mail:gold.rescored': 'now',
        },
      }),
    );
    expect(statusOf(saved)).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.mailChoices).toEqual({
      'webhook.off': 'daily',
      'review.sent_back': 'now',
      'comment.reply': 'off',
    });
    const { mail } = payload<{ mail: { dailyAt: string; kinds: Array<{ kind: string }> } }>(
      await run(accountLoader, makeRequest('/account', { cookie })),
    );
    expect(mail.dailyAt).toBe('06:00 UTC');
    expect(mail.kinds).toContainEqual({ kind: 'review.sent_back', choice: 'now' });
    expect(mail.kinds).toContainEqual({ kind: 'comment.mention', choice: 'now' });
    expect(mail.kinds.map((k) => k.kind)).not.toContain('gold.rescored');
    expect(mail.kinds.map((k) => k.kind)).not.toContain('webhook.off');
  });

  it('let an admin set the hour, with an entry in the trail', async () => {
    const org = await createOrg();
    const cookie = await cookieFor(await createMember(org.id, 'ADMIN'), org.id);
    const save = (hour: string) =>
      run(peopleAction, makeRequest('/people', { cookie, form: { intent: 'mail-hour', hour } }));
    expect(statusOf(await save('24'))).toBe(400);
    expect(statusOf(await save('17'))).toBe(200);
    expect(statusOf(await save('17'))).toBe(200);
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      mailHour: 17,
    });
    const entries = await prisma.activity.findMany();
    expect(entries.map((a) => describeActivity(a.action, a.detail))).toEqual([
      'set the daily mail to 17:00 UTC',
    ]);
  });
});
