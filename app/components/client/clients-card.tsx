import { Form, useNavigation } from 'react-router';

import type { ClientSettings } from '~/models/client-access.server';

import { Button, Card } from '../ui';

/** On the members page: the clients who can follow the project, and whether they may download. */
export function ClientsCard({ settings }: { settings: ClientSettings }) {
  const { clients, candidates, mayExport, open } = settings;
  const busy = useNavigation().state !== 'idle';
  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">Clients</h2>
      <p className="text-sm text-slate-600">
        They follow the progress, look at finished tasks and accept batches or send them back. They
        read “Annotator 1” in place of names, and never see gold tasks, times or money.
      </p>
      {clients.length > 0 && !open && (
        <p className="mt-2 text-sm text-amber-800">
          They do not see the project now: only an active or a paused one is shown to them.
        </p>
      )}
      {clients.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {clients.map((client) => (
            <li key={client.id} className="flex flex-wrap items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium break-words">{client.name}</div>
                <div className="text-xs break-all text-slate-600">{client.email}</div>
              </div>
              <Form method="post">
                <input type="hidden" name="userId" value={client.id} />
                <Button
                  name="intent"
                  value="client-remove"
                  variant="ghost"
                  className="text-rose-700"
                  disabled={busy}
                >
                  Remove<span className="sr-only"> {client.name}</span>
                </Button>
              </Form>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 ? (
        <Form method="post" className="mt-3 flex flex-wrap gap-2">
          <select
            name="userId"
            aria-label="Client to add"
            className="min-w-0 flex-1 basis-40 rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
          >
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <Button name="intent" value="client-add" variant="secondary" disabled={busy}>
            Add client
          </Button>
        </Form>
      ) : (
        clients.length === 0 && (
          <p className="mt-3 text-sm text-slate-600">
            The organisation has no clients. An admin adds one on the People page, with the role
            Client.
          </p>
        )
      )}
      {(clients.length > 0 || mayExport) && (
        <Form method="post" className="mt-4 border-t border-slate-100 pt-3 text-sm">
          <input type="hidden" name="allowed" value={mayExport ? 'no' : 'yes'} />
          <p className="mb-2 text-slate-600">
            {mayExport
              ? 'They can download the results of finished tasks.'
              : 'They cannot download the results.'}
          </p>
          <Button name="intent" value="client-export" variant="secondary" disabled={busy}>
            {mayExport ? 'Stop downloads' : 'Allow downloads'}
          </Button>
        </Form>
      )}
    </Card>
  );
}
