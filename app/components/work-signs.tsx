import { Form, Link, useNavigation } from 'react-router';

import { Alert, Button, Card } from '~/components/ui';
import { MAX_SIGN_REASON } from '~/domain/work-signs';
import { formatDateTime } from '~/lib/format';
import type { signsAbout } from '~/models/work-signs.server';

type Signs = Awaited<ReturnType<typeof signsAbout>>;
type Sign = Signs['open'][number];

/**
 * The signs of careless work about one person, on their page, for managers.
 * Every sign says what was seen and what else can be behind it, and offers to
 * look at the tasks, have further work reviewed, or put it aside.
 */
export function WorkSigns({
  signs,
  projectId,
  userId,
  problem,
}: {
  signs: Signs;
  projectId: string;
  userId: string;
  /** what was wrong with the reason that was just sent */
  problem: { signId: string; error: string; reason: string } | null;
}) {
  const busy = useNavigation().state !== 'idle';
  if (signs.open.length === 0 && signs.decided.length === 0) return null;
  return (
    <section aria-labelledby="signs" className="mb-6 space-y-3">
      <h2 id="signs" className="text-lg font-semibold">
        Signs to look at
      </h2>
      {signs.open.length > 0 ? (
        <>
          <p className="max-w-prose text-sm text-slate-600">
            A sign is something odd in the numbers. It is no proof that anybody was careless, and
            nothing happens because of it: no pay is held and nobody is taken off. Look at the tasks
            before you decide. Only admins and project managers see this.
          </p>
          {signs.reviewAllAt && (
            <p className="text-sm text-slate-700">
              All of their work goes to a reviewer since {formatDateTime(signs.reviewAllAt)}. You
              can end that under{' '}
              <Link
                to={`/projects/${projectId}/automations`}
                className="text-indigo-700 hover:underline"
              >
                Automations
              </Link>
              .
            </p>
          )}
          <ul className="space-y-3">
            {signs.open.map((sign) => (
              <OpenSign
                key={sign.id}
                sign={sign}
                projectId={projectId}
                userId={userId}
                busy={busy}
                problem={problem?.signId === sign.id ? problem : null}
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-slate-600">None is open.</p>
      )}
      {signs.decided.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Decided before</summary>
          <ul className="mt-2 space-y-2">
            {signs.decided.map((sign) => (
              <li key={sign.id} className="break-words text-slate-700">
                <strong>{sign.reviews ? 'Reviews asked for' : 'Put aside'}</strong>
                {sign.decidedByName && ` by ${sign.decidedByName}`}
                {sign.decidedAt && `, ${formatDateTime(sign.decidedAt)}`}
                {sign.reason && `: “${sign.reason}”`}. {sign.sentence}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function OpenSign({
  sign,
  projectId,
  userId,
  busy,
  problem,
}: {
  sign: Sign;
  projectId: string;
  userId: string;
  busy: boolean;
  problem: { error: string; reason: string } | null;
}) {
  const whose = sign.other ? 'of both' : 'of theirs';
  const field = `reason-${sign.id}`;
  return (
    <li>
      <Card className="space-y-2 text-sm">
        <h3 className="text-base font-semibold">{sign.title}</h3>
        <p className="break-words text-slate-800">{sign.sentence}</p>
        <p className="text-slate-600">What else it can be: {sign.honest}</p>
        <p className="text-xs text-slate-500">Found {formatDateTime(sign.foundAt)}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
          <Link
            to={`/projects/${projectId}/annotators/${userId}?sign=${sign.id}`}
            className="font-medium text-indigo-700 hover:underline"
          >
            Look at the {sign.evidence} task{sign.evidence === 1 ? '' : 's'}
            <span className="sr-only"> behind “{sign.title}”</span>
          </Link>
          {sign.other && (
            <Link
              to={`/projects/${projectId}/annotators/${sign.other.id}`}
              className="text-indigo-700 hover:underline"
            >
              The work of {sign.other.name}
            </Link>
          )}
        </div>
        <Form method="post" className="space-y-1 border-t border-slate-100 pt-3">
          <input type="hidden" name="signId" value={sign.id} />
          <p className="text-slate-600">
            Everything {whose} that is handed in from now on goes to a reviewer. What was handed in
            before stays as it is.
          </p>
          <Button
            name="intent"
            value="sign-reviews"
            variant="secondary"
            disabled={busy}
            aria-label={`Have all further work reviewed, because of “${sign.title}”`}
          >
            Have all further work reviewed
          </Button>
        </Form>
        <Form method="post" className="space-y-2 border-t border-slate-100 pt-3">
          <input type="hidden" name="signId" value={sign.id} />
          <label htmlFor={field} className="block font-medium text-slate-700">
            Or put it aside. Why is it nothing?
          </label>
          <textarea
            id={field}
            name="reason"
            rows={2}
            required
            maxLength={MAX_SIGN_REASON}
            defaultValue={problem?.reason}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${field}-error ${field}-hint` : `${field}-hint`}
            className="block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
          />
          <p id={`${field}-hint`} className="text-xs text-slate-500">
            It does not come back for the same work, only for at least as much new work that looks
            the same.
          </p>
          {problem && (
            <p id={`${field}-error`} role="alert" className="text-xs text-rose-700">
              {problem.error}
            </p>
          )}
          <Button
            name="intent"
            value="sign-aside"
            variant="secondary"
            disabled={busy}
            aria-label={`Put aside “${sign.title}”`}
          >
            Put aside
          </Button>
        </Form>
      </Card>
    </li>
  );
}

/** Above the list of work while it shows only the tasks behind one sign. */
export function SignFilter({
  title,
  shown,
  behind,
  all,
}: {
  title: string;
  shown: number;
  behind: number;
  /** the address without the filter */
  all: string;
}) {
  return (
    <div className="mb-3">
      <Alert tone="info">
        Only the {shown} task{shown === 1 ? '' : 's'} behind “{title}”.
        {shown < behind && ' The others are not there any more.'}{' '}
        <Link to={all} className="font-medium underline">
          Show all work
        </Link>
      </Alert>
    </div>
  );
}
