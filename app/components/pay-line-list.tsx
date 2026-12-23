import type { PayLineState } from '@prisma/client';
import { Form, Link } from 'react-router';

import { joinNames } from '~/domain/audience';
import { formatCents } from '~/domain/payouts';

import { Badge, Button } from './ui';

type Shown = {
  id: string;
  name: string;
  email: string;
  amountCents: number;
  reason: string;
  projectName: string | null;
  day: string;
  madeBy: string;
  madeOn: string;
};

export type WaitingLine = Shown & {
  approvers: string[];
  canDecide: boolean;
  canWithdraw: boolean;
};

/** The lines that count for nothing until a second admin approves them. */
export function WaitingPayLines({
  lines,
  busy,
  isAdmin,
}: {
  lines: WaitingLine[];
  busy: boolean;
  isAdmin: boolean;
}) {
  if (lines.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Waiting for a second admin
      </h2>
      <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
        {lines.map((line) => {
          const about = `${formatCents(line.amountCents)} for ${line.name}`;
          return (
            <li key={line.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <div className="min-w-48 flex-1">
                <p className="font-medium break-words">{about}</p>
                <p className="break-words">{line.reason}</p>
                <p className="text-xs text-slate-500">
                  {[line.projectName, `for ${line.day}`, `made by ${line.madeBy} on ${line.madeOn}`]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  {line.approvers.length === 0
                    ? 'Nobody can approve this: there is no admin besides the one who made it and the person it is for. Make someone else an admin, or have it withdrawn.'
                    : `Can be approved by ${joinNames(line.approvers)}.`}
                </p>
              </div>
              {isAdmin && (line.canDecide || line.canWithdraw) && (
                <Form method="post" className="flex gap-2">
                  <input type="hidden" name="lineId" value={line.id} />
                  {line.canDecide && (
                    <>
                      <Button
                        name="intent"
                        value="approve"
                        disabled={busy}
                        aria-label={`Approve ${about}`}
                      >
                        Approve
                      </Button>
                      <Button
                        name="intent"
                        value="decline"
                        variant="secondary"
                        disabled={busy}
                        aria-label={`Decline ${about}`}
                      >
                        Decline
                      </Button>
                    </>
                  )}
                  {line.canWithdraw && (
                    <Button
                      name="intent"
                      value="withdraw"
                      variant="secondary"
                      disabled={busy}
                      aria-label={`Withdraw ${about}`}
                    >
                      Withdraw
                    </Button>
                  )}
                </Form>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export type ListedLine = Shown & {
  /** made by a close, for a total below zero */
  carried: boolean;
  state: PayLineState;
  decidedBy: string | null;
  run: { from: string; to: string } | null;
  canCorrect: boolean;
};

function StateBadge({ line }: { line: ListedLine }) {
  switch (line.state) {
    case 'WAITING':
      return <Badge tone="amber">Waiting</Badge>;
    case 'DECLINED':
      return <Badge tone="rose">Declined by {line.decidedBy}</Badge>;
    case 'WITHDRAWN':
      return <Badge>Withdrawn</Badge>;
    case 'COUNTS':
      return line.run ? (
        <Badge tone="emerald">
          In the run {line.run.from} to {line.run.to}
        </Badge>
      ) : (
        <Badge tone="sky">In no closed run yet</Badge>
      );
  }
}

/** Every line that was decided on or needed no decision, and what runs carried over. */
export function PayLineTable({ lines }: { lines: ListedLine[] }) {
  return (
    <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-2">Counts on</th>
            <th className="px-4 py-2">Person</th>
            <th className="px-4 py-2">Reason</th>
            <th className="px-4 py-2">State</th>
            <th className="px-4 py-2 text-right">Amount</th>
            <th className="px-4 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const counts = line.state === 'COUNTS';
            return (
              <tr key={line.id} className="border-t border-slate-200 align-top">
                <td className="whitespace-nowrap px-4 py-2">{counts ? line.day : 'never'}</td>
                <td className="px-4 py-2">
                  <div className="font-medium">{line.name}</div>
                  <div className="text-xs text-slate-500">{line.email}</div>
                </td>
                <td className="min-w-56 px-4 py-2">
                  <span className="break-words">{line.reason}</span>
                  <span className="block text-xs text-slate-500">
                    {[
                      line.projectName,
                      line.carried
                        ? `carried over when ${line.madeBy} closed the run`
                        : `made by ${line.madeBy} on ${line.madeOn}`,
                      counts && line.decidedBy && `approved by ${line.decidedBy}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </td>
                <td className="px-4 py-2">
                  <StateBadge line={line} />
                </td>
                <td
                  className={`px-4 py-2 text-right ${counts ? '' : 'text-slate-500 line-through'}`}
                >
                  {formatCents(line.amountCents)}
                </td>
                <td className="whitespace-nowrap px-4 py-2 text-right">
                  {line.canCorrect && (
                    <Link
                      to={`/payouts/lines?correct=${line.id}`}
                      className="text-indigo-700 hover:underline"
                      aria-label={`Put right ${formatCents(line.amountCents)} for ${line.name}`}
                    >
                      Put right
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
