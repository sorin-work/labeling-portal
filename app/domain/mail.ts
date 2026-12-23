/**
 * What the app says by mail, and to whom it says it.
 *
 * A mail leaves the app: it lies in a mailbox that nobody here controls. So it
 * says that something happened and in which project, and links to it. It never
 * holds task data, an answer, feedback, a score, the text of a comment or of an
 * automation, who did something, or that a task was a gold task.
 *
 * Nothing anybody typed gets into a header: subjects are the constants below,
 * and the only address is the recipient's, which has to pass `isMailAddress`.
 */
import type { Capability } from '~/lib/permissions';

import { isForClients, type NotificationKind } from './notifications';

// Settings --------------------------------------------------------------------

/**
 * One plain address and nothing else: no name, no comment, no second address,
 * no line break. It is the rule browsers use for `type="email"`.
 */
export function isMailAddress(value: string): boolean {
  return (
    value.length <= 254 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
      value,
    )
  );
}

export type MailSender = { name: string; address: string };

/** `MAIL_FROM`: an address, or a name with the address in angle brackets. */
export function parseSender(value: string): MailSender | null {
  const text = value.trim();
  const named = /^([^<>]*)<([^<>]+)>$/.exec(text);
  const address = (named ? named[2] : text).trim();
  const name = (named ? named[1] : '').trim().replace(/^"(.*)"$/, '$1');
  if (!isMailAddress(address) || hasControl(name)) return null;
  return { name, address };
}

export type SmtpServer = {
  host: string;
  port: number;
  /** TLS from the first byte (`smtps:`); otherwise STARTTLS */
  tls: boolean;
  user: string | null;
  password: string | null;
};

/** `SMTP_URL`: `smtp://user:password@host:587` or `smtps://user:password@host`. */
export function parseSmtpUrl(value: string): SmtpServer | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') return null;
    if (!url.hostname) return null;
    const tls = url.protocol === 'smtps:';
    return {
      host: decodeURIComponent(url.hostname).replace(/^\[|\]$/g, ''),
      port: url.port ? Number(url.port) : tls ? 465 : 587,
      tls,
      user: url.username ? decodeURIComponent(url.username) : null,
      password: url.password ? decodeURIComponent(url.password) : null,
    };
  } catch {
    return null;
  }
}

// Which notices ---------------------------------------------------------------

/** When a notice goes out: at once, in the daily mail, or not by mail. */
export const MAIL_CHOICES = { now: 'At once', daily: 'Once a day', off: 'Not by mail' } as const;
export type MailChoice = keyof typeof MAIL_CHOICES;

export function isMailChoice(value: unknown): value is MailChoice {
  return typeof value === 'string' && Object.hasOwn(MAIL_CHOICES, value);
}

type NoticeMail = {
  /** what someone who chose nothing gets */
  usual: MailChoice;
  /** whom the account page offers the choice to; `null` is everyone */
  for: Capability | null;
  /** the line in the mail, given the project's name in quotes */
  line: (project: string) => string;
};

/**
 * Every kind of notification with what it is in a mail, or `null` for one that
 * is never mailed. Something that waits for the person is mailed at once by
 * default, news once a day.
 */
