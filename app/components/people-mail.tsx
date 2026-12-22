import { useState } from 'react';
import { Form } from 'react-router';

import { Alert, Badge, Button, Card, Field, Input } from '~/components/ui';
import { hourLabel, INVITE_DAYS, MAIL_HOURS } from '~/domain/mail';
import { formatDateTime } from '~/lib/format';

/** What the People page knows about mail; null when no server is set, and then none of this shows. */
export type PeopleMailData =
  | null
  | { on: false; reason: string }
  | {
      on: true;
      from: string;
      hour: number;
      trouble: { at: Date; again: boolean; error: string } | null;
    };

/** The card with the state of the mails and the hour of the daily one. */
export function PeopleMail({ mail }: { mail: PeopleMailData }) {
  if (!mail) return null;
  return (
    <Card>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Mail</h2>
      {!mail.on ? (
        <Alert>Mail is off, although a mail server is set. {mail.reason}</Alert>
      ) : (
        <div className="space-y-3 text-sm">
          <p className="break-words">
            Invitations, links for a forgotten password and notices go out from {mail.from}.
          </p>
          {mail.trouble && (
            <Alert>
              A mail of {formatDateTime(mail.trouble.at)} did not go out
              {mail.trouble.again ? ' yet and is tried again' : ''}. {mail.trouble.error}
            </Alert>
          )}
          <Form method="post" className="space-y-3">
            <Field
              label="Hour of the daily mail"
              htmlFor="mail-hour"
              hint="For notices that people get once a day. A change counts from tomorrow."
            >
              <select
                id="mail-hour"
                name="hour"
                defaultValue={mail.hour}
                className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
              >
                {MAIL_HOURS.map((hour) => (
                  <option key={hour} value={hour}>
                    {hourLabel(hour)}
                  </option>
                ))}
              </select>
            </Field>
            <Button name="intent" value="mail-hour" variant="secondary">
              Save
            </Button>
          </Form>
        </div>
      )}
    </Card>
  );
}

export type InviteView =
  | { state: 'waiting'; error: string | null }
  | { state: 'failed'; error: string }
  | { state: 'open'; until: Date }
  | { state: 'over' };

/** Under the name of someone who was invited and has no password yet. */
export function InviteNote({ invite }: { invite: InviteView }) {
  switch (invite.state) {
    case 'waiting':
      return (
        <div className="mt-1 text-xs text-slate-600">
          <Badge tone="amber">Invited</Badge> The mail is on its way.
          {invite.error && ` The last try failed: ${invite.error}`}
        </div>
      );
    case 'failed':
      return (
        <div className="mt-1 text-xs text-rose-700">
          <Badge tone="rose">Not invited</Badge> The mail did not go out. {invite.error}
        </div>
      );
    case 'open':
      return (
        <div className="mt-1 text-xs text-slate-600">
          <Badge tone="amber">Invited</Badge> No password yet. The link works until{' '}
          {formatDateTime(invite.until)}.
        </div>
      );
    case 'over':
      return (
        <div className="mt-1 text-xs text-slate-600">
          <Badge tone="amber">Invited</Badge> No password yet, and the link no longer works.
        </div>
      );
  }
}

export function InviteAgain({ userId, name }: { userId: string; name: string }) {
  return (
    <Form method="post">
      <input type="hidden" name="userId" value={userId} />
      <Button
        name="intent"
        value="invite"
        variant="ghost"
        aria-label={`Send invitation again to ${name}`}
      >
        Send invitation again
      </Button>
    </Form>
  );
}

/**
 * The last part of "Add a person": an invitation, which is the first choice
 * with mail on, or a password the admin types and passes on.
 */
export function FirstPassword({ mailOn, error }: { mailOn: boolean; error?: string }) {
  const [invite, setInvite] = useState(true);
  const field = (
    <Field
      label="Temporary password"
      htmlFor="password"
      error={error}
      hint="Share it privately; they can change it after signing in."
    >
      <Input id="password" name="password" type="text" autoComplete="off" required />
    </Field>
  );
  if (!mailOn) return field;
  return (
    <>
      <fieldset className="space-y-2 text-sm">
        <legend className="mb-1 font-medium text-slate-700">How they get in</legend>
        <label className="flex items-start gap-2">
          <input
            type="radio"
            name="how"
            value="invite"
            checked={invite}
            onChange={() => setInvite(true)}
            className="mt-0.5"
          />
          <span>
            Mail them an invitation. Its link sets their password and works for {INVITE_DAYS} days.
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="radio"
            name="how"
            value="password"
            checked={!invite}
            onChange={() => setInvite(false)}
            className="mt-0.5"
          />
          <span>Set a password for them. No mail is sent.</span>
        </label>
      </fieldset>
      {!invite && field}
    </>
  );
}
