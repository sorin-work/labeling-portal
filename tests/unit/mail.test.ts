import { describe, expect, it } from 'vitest';

import {
  inviteMail,
  isMailAddress,
  MAIL_SUBJECTS,
  mailableKinds,
  mailChoiceOf,
  mailName,
  NOTICE_LINES,
  NOTICE_MAIL,
  noticesMail,
  parseSender,
  parseSmtpUrl,
  readMailHour,
} from '~/domain/mail';
import {
  CLIENT_NOTIFICATIONS,
  NOTIFICATION_KINDS,
  type NotificationKind,
} from '~/domain/notifications';
import { can, ROLES } from '~/lib/permissions';

const links = { allLink: 'https://x.test/notifications', choicesLink: 'https://x.test/account' };

describe('an address', () => {
  it('is one plain address', () => {
    for (const good of ['ann@example.test', "o'neil+lab@mail.example.test", 'root@localhost'])
      expect(isMailAddress(good), good).toBe(true);
    for (const bad of [
      '',
      'ann',
      'ann@',
      '@example.test',
      'ann@example.test, eve@example.test',
      'ann@example.test\r\nBcc: eve@example.test',
      'ann@example.test\n',
      'ann@example.test ',
      'Ann <ann@example.test>',
      'ann(comment)@example.test',
      'ann@example.test@evil.test',
      '"ann"@example.test',
      'ann@-example.test',
      `${'a'.repeat(250)}@example.test`,
    ])
      expect(isMailAddress(bad), JSON.stringify(bad)).toBe(false);
  });

  it('may have a name as the sender', () => {
    expect(parseSender('labels@example.test')).toEqual({
      name: '',
      address: 'labels@example.test',
    });
    expect(parseSender(' "Acme Labels" <labels@example.test> ')).toEqual({
      name: 'Acme Labels',
      address: 'labels@example.test',
    });
    for (const bad of ['', 'Acme', 'a\r\nBcc: <x@example.test>', '<a@b.test> <c@d.test>'])
      expect(parseSender(bad), bad).toBeNull();
  });
});

describe('the server address', () => {
  it('reads host, port, sign-in and kind of encryption', () => {
    expect(parseSmtpUrl('smtp://ann%40example.test:p%3Aw%2Fd@mail.example.test')).toEqual({
      host: 'mail.example.test',
      port: 587,
      tls: false,
      user: 'ann@example.test',
      password: 'p:w/d',
    });
    expect(parseSmtpUrl('smtps://mail.example.test')).toMatchObject({
      port: 465,
      tls: true,
      user: null,
    });
    expect(parseSmtpUrl('smtp://127.0.0.1:2525')).toMatchObject({ host: '127.0.0.1', port: 2525 });
    for (const bad of ['mail.example.test', 'https://mail.example.test', 'smtp://', 'smtp://a:%@b'])
      expect(parseSmtpUrl(bad), bad).toBeNull();
  });
});

describe('notices by mail', () => {
  it('has a decision for every kind, and never mails that a task was gold', () => {
    expect(Object.keys(NOTICE_MAIL).sort()).toEqual(Object.keys(NOTIFICATION_KINDS).sort());
    expect(NOTICE_MAIL['gold.rescored']).toBeNull();
    for (const [kind, mail] of Object.entries(NOTICE_MAIL)) {
      if (!mail) continue;
      const line = mail.line('“Sentiment”');
      // pay is not of one project
      expect(line.includes('“Sentiment”'), kind).toBe(!kind.startsWith('pay.'));
      expect(line).not.toMatch(/gold|score|%|\d/i);
    }
  });

  it('takes what the person chose, or the usual of the kind', () => {
    expect(mailChoiceOf({}, 'comment.mention')).toBe('now');
    expect(mailChoiceOf({ 'comment.mention': 'off' }, 'comment.mention')).toBe('off');
    expect(mailChoiceOf({ 'comment.mention': 'often' }, 'comment.mention')).toBe('now');
    expect(mailChoiceOf(null, 'review.sent_back')).toBe('daily');
    // no choice turns this one on
    expect(mailChoiceOf({ 'gold.rescored': 'now' }, 'gold.rescored')).toBe('off');
    expect(mailChoiceOf({}, 'some.kind')).toBe('off');
    expect(mailChoiceOf({}, 'constructor')).toBe('off');
  });

  it('offers each role the kinds it gets, and gold to nobody', () => {
    expect(mailableKinds((capability) => can('CLIENT', capability))).toEqual([
      ...CLIENT_NOTIFICATIONS,
    ]);
    for (const role of ROLES.filter((r) => r !== 'CLIENT')) {
      const kinds = mailableKinds((capability) => can(role, capability));
      expect(kinds).not.toContain('client.comment');
      expect(kinds).not.toContain('gold.rescored');
      expect(kinds).toContain('comment.reply');
      expect(kinds.includes('review.sent_back')).toBe(can(role, 'annotate'));
      expect(kinds.includes('webhook.off')).toBe(can(role, 'manageProjects'));
    }
  });

  it('counts the same news, and links one of a kind to its page', () => {
    const notice = (kind: NotificationKind, n: number, projectName = 'Sentiment') => ({
      kind,
      projectName,
      link: `https://x.test/${n}`,
    });
    const mail = noticesMail({
      ...links,
      orgName: 'Acme',
      daily: true,
      notices: [
        notice('review.sent_back', 1),
        notice('gold.rescored', 2),
        notice('review.sent_back', 3),
        notice('comment.mention', 4),
      ],
    })!;
    expect(mail.subject).toBe(MAIL_SUBJECTS.daily);
    expect(mail.text).toContain(
      '- Work of yours in “Sentiment” was sent back and needs changes. (2 times)\n\n' +
        '- You were mentioned in a comment in “Sentiment”.\n  https://x.test/4\n',
    );
    expect(mail.text).not.toContain('https://x.test/2');
    expect(
      noticesMail({
        ...links,
        orgName: 'Acme',
        daily: false,
        notices: [notice('gold.rescored', 1)],
      }),
    ).toBeNull();

    const many = noticesMail({
      ...links,
      orgName: 'Acme',
      daily: true,
      notices: Array.from({ length: NOTICE_LINES + 3 }, (_, i) =>
        notice('comment.reply', i, `Project ${i}`),
      ),
    })!;
    expect(many.text).toContain('- And 3 more.');
  });
});

describe('names in a mail', () => {
  it('are one short line and no link', () => {
    expect(mailName('Acme\r\nBcc: eve@example.test')).toBe('Acme Bcc: eve@example.test');
    expect(mailName('Win https://evil.test/x')).toBe('Win https evil.test/x');
    // a right-to-left mark and a zero-width space
    expect(mailName('A\u202Eb\u200Bc')).toBe('A b c');
    expect([...mailName('🙂'.repeat(200))]).toHaveLength(80);
  });

  it('never reach a subject', () => {
    const mail = inviteMail({ orgName: 'Acme\nSubject: hi', link: 'https://x.test/l' });
    expect(Object.values(MAIL_SUBJECTS)).toContain(mail.subject);
    expect(mail.subject).not.toContain('Acme');
    expect(mail.text).toContain('“Acme Subject: hi”');
  });
});

it('reads an hour of the day and nothing else', () => {
  expect(readMailHour('0')).toBe(0);
  expect(readMailHour('23')).toBe(23);
  for (const bad of ['24', '-1', '', null, '6.5', 'six']) expect(readMailHour(bad)).toBeNull();
});