export const NOTICE_MAIL: Record<NotificationKind, NoticeMail | null> = {
  'review.sent_back': {
    usual: 'daily',
    for: 'annotate',
    line: (project) => `Work of yours in ${project} was sent back and needs changes.`,
  },
  'review.fixed': {
    usual: 'off',
    for: 'annotate',
    line: (project) => `Work of yours in ${project} was corrected.`,
  },
  'dispute.opened': {
    usual: 'daily',
    for: 'manageProjects',
    line: (project) => `A review decision in ${project} was disputed.`,
  },
  // the annotator who opened it and the reviewer who had decided get the same line
  'dispute.resolved': {
    usual: 'daily',
    for: null,
    line: (project) => `A dispute you have a part in was settled in ${project}.`,
  },
  // says which work was a gold task
  'gold.rescored': null,
  'claim.released': {
    usual: 'daily',
    for: 'annotate',
    line: (project) => `A task you held in ${project} went back to the queue.`,
  },
  'project.instructions': {
    usual: 'daily',
    for: null,
    line: (project) => `The instructions of ${project} changed.`,
  },
  'forecast.due': {
    usual: 'daily',
    for: 'manageProjects',
    line: (project) => `The forecast for ${project} is past its due date.`,
  },
  'forecast.budget': {
    usual: 'daily',
    for: 'manageProjects',
    line: (project) => `The forecast for ${project} is over its budget.`,
  },
  'quality_audit.asked': {
    usual: 'now',
    for: 'review',
    line: (project) => `You were asked to work on a quality audit in ${project}.`,
  },
  'comment.opened': {
    usual: 'daily',
    for: null,
    line: (project) => `There is a new comment thread for you in ${project}.`,
  },
  'comment.reply': {
    usual: 'daily',
    for: null,
    line: (project) => `There is a reply in a comment thread of yours in ${project}.`,
  },
  'comment.mention': {
    usual: 'now',
    for: null,
    line: (project) => `You were mentioned in a comment in ${project}.`,
  },
  // the message is a manager's own text and stays in the app
  'automation.message': {
    usual: 'daily',
    for: 'review',
    line: (project) => `An automation in ${project} has a message for you.`,
  },
  // nor whom it is about
  'automation.proposal': {
    usual: 'daily',
    for: 'manageProjects',
    line: (project) => `A proposal of an automation in ${project} needs a decision.`,
  },
  'automation.turned_off': {
    usual: 'now',
    for: 'manageProjects',
    line: (project) => `An automation in ${project} failed and turned itself off.`,
  },
  'webhook.off': {
    usual: 'now',
    for: 'manageProjects',
    line: (project) => `A webhook of ${project} was turned off.`,
  },
  'export.failed': {
    usual: 'now',
    for: 'exportLabels',
    line: (project) => `A scheduled export of ${project} failed twice in a row.`,
  },
  'client.accepted': {
    usual: 'daily',
    for: 'manageProjects',
    line: (project) => `A client accepted a batch of ${project}.`,
  },
  'client.sent_back': {
    usual: 'now',
    for: 'manageProjects',
    line: (project) => `A client sent back results of ${project}.`,
  },
  // the three below go to clients, the second one to managers as well
  'client.batch_ready': {
    usual: 'now',
    for: 'decideOnBatches',
    line: (project) => `A batch of ${project} is ready for you to look at.`,
  },
  'client.batch_changed': {
    usual: 'now',
    for: 'manageProjects',
    line: (project) => `A result in an accepted batch of ${project} changed.`,
  },
  'client.comment': {
    usual: 'now',
    for: 'decideOnBatches',
    line: (project) => `There is something new in a question about ${project}.`,
  },
  // about pay, and never how much or why: that is on the pages only
  'pay.line': {
    usual: 'daily',
    for: 'viewEarnings',
    line: () => 'There is a new line in your pay.',
  },
  'pay.carried': {
    usual: 'daily',
    for: 'viewEarnings',
    line: () => 'Part of your pay was carried over into the next period.',
  },
  'pay.line_waiting': {
    usual: 'now',
    for: 'manageUsers',
    line: () => 'A pay line needs a second admin.',
  },
  'pay.line_decided': {
    usual: 'daily',
    for: 'manageUsers',
    line: () => 'A pay line you made was decided on.',
  },
  'pay.limit': {
    usual: 'daily',
    for: 'manageUsers',
    line: () => 'The amount from which pay lines need a second admin was changed.',
  },
};

/** Null for a kind that is never mailed, and for one this version does not know. */
export function noticeMail(kind: string): NoticeMail | null {
  return Object.hasOwn(NOTICE_MAIL, kind) ? NOTICE_MAIL[kind as NotificationKind] : null;
}

/** What a person wants for a kind, given `User.mailChoices`. */
export function mailChoiceOf(choices: unknown, kind: string): MailChoice {
  const mail = noticeMail(kind);
  if (!mail) return 'off';
  const own =
    typeof choices === 'object' && choices !== null && Object.hasOwn(choices, kind)
      ? (choices as Record<string, unknown>)[kind]
      : undefined;
  return isMailChoice(own) ? own : mail.usual;
}

/** The kinds the account page offers someone who may do `may`; clients only ever get theirs. */
export function mailableKinds(may: (capability: Capability) => boolean): NotificationKind[] {
  return (Object.keys(NOTICE_MAIL) as NotificationKind[]).filter((kind) => {
    if (may('decideOnBatches')) return isForClients(kind);
    const mail = NOTICE_MAIL[kind];
    return mail !== null && (mail.for === null || may(mail.for));
  });
}

// What the mails say ----------------------------------------------------------

const APP = 'Labeling Portal';

