import { Link } from 'react-router';

import { Card } from '~/components/ui';
import { describeFirstTries } from '~/domain/practice';

const linkButton =
  'inline-flex rounded-md bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-slate-300 hover:bg-slate-50';

/** The way in for whoever works on the project, on its overview. */
export function PracticeCard({
  projectId,
  done,
  of,
}: {
  projectId: string;
  done: number;
  of: number;
}) {
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="font-medium">Practice</div>
        <div className="text-sm text-slate-500">
          {of === 1 ? 'One example' : `${of} examples`} with the right answer and the reason for it.
          Nothing in there is a test.
          {done > 0 && ` You have done ${done === of ? 'all of them' : `${done} of ${of}`}.`}
        </div>
      </div>
      <Link to={`/projects/${projectId}/practice`} className={linkButton}>
        {done === 0 ? 'Practise' : done < of ? 'Go on practising' : 'Look at them again'}
      </Link>
    </Card>
  );
}

/** Beside the qualification test: the place to learn what it asks. */
export function PracticeHint({ projectId, tasks }: { projectId: string; tasks: number }) {
  if (tasks === 0) return null;
  return (
    <p className="text-sm text-slate-600">
      Want to try the work first?{' '}
      <Link to={`/projects/${projectId}/practice`} className="text-indigo-700 underline">
        Practise on {tasks === 1 ? 'an example' : `${tasks} examples`}
      </Link>{' '}
      that say what is right and why. It does not count for the test.
    </p>
  );
}

/** The way in from the project settings. */
export function PracticeTasksLink({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Practice tasks
      </h2>
      <p className="text-sm text-slate-600">
        Examples with a right answer and the reason for it. People learn from them before and
        between their work.
      </p>
      <Link
        to={`/projects/${projectId}/practice-tasks`}
        className="text-sm font-medium text-indigo-700 hover:underline"
      >
        Open the practice tasks
      </Link>
    </div>
  );
}

/** On the members page: which practice tasks most people get wrong, and where to read more. */
export function PracticeSummary({
  projectId,
  hard,
  practised,
}: {
  projectId: string;
  /** those most people get wrong at the first try */
  hard: Array<{ id: string; position: number; tried: number; wrong: number }>;
  practised: number;
}) {
  return (
    <Card className="space-y-2 text-sm text-slate-600">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Practice</h2>
      <p>
        {practised === 0
          ? 'Nobody has practised yet.'
          : `${practised === 1 ? 'One person has' : `${practised} people have`} practised.`}
      </p>
      {hard.length > 0 && (
        <>
          <p>Most people get these wrong at first:</p>
          <ul className="list-disc pl-5">
            {hard.map((task) => (
              <li key={task.id}>
                <Link
                  to={`/projects/${projectId}/practice-tasks/${task.id}`}
                  className="text-indigo-700 hover:underline"
                >
                  Practice task {task.position}
                </Link>
                : {describeFirstTries(task)}
              </li>
            ))}
          </ul>
        </>
      )}
      <Link
        to={`/projects/${projectId}/practice-tasks`}
        className="font-medium text-indigo-700 hover:underline"
      >
        Open the practice tasks
      </Link>
    </Card>
  );
}
