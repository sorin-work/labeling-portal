import { Form } from 'react-router';

import { Alert, Button, Card } from '~/components/ui';
import { MAIL_CHOICES, type MailChoice } from '~/domain/mail';
import { NOTIFICATION_KINDS, type NotificationKind } from '~/domain/notifications';

/** On the account page: when each kind of notification goes out by mail. */
export function MailChoices({
  kinds,
  dailyAt,
  email,
  message,
}: {
  kinds: Array<{ kind: NotificationKind; choice: MailChoice }>;
  dailyAt: string;
  email: string;
  message?: string;
}) {
  return (
    <Card>
      <h2
        id="mail"
        className="mb-1 scroll-mt-4 text-sm font-semibold uppercase tracking-wide text-slate-500"
      >
        Notifications by mail
      </h2>
      <p className="mb-3 text-sm break-words text-slate-600">
        A mail to {email} says that something happened and links to it, never more. What you have
        read here by then is left out. The daily mail goes out at {dailyAt}.
      </p>
      {message && (
        <div className="mb-3">
          <Alert tone="success">{message}</Alert>
        </div>
      )}
      <Form method="post" className="space-y-3 text-sm">
        <input type="hidden" name="intent" value="mail" />
        <ul className="divide-y divide-slate-100">
          {kinds.map(({ kind, choice }) => (
            <li key={kind} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <label htmlFor={`mail-${kind}`}>{NOTIFICATION_KINDS[kind]}</label>
              <select
                id={`mail-${kind}`}
                name={`mail:${kind}`}
                defaultValue={choice}
                className="rounded-md border-0 py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
              >
                {(Object.keys(MAIL_CHOICES) as MailChoice[]).map((c) => (
                  <option key={c} value={c}>
                    {MAIL_CHOICES[c]}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
        <Button type="submit" variant="secondary">
          Save
        </Button>
      </Form>
    </Card>
  );
}