/** The only subjects there are. None of them holds a name. */
export const MAIL_SUBJECTS = {
  invite: `Your invitation to the ${APP}`,
  welcome: `You were added to an organisation in the ${APP}`,
  reset: `A new password for the ${APP}`,
  notice: `News for you in the ${APP}`,
  daily: `The day’s news in the ${APP}`,
} as const;
export type MailSubject = (typeof MAIL_SUBJECTS)[keyof typeof MAIL_SUBJECTS];

export type MailText = { subject: MailSubject; text: string };

/** How long the link of an invitation works. */
export const INVITE_DAYS = 7;
/** How long the link for a forgotten password works. */
export const RESET_MINUTES = 60;
/** How many lines a mail of notices has at most. */
export const NOTICE_LINES = 20;

function hasControl(text: string): boolean {
  // control and format characters: line breaks, right-to-left marks, zero-width ones
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
}

/**
 * A name someone typed, for the body of a mail: one line, not too long, and
 * without `://`, so that the name of an organisation is no link of its own in
 * a mail that people trust.
 */
export function mailName(name: string): string {
  const line = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/:\/\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const letters = [...line];
  return letters.length > 80 ? `${letters.slice(0, 79).join('')}…` : line;
}

export function inviteMail(input: { orgName: string; link: string }): MailText {
  return {
    subject: MAIL_SUBJECTS.invite,
    text: [
      `You are invited to work with “${mailName(input.orgName)}” in the ${APP}.`,
      'Choose a password to get in:',
      input.link,
      `The link works once, for ${INVITE_DAYS} days. After that, ask the person who invited you for a new one.`,
      'If you did not expect this, you can ignore it: nothing happens until a password is set.',
    ].join('\n\n'),
  };
}

/** For someone who has an account already, so there is no password to set. */
export function welcomeMail(input: { orgName: string; link: string }): MailText {
  return {
    subject: MAIL_SUBJECTS.welcome,
    text: [
      `You were added to “${mailName(input.orgName)}” in the ${APP}.`,
      'Sign in with the password you have:',
      input.link,
    ].join('\n\n'),
  };
}

export function resetMail(input: { link: string }): MailText {
  return {
    subject: MAIL_SUBJECTS.reset,
    text: [
      `Someone, most likely you, asked for a new password for your account in the ${APP}.`,
      'Set it here:',
      input.link,
      `The link works once, for ${RESET_MINUTES} minutes. Setting a new password signs you out everywhere.`,
      'If it was not you, you can ignore this: your password stays as it is.',
    ].join('\n\n'),
  };
}

export type MailedNotice = {
  kind: string;
  projectName: string | null;
  /** the full address of what happened */
  link: string;
};

/**
 * The mail of one or several notices. The same news several times over is one
 * line with a count. A line leads to its thing when there is one of it, and to
 * the notifications page otherwise. Null when nothing in the list is mailed.
 */
export function noticesMail(input: {
  orgName: string;
  notices: MailedNotice[];
  daily: boolean;
  /** the notifications page and the account page */
  allLink: string;
  choicesLink: string;
}): MailText | null {
  const lines = new Map<string, { count: number; link: string }>();
  for (const notice of input.notices) {
    const mail = noticeMail(notice.kind);
    if (!mail) continue;
    const project = notice.projectName ? `“${mailName(notice.projectName)}”` : 'a project';
    const line = mail.line(project);
    const seen = lines.get(line);
    if (seen) seen.count += 1;
    else lines.set(line, { count: 1, link: notice.link });
  }
  if (lines.size === 0) return null;
  const shown = [...lines].slice(0, NOTICE_LINES);
  const more = lines.size - shown.length;
  return {
    subject: input.daily ? MAIL_SUBJECTS.daily : MAIL_SUBJECTS.notice,
    text: [
      `In “${mailName(input.orgName)}”:`,
      ...shown.map(([line, { count, link }]) =>
        count > 1 ? `- ${line} (${count} times)` : `- ${line}\n  ${link}`,
      ),
      ...(more > 0 ? [`- And ${more} more.`] : []),
      `All your notifications: ${input.allLink}`,
      `Choose what you get by mail: ${input.choicesLink}`,
    ].join('\n\n'),
  };
}

/** The hours the daily mail can go out at, all UTC. */
export const MAIL_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export function readMailHour(value: unknown): number | null {
  const text = String(value ?? '');
  return /^\d{1,2}$/.test(text) && Number(text) < 24 ? Number(text) : null;
}

export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00 UTC`;
}
