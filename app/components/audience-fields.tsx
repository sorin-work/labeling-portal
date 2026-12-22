import { useState, type ReactNode } from 'react';
import { Form, Link } from 'react-router';

import { describeAudience, type AudienceNames } from '~/domain/audience';

import { Button } from './ui';

type Options = {
  teams: Array<{ id: string; name: string; people: number; onProject: number }>;
  tags: Array<{ tag: string; people: number }>;
  people: Array<{ id: string; name: string; onProject: boolean }>;
};

type Chosen = { names: AudienceNames; teamIds: string[]; userIds: string[] };

function Group({
  title,
  name,
  items,
  chosen,
  empty,
}: {
  title: string;
  name: string;
  items: Array<{ value: string; label: string; note?: string }>;
  chosen: string[];
  empty: ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
      </legend>
      {items.length === 0 ? (
        <p className="mt-1 text-xs text-slate-500">{empty}</p>
      ) : (
        <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto py-0.5 pl-0.5">
          {items.map((item) => (
            <li key={item.value}>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  name={name}
                  value={item.value}
                  defaultChecked={chosen.includes(item.value)}
                  className="mt-1"
                />
                <span className="min-w-0 break-words">
                  {item.label}{' '}
                  {item.note && <span className="text-xs text-slate-500">{item.note}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * Who a batch is for: everyone, or any of the teams, tags and people ticked.
 * The lists are only there while "Only" is picked, so what is ticked is what
 * is sent. `readAudience` in domain/audience.ts reads the fields.
 */
export function AudienceFields({ options, chosen }: { options: Options; chosen?: Chosen }) {
  const [only, setOnly] = useState(chosen ? chosen.names !== null : false);
  const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="text-sm font-medium text-slate-700">Who is it for?</legend>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="audience"
          value="everyone"
          checked={!only}
          onChange={() => setOnly(false)}
        />
        Everyone on the project
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="audience"
          value="chosen"
          checked={only}
          onChange={() => setOnly(true)}
        />
        Only certain teams, tags or people
      </label>
      {only && (
        <div className="space-y-3 rounded-md p-3 ring-1 ring-slate-200">
          <p className="text-xs text-slate-600">
            Whoever is in any of these gets its tasks, if they are on the project. Annotators are
            not told who a batch is for.
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Group
              title="Teams"
              name="audienceTeam"
              chosen={chosen?.teamIds ?? []}
              empty={
                <>
                  There are no teams yet.{' '}
                  <Link to="/teams" className="text-indigo-700 underline">
                    Make one
                  </Link>
                  .
                </>
              }
              items={options.teams.map((team) => ({
                value: team.id,
                label: team.name,
                note: `${people(team.people)}, ${team.onProject} on this project`,
              }))}
            />
            <Group
              title="Tags"
              name="audienceTag"
              chosen={chosen?.names?.tags ?? []}
              empty="Nobody on the project has a tag. Set them on the Members tab."
              items={options.tags.map(({ tag, people: n }) => ({
                value: tag,
                label: tag,
                note: n === 0 ? 'nobody has it' : people(n),
              }))}
            />
            <Group
              title="People"
              name="audiencePerson"
              chosen={chosen?.userIds ?? []}
              empty="No annotator is on the project yet."
              items={options.people.map((person) => ({
                value: person.id,
                label: person.name,
                note: person.onProject ? undefined : 'not on the project',
              }))}
            />
          </div>
        </div>
      )}
    </fieldset>
  );
}

/** Who a batch is for, on its page, with the form to change it folded away. */
export function AudienceForm({ options, ...chosen }: Chosen & { options: Options }) {
  return (
    <details
      // a save that went through folds it again and starts from what was saved
      key={JSON.stringify(chosen)}
      className="mb-4 rounded-lg bg-white px-4 py-3 text-sm shadow-sm ring-1 ring-slate-200"
    >
      <summary className="cursor-pointer break-words">
        For <span className="font-medium">{describeAudience(chosen.names)}</span>
        <span className="ml-2 text-indigo-700">Change</span>
      </summary>
      <Form method="post" className="mt-3 space-y-3">
        <AudienceFields options={options} chosen={chosen} />
        <p className="text-xs text-slate-600">
          It counts from the next task anyone asks for. Someone who is working on a task from this
          batch can finish it, and is paid for it.
        </p>
        <Button name="intent" value="audience" variant="secondary">
          Save who it is for
        </Button>
      </Form>
    </details>
  );
}
