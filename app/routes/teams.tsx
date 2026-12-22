import { data, Form, Link, useNavigation } from 'react-router';

import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader } from '~/components/ui';
import { joinNames, MAX_TEAM_NAME, parseTeamName } from '~/domain/audience';
import { requireUser } from '~/lib/auth.server';
import { forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import {
  changeTeamMembers,
  createTeam,
  deleteTeam,
  listTeams,
  renameTeam,
  teamCandidates,
} from '~/models/teams.server';

import type { Route } from './+types/teams';

export function meta() {
  return [{ title: 'Teams · Labeling Portal' }];
}

async function requireTeamManager(request: Request) {
  const current = await requireUser(request);
  if (!can(current.membership.role, 'manageTeams')) throw forbidden();
  return { orgId: current.membership.orgId, userId: current.user.id };
}

export async function loader({ request }: Route.LoaderArgs) {
  const { orgId } = await requireTeamManager(request);
  const [teams, people] = await Promise.all([listTeams(orgId), teamCandidates(orgId)]);
  return { teams, people };
}

type ActionData = { error?: string; nameError?: string; message?: string };

const refused = (error: string) => data<ActionData>({ error }, { status: 400 });

export async function action({ request }: Route.ActionArgs) {
  const { orgId, userId } = await requireTeamManager(request);
  const form = await request.formData();
  const teamId = String(form.get('teamId') ?? '');
  const people = form.getAll('userId').map(String).filter(Boolean);

  switch (form.get('intent')) {
    case 'create': {
      const name = parseTeamName(String(form.get('name') ?? ''));
      if (!name.ok) return data<ActionData>({ nameError: name.error }, { status: 400 });
      const made = await createTeam(orgId, userId, name.name);
      if (!made.ok) return data<ActionData>({ nameError: made.error }, { status: 400 });
      return data<ActionData>({ message: `Made the team “${name.name}”. Now add its people.` });
    }
    case 'rename': {
      const name = parseTeamName(String(form.get('name') ?? ''));
      if (!name.ok) return refused(name.error);
      const saved = await renameTeam(orgId, userId, teamId, name.name);
      if (!saved.ok) return refused(saved.error);
      return data<ActionData>({ message: `The team is called “${name.name}”.` });
    }
    case 'add': {
      if (people.length === 0) return refused('Tick the people to add.');
      const changed = await changeTeamMembers(orgId, userId, teamId, { add: people });
      if (!changed.ok) return refused(changed.error);
      return data<ActionData>({
        message: changed.added.length
          ? `Added ${joinNames(changed.added)}.`
          : 'They were in the team already.',
      });
    }
    case 'take-out': {
      const changed = await changeTeamMembers(orgId, userId, teamId, { remove: people });
      if (!changed.ok) return refused(changed.error);
      return data<ActionData>({
        message: changed.removed.length
          ? `Took ${joinNames(changed.removed)} out. A task they are working on stays theirs to finish.`
          : 'They were not in the team any more.',
      });
    }
    case 'delete': {
      const gone = await deleteTeam(orgId, userId, teamId);
      if (!gone.ok) return refused(gone.error);
      return data<ActionData>({ message: `Deleted the team “${gone.name}”.` });
    }
    default:
      return refused('Unknown action.');
  }
}

export default function Teams({ loaderData, actionData }: Route.ComponentProps) {
  const { teams, people } = loaderData;
  const result = actionData as ActionData | undefined;
  const navigation = useNavigation();
  return (
    <div>
      <PageHeader
        title="Teams"
        subtitle="Groups of people a batch can be for. A team opens no project to anyone: its people have to be on the project too."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          {result?.message && <Alert tone="success">{result.message}</Alert>}
          {result?.error && <Alert>{result.error}</Alert>}
          <h2 className="sr-only">All teams</h2>
          {teams.length === 0 ? (
            <EmptyState title="No teams yet">
              Make one, put people in it, and choose it on a batch.
            </EmptyState>
          ) : (
            teams.map((team) => {
              const inside = new Set(team.members.map((m) => m.id));
              const outside = people.filter((p) => !inside.has(p.id));
              return (
                <Card key={team.id} className="space-y-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 flex-1 text-base font-semibold break-words">
                      {team.name}
                    </h3>
                    <Form
                      method="post"
                      onSubmit={(event) => {
                        if (!confirm(`Delete the team ${team.name}?`)) event.preventDefault();
                      }}
                    >
                      <input type="hidden" name="teamId" value={team.id} />
                      <Button
                        name="intent"
                        value="delete"
                        variant="ghost"
                        className="text-rose-700"
                        aria-label={`Delete the team ${team.name}`}
                      >
                        Delete
                      </Button>
                    </Form>
                  </div>
                  {team.members.length === 0 ? (
                    <p className="text-slate-500">Nobody is in it yet.</p>
                  ) : (
                    <ul className="flex flex-wrap gap-2" aria-label={`People in ${team.name}`}>
                      {team.members.map((member) => (
                        <li
                          key={member.id}
                          className="flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-3 pr-1"
                        >
                          <span className="break-words">{member.name}</span>
                          {!member.labels && <Badge tone="amber">does not label</Badge>}
                          <Form method="post" className="flex">
                            <input type="hidden" name="teamId" value={team.id} />
                            <input type="hidden" name="userId" value={member.id} />
                            <button
                              name="intent"
                              value="take-out"
                              aria-label={`Take ${member.name} out of ${team.name}`}
                              className="rounded-full px-1.5 text-slate-600 hover:bg-slate-200"
                            >
                              ×
                            </button>
                          </Form>
                        </li>
                      ))}
                    </ul>
                  )}
                  {team.batches.length > 0 && (
                    <p className="text-slate-600">
                      Batches with work left for it:{' '}
                      {team.batches.slice(0, 5).map((batch, i) => (
                        <span key={batch.id}>
                          {i > 0 && ', '}
                          <Link
                            to={`/projects/${batch.project.id}/batches/${batch.id}`}
                            className="text-indigo-700 hover:underline"
                          >
                            {batch.name}
                          </Link>{' '}
                          ({batch.project.name})
                        </span>
                      ))}
                      {team.batches.length > 5 && ` and ${team.batches.length - 5} more`}
                    </p>
                  )}
                  {outside.length > 0 && (
                    <details key={`add-${team.members.length}`}>
                      <summary className="cursor-pointer text-indigo-700">
                        Add people<span className="sr-only"> to {team.name}</span>
                      </summary>
                      <Form method="post" className="mt-2 space-y-2">
                        <input type="hidden" name="teamId" value={team.id} />
                        <fieldset>
                          <legend className="sr-only">People to add to {team.name}</legend>
                          <ul className="max-h-60 gap-x-4 overflow-y-auto sm:columns-2">
                            {outside.map((person) => (
                              <li key={person.id}>
                                <label className="flex items-start gap-2 py-0.5">
                                  <input
                                    type="checkbox"
                                    name="userId"
                                    value={person.id}
                                    className="mt-1"
                                  />
                                  <span className="min-w-0 break-words">{person.name}</span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        </fieldset>
                        <Button name="intent" value="add" variant="secondary">
                          Add to the team
                        </Button>
                      </Form>
                    </details>
                  )}
                  <details key={`name-${team.name}`}>
                    <summary className="cursor-pointer text-indigo-700">
                      Rename<span className="sr-only"> {team.name}</span>
                    </summary>
                    <Form method="post" className="mt-2 flex max-w-md gap-2">
                      <input type="hidden" name="teamId" value={team.id} />
                      <Input
                        name="name"
                        defaultValue={team.name}
                        maxLength={MAX_TEAM_NAME}
                        required
                        aria-label={`New name for ${team.name}`}
                      />
                      <Button name="intent" value="rename" variant="secondary">
                        Save
                      </Button>
                    </Form>
                  </details>
                </Card>
              );
            })
          )}
        </div>
        <Card className="h-fit">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Make a team
          </h2>
          <Form method="post" className="space-y-3" key={teams.length}>
            <Field
              label="Name"
              htmlFor="team-name"
              error={result?.nameError}
              hint="Its people can see the name, but not who else is in it."
            >
              <Input id="team-name" name="name" maxLength={MAX_TEAM_NAME} required />
            </Field>
            <Button
              name="intent"
              value="create"
              className="w-full"
              disabled={navigation.state !== 'idle'}
            >
              Make team
            </Button>
          </Form>
        </Card>
      </div>
    </div>
  );
}
