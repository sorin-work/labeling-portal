import { Form } from 'react-router';

import { Button, Card } from '../ui';

const REFUSALS = {
  about_a_person: 'This audit is about the work of one person, so clients never see it.',
  open: 'Close the audit first.',
};

/** On a closed audit: a manager shows its result to the clients of the project, or hides it. */
export function AuditForClients({
  shown,
  refusal,
  busy,
}: {
  shown: boolean;
  refusal: keyof typeof REFUSALS | null;
  busy: boolean;
}) {
  return (
    <Card>
      <h3 className="text-sm font-semibold">For the clients</h3>
      {refusal && !shown ? (
        <p className="mt-1 text-sm text-slate-600">{REFUSALS[refusal]}</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-slate-600">
            {shown
              ? 'The clients of the project see the error rate, its range and the kinds of mistakes.'
              : 'The clients of the project do not see this result. When it is shown, they get the error rate, its range and the kinds of mistakes, and nothing about single tasks or people.'}
          </p>
          <Form method="post" className="mt-3">
            <Button
              name="intent"
              value={shown ? 'client-hide' : 'client-show'}
              variant="secondary"
              disabled={busy}
            >
              {shown ? 'Hide it from the clients' : 'Show it to the clients'}
            </Button>
          </Form>
        </>
      )}
    </Card>
  );
}
