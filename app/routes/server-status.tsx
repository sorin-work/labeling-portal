import { Link } from 'react-router';

import { Badge, Card, PageHeader } from '~/components/ui';
import { serverStatus, type StatusItem } from '~/domain/server-status';
import { requireRole } from '~/lib/auth.server';
import { formatDateTime } from '~/lib/format';
import { statusFacts } from '~/models/server-status.server';

import type { Route } from './+types/server-status';

export function meta() {
  return [{ title: 'Server · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { membership } = await requireRole(request, ['ADMIN']);
  const facts = await statusFacts(membership.orgId);
  return { at: facts.now, items: serverStatus(facts, formatDateTime) };
}

const BADGES: Record<StatusItem['state'], { label: string; tone: 'amber' | 'emerald' | 'slate' }> =
  {
    look: { label: 'Look at this', tone: 'amber' },
    fine: { label: 'Fine', tone: 'emerald' },
    off: { label: 'Not set up', tone: 'slate' },
  };

export default function ServerStatus({ loaderData }: Route.ComponentProps) {
  const { at, items } = loaderData;
  const open = items.filter((item) => item.state === 'look').length;
  return (
    <div>
      <PageHeader
        title="Server"
        subtitle={
          <>
            {open === 0
              ? 'Nothing needs you right now.'
              : open === 1
                ? 'One thing needs a look.'
                : `${open} things need a look.`}{' '}
            As of {formatDateTime(at)}.
          </>
        }
      />
      <ul className="space-y-4">
        {items.map((item) => (
          <li key={item.id}>
            <StatusCard item={item} />
          </li>
        ))}
      </ul>
      <p className="mt-6 text-sm text-slate-600">
        Mail, webhooks, failed jobs and the language model are about your organisation. The rest is
        about the whole server.
      </p>
    </div>
  );
}

function StatusCard({ item }: { item: StatusItem }) {
  const badge = BADGES[item.state];
  return (
    <Card className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{item.title}</h2>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className="break-words">{item.says}</p>
      {item.list && (
        <ul className="list-disc space-y-1 pl-5">
          {item.list.map(({ key, text, to }) => (
            <li key={key} className="break-words">
              {to ? (
                <Link to={to} className="text-indigo-700 hover:underline">
                  {text}
                </Link>
              ) : (
                text
              )}
            </li>
          ))}
        </ul>
      )}
      {item.todo && <p className="break-words text-slate-600">{item.todo}</p>}
      {item.command && (
        <pre
          tabIndex={0}
          aria-label="Command"
          className="overflow-x-auto rounded bg-slate-100 px-3 py-2 text-xs text-slate-900"
        >
          <code>{item.command}</code>
        </pre>
      )}
    </Card>
  );
}
