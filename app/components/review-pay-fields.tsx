import { Field, Input } from './ui';

/** What a project pays for reviews. Off unless there is an amount. */
export function ReviewPayFields({ rate, error }: { rate: string; error?: string }) {
  return (
    <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
      <legend className="px-1 text-sm font-medium text-slate-700">Pay for reviews</legend>
      <Field
        label="Per review decision (USD)"
        htmlFor="reviewRate"
        error={error}
        hint="Leave it empty when reviews are not paid. A change counts for decisions made after it."
      >
        <Input
          id="reviewRate"
          name="reviewRate"
          inputMode="decimal"
          placeholder="not paid"
          defaultValue={rate}
        />
      </Field>
      <p className="self-center text-xs text-slate-600">
        Paid to reviewers for every decision on submitted work, in each review stage, also when a
        dispute overturns it later. Admins and project managers can set this rate and are not paid
        by it. Spot checks, quality audits, adjudication and settling disputes are not paid
        automatically.
      </p>
    </fieldset>
  );
}
