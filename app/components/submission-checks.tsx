import { useEffect, useRef, useState } from 'react';

import { validateAnswer, type Answer } from '~/domain/answers';
import {
  mayHandIn,
  runChecks,
  type Check,
  type Finding,
  type IgnoredWarning,
} from '~/domain/checks';
import type { TaskSchema } from '~/domain/task-schema';

import { Badge, Button } from './ui';

/** The submit that confirms the warnings on the page. */
export const HAND_IN_ANYWAY = 'submit-anyway';

function refusedBy(result: unknown): Finding[] | null {
  if (typeof result !== 'object' || result === null || !('refused' in result)) return null;
  return Array.isArray(result.refused) ? (result.refused as Finding[]) : null;
}

/**
 * What the project's rule checks found, inside the form that hands an answer
 * in. When the form is submitted the page runs the same code as the server
 * over the answer, so what it finds shows at once. The form is posted all the
 * same: the server decides, knows the rules that need the database, and keeps
 * count. Its answer replaces what the page found.
 *
 * Warnings come with "Hand in anyway", which posts the keys of the warnings
 * that are on the page. The server compares them with what it finds then, so
 * a warning that is new comes back instead of being waved through.
 */
export function SubmissionChecks({
  checks,
  schema,
  data,
  answer,
  seconds,
  result,
  disabled,
}: {
  checks: { list: Check[]; timeLimitMinutes: number; secondsBefore: number };
  schema: TaskSchema;
  data: Record<string, unknown>;
  answer: Answer | null;
  seconds: number;
  /** what the route's action answered */
  result: unknown;
  disabled: boolean;
}) {
  const [shown, setShown] = useState<Finding[]>(() => refusedBy(result) ?? []);
  const [handled, setHandled] = useState(result);
  // the answer as it was handed in, to tell when the list is about an older one
  const [checked, setChecked] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  if (result !== handled) {
    setHandled(result);
    if (result) setShown(refusedBy(result) ?? []);
  }

  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const page = useRef({ checks, schema, data, answer, seconds, shown });
  useEffect(() => {
    page.current = { checks, schema, data, answer, seconds, shown };
  });

  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return;
    const onSubmit = (event: SubmitEvent) => {
      const button = event.submitter;
      const intent = button instanceof HTMLButtonElement ? button.value : '';
      // the form's other buttons (release) hand nothing in
      if (intent !== '' && intent !== 'submit' && intent !== HAND_IN_ANYWAY) return;
      const now = page.current;
      setChecked(JSON.stringify(now.answer));
      setAttempts((n) => n + 1);
      const valid = validateAnswer(now.schema, now.data, now.answer);
      if (!valid.ok) return;
      const findings = runChecks(now.checks.list, {
        schema: now.schema,
        answer: valid.answer,
        seconds: now.checks.secondsBefore + now.seconds,
        timeLimitMinutes: now.checks.timeLimitMinutes,
      });
      const confirmed = intent === HAND_IN_ANYWAY ? now.shown.map((f) => f.key) : [];
      if (!mayHandIn(findings, confirmed)) setShown(findings);
    };
    form.addEventListener('submit', onSubmit);
    return () => form.removeEventListener('submit', onSubmit);
  }, []);

  // Focus goes to the list after every try and when the server adds to it, so
  // it is read out and the next Tab is on "Hand in anyway". Not when the
  // server only repeats what is there: the person may have gone on already.
  const keys = JSON.stringify(shown.map((f) => f.key));
  useEffect(() => {
    if (attempts > 0 && keys !== '[]') panel.current?.focus();
  }, [attempts, keys]);

  if (shown.length === 0) return <span ref={anchor} hidden />;
  const blocked = shown.some((f) => f.severity === 'block');
  const changed = checked !== null && checked !== JSON.stringify(answer);
  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-labelledby="checks-title"
      aria-describedby="checks-list checks-next"
      className="w-full rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-300"
    >
      <span ref={anchor} hidden />
      <p id="checks-title" className="font-medium">
        {blocked ? 'This cannot be handed in yet' : 'Please check this before you hand it in'}
      </p>
      <ul id="checks-list" className="mt-2 space-y-1">
        {shown.map((finding) => (
          <li key={finding.key} className="flex items-baseline gap-2">
            <span className="shrink-0">
              <Badge tone={finding.severity === 'block' ? 'rose' : 'slate'}>
                {finding.severity === 'block' ? 'Must change' : 'Warning'}
              </Badge>
            </span>
            <span className="min-w-0 break-words">{finding.message}</span>
          </li>
        ))}
      </ul>
      <p id="checks-next" className="mt-2">
        {changed
          ? 'You have changed your answer since. Submit it again to check it.'
          : blocked
            ? 'Nothing was handed in. Change your answer and submit it again.'
            : 'Nothing was handed in yet. Change your answer and submit it again, or hand it in as it is; the warnings are then kept with it.'}
      </p>
      {!blocked && (
        <>
          <input type="hidden" name="seenWarnings" value={keys} />
          <Button
            type="submit"
            name="intent"
            value={HAND_IN_ANYWAY}
            variant="secondary"
            className="mt-3"
            disabled={disabled}
          >
            Hand in anyway
          </Button>
        </>
      )}
    </div>
  );
}

/** For the reviewer: the warnings the annotator handed this answer in over. */
export function IgnoredWarnings({ warnings }: { warnings: IgnoredWarning[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <p className="font-medium">
        Handed in over {warnings.length === 1 ? 'a warning' : `${warnings.length} warnings`}
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {warnings.map((warning, i) => (
          <li key={i} className="break-words">
            {warning.message}
          </li>
        ))}
      </ul>
    </div>
  );
}
