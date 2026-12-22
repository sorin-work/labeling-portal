import { Form, Link } from 'react-router';

import { formatDateTime } from '~/lib/format';
import type { VersionComparison, VersionInfo } from '~/models/instructions.server';

import { Badge, Button, Card } from '../ui';

import { TextDiffView } from './text-diff-view';

/** This many versions are listed at once; the others are behind a button. */
const LISTED = 5;

export type ConfirmationCount = {
  /** annotators of the project who have confirmed the current version */
  confirmed: number;
  annotators: number;
  /** a version has to be confirmed before a new task, by newcomers too */
  asking: boolean;
};

/**
 * The versions of the instructions on the project overview, with the
 * comparison between any two. Which two is in the address.
 */
export function VersionsCard({
  projectId,
  versions,
  comparison,
  confirmations,
}: {
  projectId: string;
  /** the newest first */
  versions: VersionInfo[];
  comparison: VersionComparison | null;
  /** only for managers */
  confirmations: ConfirmationCount | null;
}) {
  // one version is the text above, and there is nothing to compare it with
  if (versions.length < 2) return null;
  const newest = versions[0].number;
  const chosen = comparison ?? { from: newest - 1, to: newest };
  return (
    <Card className="space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Versions of the instructions
      </h2>
      {confirmations && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-700">
          <p>
            {confirmations.confirmed} of {confirmations.annotators} annotator
            {confirmations.annotators === 1 ? '' : 's'} confirmed version {newest}.{' '}
            <Link to={`/projects/${projectId}/members`} className="text-indigo-700 hover:underline">
              Who
            </Link>
          </p>
          {confirmations.asking && (
            <Form method="post" action={`/projects/${projectId}/instructions`}>
              <Button name="intent" value="stop-asking" variant="secondary">
                Stop asking for a confirmation
              </Button>
            </Form>
          )}
        </div>
      )}
      <VersionList versions={versions.slice(0, LISTED)} />
      {versions.length > LISTED && (
        <details>
          <summary className="cursor-pointer text-sm text-indigo-700">
            {versions.length - LISTED} earlier version{versions.length - LISTED === 1 ? '' : 's'}
          </summary>
          <div className="mt-3">
            <VersionList versions={versions.slice(LISTED)} />
          </div>
        </details>
      )}
      <Form
        method="get"
        preventScrollReset
        // a link to another comparison sets the lists too
        key={`${chosen.from}-${chosen.to}`}
        className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4"
      >
        <VersionSelect label="Compare" name="from" value={chosen.from} versions={versions} />
        <VersionSelect label="with" name="to" value={chosen.to} versions={versions} />
        <Button type="submit" variant="secondary">
          Compare
        </Button>
      </Form>
      {/* says what the button brought, since focus stays on it */}
      <p role="status" className="sr-only">
        {comparison &&
          `Version ${comparison.from} compared with version ${comparison.to}: ${comparison.summary}`}
      </p>
      {comparison && (
        <section aria-labelledby="comparison-heading">
          <h3 id="comparison-heading" className="mb-1 text-sm font-semibold">
            From version {comparison.from} to version {comparison.to}
          </h3>
          <TextDiffView diff={comparison.diff} summary={comparison.summary} />
        </section>
      )}
    </Card>
  );
}

function VersionSelect({
  label,
  name,
  value,
  versions,
}: {
  label: string;
  name: string;
  value: number;
  versions: VersionInfo[];
}) {
  return (
    <label className="text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <select
        name={name}
        defaultValue={value}
        className="rounded-md border-0 py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
      >
        {versions.map((v) => (
          <option key={v.number} value={v.number}>
            Version {v.number}
          </option>
        ))}
      </select>
    </label>
  );
}

/** When, by whom and what they said about it; also on the page that shows a change. */
export function VersionList({ versions }: { versions: VersionInfo[] }) {
  return (
    <ul className="space-y-2 text-sm">
      {versions.map((v) => (
        <li key={v.number}>
          <span className="font-medium">Version {v.number}</span>{' '}
          <span className="text-slate-600">
            {formatDateTime(v.createdAt)}
            {v.by && `, ${v.by}`}
          </span>{' '}
          {v.mustConfirm && <Badge tone="amber">Has to be confirmed</Badge>}
          {v.note && <p className="break-words text-slate-700">{v.note}</p>}
        </li>
      ))}
    </ul>
  );
}
