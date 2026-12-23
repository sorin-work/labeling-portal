import { Link } from 'react-router';

import { Badge, Card, EmptyState } from '~/components/ui';
import { requireUser } from '~/lib/auth.server';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { paysPractice, practiceRound, type RoundStep } from '~/models/practice.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-practice';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Practice');
}

/** The round of practice tasks for one person, with their own answers only. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const { role } = current.membership;
  return {
    projectId: project.id,
    round: await practiceRound(project, current.user.id),
    paid: paysPractice(project, role) ? project.payMode : null,
    manages: can(role, 'manageProjects'),
  };
}

const STATES: Record<
  RoundStep['state'],
  { label: string; tone: 'slate' | 'emerald' | 'sky' | 'amber' }
> = {
  open: { label: 'Not done yet', tone: 'slate' },
  right: { label: 'Right at once', tone: 'emerald' },
  later: { label: 'Right on a later try', tone: 'sky' },
  wrong: { label: 'Not right yet', tone: 'amber' },
};

export default function ProjectPractice({ loaderData }: Route.ComponentProps) {
  const { projectId, round, paid, manages } = loaderData;
  const base = `/projects/${projectId}/practice`;
  const done = round.filter((step) => step.state !== 'open').length;
  const next = round.find((step) => step.state === 'open');
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">Practice</h2>
        {manages && (
          <Link
            to={`/projects/${projectId}/practice-tasks`}
            className="text-sm font-medium text-indigo-700 hover:underline"
          >
            Manage the practice tasks
          </Link>
        )}
      </div>
      {round.length === 0 ? (
        <EmptyState title="Nothing to practise yet">
          {manages
            ? 'Add tasks with a right answer and the reason for it. People find them here.'
            : 'The managers of this project have not added any practice tasks.'}
        </EmptyState>
      ) : (
        <>
          <Card className="space-y-3 text-sm text-slate-700">
            <p>
              Answer these like real tasks. After each one you see what was right, what was not and
              why, and you can try again. This is not a test: there is no pass mark and no time
              limit.
            </p>
            <p>
              {manages
                ? 'You manage this project, so your own answers are in no number.'
                : 'The managers see how your first try at each task went, to find out where the instructions are not clear.'}
              {paid === 'PER_TASK' && ' Your first try at each task is paid like a task.'}
              {paid === 'HOURLY' &&
                ' The time you spend on your first try at each task is paid like other work.'}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {next && (
                <Link
                  to={`${base}/${next.id}`}
                  className="inline-flex rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
                >
                  {done === 0 ? 'Start' : 'Go on'}
                </Link>
              )}
              <span>
                {done === round.length
                  ? 'You have done all of them. Open any of them to look at it again.'
                  : `${done} of ${round.length} done`}
              </span>
            </div>
          </Card>
          <Card>
            <ol className="divide-y divide-slate-100 text-sm">
              {round.map((step) => (
                <li
                  key={step.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <Link to={`${base}/${step.id}`} className="text-indigo-700 hover:underline">
                    Practice task {step.number}
                  </Link>
                  <Badge tone={STATES[step.state].tone}>{STATES[step.state].label}</Badge>
                </li>
              ))}
            </ol>
          </Card>
        </>
      )}
    </div>
  );
}
