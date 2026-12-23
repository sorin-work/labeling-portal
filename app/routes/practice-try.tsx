import { useEffect, useRef, useState } from 'react';
import { data, Form, Link, redirect, useNavigate, useNavigation } from 'react-router';

import { KeyboardHelp } from '~/components/keyboard-help';
import { LabelingInterface } from '~/components/labeling';
import { useHotkeyPage, usePageHotkeys } from '~/components/labeling/use-hotkeys';
import { feedbackSentence, PracticeFeedback } from '~/components/practice/feedback';
import { Alert, Button, Card } from '~/components/ui';
import { useActiveTime } from '~/components/use-active-time';
import {
  InstructionsButton,
  InstructionsPanel,
  useInstructions,
  useWorkView,
  ViewOptions,
  WorkFrame,
  type WorkView,
} from '~/components/work-view';
import { emptyAnswer, parseAnswerJson, type Answer, type ImageSize } from '~/domain/answers';
import { renderMarkdown } from '~/domain/markdown';
import { withoutModels } from '~/domain/model-columns';
import { requireUser } from '~/lib/auth.server';
import { notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { markOpened } from '~/lib/practice-opened.server';
import { pageTaskData } from '~/models/files.server';
import { answerPractice, practiceFor, practiceRound } from '~/models/practice.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import { workView } from '~/models/work-layout.server';

import type { Route } from './+types/practice-try';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Practice');
}

/**
 * One practice task. The right answer and the explanation are in the response
 * only once this person has answered, and not while they try again.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const userId = current.user.id;
  const again = new URL(request.url).searchParams.has('again');
  const task = await practiceFor(project, params.practiceId, userId, again);
  if (!task) throw notFound('Practice task not found');
  const round = await practiceRound(project, userId);
  const place = round.findIndex((step) => step.id === task.id);
  const open = [...round.slice(place + 1), ...round.slice(0, place)].find(
    (step) => step.state === 'open',
  );
  const { mine } = task;
  return {
    projectId: project.id,
    id: task.id,
    number: place + 1,
    of: round.length,
    next: open?.id ?? null,
    schema: projectSchema(project),
    data: withoutModels(project, await pageTaskData(userId, project, task)),
    tries: task.tries,
    opened: markOpened({ userId, practiceTaskId: task.id }, new Date()),
    view: await workView(project, userId),
    instructionsHtml: renderMarkdown(project.instructions),
    feedback: mine && {
      answer: mine.answer,
      rightAnswer: mine.rightAnswer,
      explanationHtml: renderMarkdown(mine.explanation),
      right: mine.right,
      diff: mine.diff,
    },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const form = await request.formData();
  const stored = await answerPractice(current, project, params.practiceId, {
    answer: parseAnswerJson(form.get('answer')),
    tries: Number(form.get('tries') ?? 0),
    activeSeconds: Number(form.get('activeSeconds') ?? 0),
    opened: String(form.get('opened') ?? ''),
  });
  if (!stored.ok) {
    if (stored.status === 404) throw notFound(stored.error);
    return data({ error: stored.error }, { status: 400 });
  }
  return redirect(`/projects/${project.id}/practice/${params.practiceId}`);
}

/** Keyed by task and try: another one starts with an empty answer. */
export default function PracticeTry(props: Route.ComponentProps) {
  const { id, tries, feedback, schema } = props.loaderData;
  const view = useWorkView(schema.kind, props.loaderData.view);
  const step = `${id}:${tries}:${feedback ? 'read' : 'answer'}`;
  // what the page was opened with; anything after that came from a press of
  // the person, and then the focus goes along
  const [first] = useState(step);
  return (
    <>
      {/* here before there is something to say, or it would not be read out */}
      <p role="status" className="sr-only">
        {feedback && step !== first ? feedbackSentence(feedback) : ''}
      </p>
      <TryPage key={step} {...props} view={view} fresh={step !== first} />
    </>
  );
}

function TryPage({
  loaderData,
  actionData,
  view,
  fresh,
}: Route.ComponentProps & { view: WorkView; fresh: boolean }) {
  const { projectId, id, number, of, next, schema, tries, feedback } = loaderData;
  const [value, setValue] = useState<Answer | null>(null);
  const [size, setSize] = useState<ImageSize | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  // where practice is paid by the hour; the page never shows it
  const [activeSeconds] = useActiveTime(0, !feedback);
  const instructions = useInstructions(view.layout, false);
  const busy = useNavigation().state !== 'idle';
  const navigate = useNavigate();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const round = `/projects/${projectId}/practice`;
  const onward = next ? `${round}/${next}` : round;
  const again = `${round}/${id}?again`;
  const empty = value ? null : emptyAnswer(schema, size);
  const ready = value !== null && !busy && !imageFailed;

  // the feedback takes the focus itself
  useEffect(() => {
    if (fresh && !feedback) title.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the task comes up
  }, []);

  useHotkeyPage('practice', feedback ? 'reading' : 'answering');
  usePageHotkeys((action) => {
    if (action === 'instructions') instructions.toggle();
    else if (action === 'check') {
      if (ready) form.current?.requestSubmit();
    } else if (action === 'next') void navigate(onward);
    else if (action === 'again') void navigate(again);
    else return false;
    return true;
  });

  return (
    <WorkFrame view={view} instructions={instructions}>
      <div className="work-main">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link to={round} className="mr-auto text-sm text-indigo-700 hover:underline">
            ← Practice
          </Link>
          <InstructionsButton view={view} instructions={instructions} page="practice" />
          <ViewOptions view={view} onLayout={instructions.close} />
        </div>
        <h1 ref={title} tabIndex={-1} className="text-xl font-semibold focus:outline-none">
          Practice task {number} of {of}
        </h1>
        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {feedback ? (
          <>
            <PracticeFeedback
              schema={schema}
              data={loaderData.data}
              feedback={feedback}
              taskId={id}
              fresh={fresh}
            />
            <div className="flex flex-wrap items-center gap-3">
              <Link
                to={onward}
                className="inline-flex rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
              >
                {next ? 'Next task' : 'Back to the list'} (n)
              </Link>
              <Link
                to={again}
                className="inline-flex rounded-md bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm ring-1 ring-slate-300 hover:bg-slate-50"
              >
                Try again (t)
              </Link>
              <KeyboardHelp page="practice" schema={schema} />
            </div>
          </>
        ) : (
          <>
            <Card className="task-card">
              <LabelingInterface
                schema={schema}
                data={loaderData.data}
                value={value}
                onChange={setValue}
                onImageSize={setSize}
                onImageFailed={setImageFailed}
                viewKey={id}
              />
              {empty && (
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-3"
                  onClick={() => setValue(empty)}
                >
                  Nothing to label here
                </Button>
              )}
            </Card>
            <Form ref={form} method="post" className="flex flex-wrap items-center gap-3">
              <input type="hidden" name="answer" value={value ? JSON.stringify(value) : ''} />
              <input type="hidden" name="tries" value={tries} />
              <input type="hidden" name="activeSeconds" value={activeSeconds} />
              <input type="hidden" name="opened" value={loaderData.opened} />
              <Button type="submit" disabled={!ready}>
                Check my answer
              </Button>
              <Link to={onward} className="text-sm text-indigo-700 hover:underline">
                {next ? 'Leave it for now' : 'Back to the list'}
              </Link>
              <KeyboardHelp page="practice" schema={schema} />
            </Form>
          </>
        )}
      </div>
      <div className="work-side">
        <InstructionsPanel html={loaderData.instructionsHtml} instructions={instructions} />
      </div>
    </WorkFrame>
  );
}
