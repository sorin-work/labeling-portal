import nodemailer from 'nodemailer';

import {
  isMailAddress,
  MAIL_SUBJECTS,
  parseSender,
  parseSmtpUrl,
  type MailSender,
  type MailText,
  type SmtpServer,
} from '~/domain/mail';
import { PlainError } from '~/domain/log';

import { publicUrl } from './env.server';
import { JobFailed } from './jobs.server';
import { countMail } from './metrics.server';
import { offInDemo } from './public-demo.server';

/**
 * Sends a mail through the SMTP server the owner runs. Settings are read when
 * they are needed: `SMTP_URL`, `MAIL_FROM` and `PUBLIC_URL`. The password of the
 * server is only passed to the client, never stored, logged or shown.
 */

export type MailSettings =
  | {
      on: true;
      server: SmtpServer;
      from: MailSender;
      /** where the links in a mail begin, without a slash at the end */
      url: string;
      /** STARTTLS may be missing (`SMTP_ALLOW_PLAIN=true`) */
      allowPlain: boolean;
    }
  | {
      on: false;
      /** why, for an admin; null when no server is set, so there is nothing to say */
      reason: string | null;
    };

export function mailSettings(): MailSettings {
  if (offInDemo('mail')) return { on: false, reason: null };
  const address = process.env.SMTP_URL?.trim();
  if (!address) return { on: false, reason: null };
  const server = parseSmtpUrl(address);
  if (!server) {
    return {
      on: false,
      reason:
        'SMTP_URL is no address of a mail server. It looks like smtp://user:password@host:587.',
    };
  }
  const from = parseSender(process.env.MAIL_FROM ?? '');
  if (!from) {
    return {
      on: false,
      reason: 'MAIL_FROM is missing or is no email address. Mails need one to come from.',
    };
  }
  // the links are the point of every mail, and a request's own address is no
  // substitute: whoever sends the request chooses it
  const url = publicUrl();
  if (!url) {
    return {
      on: false,
      reason: 'PUBLIC_URL is missing or is no web address. Links in a mail begin with it.',
    };
  }
  return { on: true, server, from, url, allowPlain: process.env.SMTP_ALLOW_PLAIN === 'true' };
}

export function mailOn(): boolean {
  return mailSettings().on;
}

/** A mail that did not go out, in words of our own that an admin may read. */
export class MailNotSent extends PlainError {}

const TIMEOUT_MS = 15_000;

/**
 * Sends one plain text mail to one address. Throws `MailNotSent` when another
 * try may help, and `JobFailed` when it cannot. `id` becomes the Message-ID, so
 * a mail that is sent again after a crash is the same mail for the mailbox.
 */
export async function sendMail(mail: MailText & { to: string; id: string }): Promise<void> {
  try {
    await handOver(mail);
  } catch (error) {
    countMail('failed');
    throw error;
  }
  countMail('sent');
}

async function handOver(mail: MailText & { to: string; id: string }): Promise<void> {
  const settings = mailSettings();
  // another process may have the settings, so the job is worth another try
  if (!settings.on) throw new MailNotSent('Mail is switched off in the process that sends it.');
  if (!isMailAddress(mail.to)) throw new JobFailed('The address is not one mail can be sent to.');
  // the types say so too; a subject that holds a name must not get past here
  if (!Object.values(MAIL_SUBJECTS).includes(mail.subject)) {
    throw new JobFailed('Unknown subject.');
  }
  const { server, from, allowPlain } = settings;
  const transport = nodemailer.createTransport({
    host: server.host,
    port: server.port,
    secure: server.tls,
    // without this a server, or someone in between, that does not offer
    // STARTTLS would get the password and the links in the clear
    requireTLS: !server.tls && !allowPlain,
    ...(server.user !== null ? { auth: { user: server.user, pass: server.password ?? '' } } : {}),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    dnsTimeout: TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({
      from,
      // an object: the address is taken as it is and never parsed
      to: { name: '', address: mail.to },
      subject: mail.subject,
      text: `${mail.text}\n`,
      textEncoding: 'quoted-printable',
      messageId: `<${mail.id}@${from.address.split('@')[1]}>`,
      xMailer: false,
      // no out-of-office answers, please
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
  } catch (error) {
    throw notSent(error);
  } finally {
    transport.close();
  }
}

/** What the client says can hold the address or text of the server, so it is not passed on. */
function notSent(error: unknown): Error {
  const { code, command, responseCode } = (error ?? {}) as {
    code?: string;
    command?: string;
    responseCode?: number;
  };
  const said = typeof responseCode === 'number' ? ` (code ${responseCode})` : '';
  if (code === 'EAUTH') return new MailNotSent(`The mail server refused the sign-in${said}.`);
  if (code === 'ETLS')
    return new MailNotSent('The mail server offers no encryption, or not one that can be trusted.');
  if (code === 'ETIMEDOUT') return new MailNotSent('The mail server did not answer in time.');
  if (typeof responseCode === 'number') {
    if (command === 'RCPT TO' && responseCode >= 500)
      return new JobFailed(`The mail server refused the address${said}.`);
    return new MailNotSent(`The mail server did not take the mail${said}.`);
  }
  return new MailNotSent('The mail server could not be reached.');
}
