import { Form } from 'react-router';

import { Button } from '~/components/ui';
import { formatCents, type PayMode } from '~/domain/payouts';

/** Whether the first pass through practice is paid. A switch of its own, off at first. */
export function PracticePayForm({
  paid,
  rate,
  busy,
}: {
  paid: boolean;
  rate: { payMode: PayMode; rateCents: number };
  busy: boolean;
}) {
  return (
    <Form method="post" className="space-y-3">
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          name="paid"
          defaultChecked={paid}
          key={String(paid)}
          className="mt-1"
        />
        <span>Pay everybody&apos;s first try at each practice task</span>
      </label>
      <p className="text-sm text-slate-600">
        {rate.rateCents === 0
          ? 'This project has no rate, so there is nothing to pay until it has one.'
          : `At the rate of the project, ${formatCents(rate.rateCents)} ${rate.payMode === 'HOURLY' ? 'an hour' : 'a task'}, right or wrong. Trying again is never paid.`}{' '}
        What people did before you switch this on stays unpaid.
      </p>
      <Button name="intent" value="pay" variant="secondary" disabled={busy}>
        Save
      </Button>
    </Form>
  );
}
