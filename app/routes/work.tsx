import type { Prisma } from '@prisma/client';
import { useEffect, useRef, useState } from 'react';
import { data, Form, Link, redirect, useFetcher, useNavigation } from 'react-router';

import { CommentPanel } from '~/components/comment-panel';
import { Countdown } from '~/components/countdown';
import { WhatChangedLink } from '~/components/instructions/what-changed-link';
import { DraftNote } from '~/components/draft-note';
import { KeyboardHelp } from '~/components/keyboard-help';
import { useHotkeyPage, usePageHotkeys } from '~/components/labeling/use-hotkeys';
import { HAND_IN_ANYWAY, SubmissionChecks } from '~/components/submission-checks';
import { SuggestionNote } from '~/components/suggestion-note';
import { TaskContext } from '~/components/task-context';
import { TimeWarning } from '~/components/time-warning';
import { formatDuration, useActiveTime } from '~/components/use-active-time';
import { noImplicitSubmit } from '~/components/no-implicit-submit';
import { useRestoreFocus } from '~/components/use-dialog-focus';
import { useDraftSave } from '~/components/use-draft-save';
import { LabelingInterface } from '~/components/labeling';
import { Alert, Button, Card } from '~/components/ui';
import {
  InstructionsButton,
  InstructionsPanel,
  ReadInstructions,
  useInstructions,
  useWorkView,
  ViewOptions,
  WorkFrame,
  type WorkView,
} from '~/components/work-view';
import {
  emptyAnswer,
  parseAnswerJson,
  validateAnswer,
  type Answer,
  type ImageSize,
} from '~/domain/answers';
import { extensionPayNote } from '~/domain/active-time';
import { parseConfirmed } from '~/domain/checks';
import { startOfUtcDay } from '~/domain/daily-limit';
import { droppedNote, fitDraft } from '~/domain/drafts';
import { sameAnswer } from '~/domain/gold';
import { pageShortcut } from '~/domain/hotkeys';
import { withoutImportId } from '~/domain/import';
import { withoutModels } from '~/domain/model-columns';
import { SKIP_REASONS } from '~/domain/skip';
import { takeBackRefusal, takeBackUntil } from '~/domain/take-back';
import { renderMarkdown } from '~/domain/markdown';
import { describeSuggestion } from '~/domain/prelabel';
import { assignmentRef } from '~/domain/reference';
import { extensionsLeft, MAX_EXTENSIONS } from '~/domain/time-limit';
import { requireUser } from '~/lib/auth.server';
import { userTag } from '~/lib/user-tag.server';
import { prisma } from '~/lib/db.server';
import { notFound } from '~/lib/http';
import { checksForPage } from '~/models/checks.server';
import { instructionsNews } from '~/models/instructions.server';
import { projectSchema } from '~/models/projects.server';
import {
  claimNextTask,
  clearSuggestionTaken,
  extendAssignment,
  releaseAssignment,
  markSuggestionTaken,
  releaseExpiredClaims,
  skipAssignment,
  submitAssignment,
  takeBackState,
  takeBackSubmission,
} from '~/models/queue.server';
import { pageTaskData } from '~/models/files.server';
import { ownOrderData } from '~/models/ranking-order.server';
import { workView } from '~/models/work-layout.server';

import type { Route } from './+types/work';

export function meta() {
  return [{ title: 'Labeling · Labeling Portal' }];
}

async function loadOwnAssignment(assignmentId: string, userId: string) {
  const assignment = await prisma.assignment.findFirst({
    where: { id: assignmentId, userId },
    include: { task: { include: { batch: { select: { name: true } } } }, project: true },
  });
  if (!assignment) throw notFound('Task not found');
  return assignment;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { user } = await requireUser(request);
  const assignment = await loadOwnAssignment(params.assignmentId, user.id);
  if (assignment.status === 'ACTIVE' && assignment.expiresAt <= new Date()) {
    await releaseExpiredClaims(assignment.projectId);
    throw redirect(`/projects/${assignment.projectId}?queue=expired`);
  }
  if (assignment.status !== 'ACTIVE') {
    throw redirect(`/projects/${assignment.projectId}`);
  }
  const { project, task } = assignment;
  const schema = projectSchema(project);
  // unfinished work from before a reload; the page starts from it
  const draft = fitDraft(schema, task.data, assignment.draft);
  // A suggested answer, shown as a suggestion: it is the answer only once the
  // annotator takes it. Read like a draft, so a schema edit since cannot
  // offer something the schema refuses.
  const suggestion = fitDraft(schema, task.data, task.suggestion).answer;
  // without the columns that say which model wrote what
  const shown = await ownOrderData(
    user.id,
    project,
    schema,
    task,
    withoutModels(project, await pageTaskData(user.id, project, task)),
  );
  const lastSubmission = await prisma.assignment.findFirst({
    where: { projectId: project.id, userId: user.id, status: 'SUBMITTED' },
    orderBy: { submittedAt: 'desc' },
    select: { id: true, submittedAt: true },
  });
  // the task just handed in can be taken back for a short while
  const now = new Date();
  const lastState = lastSubmission
    ? await takeBackState(prisma, lastSubmission.id, user.id, now)
    : null;
  const takeBack =
    lastSubmission && lastState && lastState.submittedAt && !takeBackRefusal(lastState, now)
      ? { id: lastSubmission.id, until: takeBackUntil(lastState.submittedAt).toISOString() }
      : null;
  const instructionsChanged = await instructionsNews(project, user.id, lastSubmission, assignment);
  return {
    // the key of unsaved work in the tab; the user's id does not leave the server
    userTag: userTag(user.id),
    view: await workView(project, user.id),
    instructionsChanged,
    // nothing handed in here yet: the instructions have to be on screen
    firstTask: lastSubmission === null,
    takeBack,
    assignment: {
      id: assignment.id,
      claimedAt: assignment.claimedAt.toISOString(),
      expiresAt: assignment.expiresAt.toISOString(),
      extensionsLeft: extensionsLeft(assignment.extensions),
      extensionPayNote: extensionPayNote(project.timeLimitMinutes, project.payMode),
      draft: draft.answer,
      draftNote: droppedNote(schema, draft.dropped, draft.droppedValues),
      draftSeconds: assignment.draftSeconds,
    },
    project: { id: project.id, name: project.name },
    instructionsHtml: renderMarkdown(project.instructions),
    schema,
    checks: checksForPage(assignment),
    // Nothing that identifies the task itself is sent: not its id (a gold task
    // that was added later has a younger one than its neighbours), not its
    // external id and not the id column of its import row (a gold copy has
    // none of its own). The page keys on the assignment, and the annotator
    // gets a reference cut from the assignment's id to quote in a report.
    task: {
      ref: assignmentRef(assignment.id),
      batch: task.batch.name,
      data: withoutImportId(shown),
    },
    suggestion: suggestion && {
      answer: suggestion,
      text: describeSuggestion(schema, shown, suggestion),
      // taken already, before a reload
      taken: assignment.fromSuggestion,
    },
    doneToday: await prisma.assignment.count({
      where: {
        projectId: project.id,
        userId: user.id,
        status: 'SUBMITTED',
        // the same count the daily limit goes by (`dailyCount`)
        submittedAt: { gte: startOfUtcDay(new Date()) },
      },
    }),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { user } = await requireUser(request);
  const assignment = await loadOwnAssignment(params.assignmentId, user.id);
  const form = await request.formData();
  const intent = form.get('intent');

  if (intent === 'extend') {
    const result = await extendAssignment(
      assignment.id,
      user.id,
      assignment.project.timeLimitMinutes,
    );
    if (!result.ok) {
      return data(
        {
          error:
            result.error === 'no_extensions_left'
              ? `You already got extra time ${MAX_EXTENSIONS} times on this task.`
              : result.error === 'too_early'
                ? 'More time can be asked for in the last two minutes.'
                : 'This task is no longer yours.',
        },
        { status: 409 },
      );
    }
    return redirect(`/work/${assignment.id}`);
  }

  if (intent === 'take-suggestion') {
    // the page tells the server when the suggestion was taken; a submission reads it from there
    const marked = await markSuggestionTaken(assignment.id, user.id);
    return data({ error: marked ? null : 'This task is no longer yours.' });
  }
  if (intent === 'untake-suggestion') {
    // undone past "Start from the suggestion": the answer is no longer started from it
    const cleared = await clearSuggestionTaken(assignment.id, user.id);
    return data({ error: cleared ? null : 'This task is no longer yours.' });
  }

  if (intent === 'take-back') {
    const id = String(form.get('submissionId') ?? '');
    const taken = await takeBackSubmission(id, user.id);
    if (!taken.ok) {
      return data(
        {
          error:
            taken.error === 'too_late'
              ? 'The time to take that task back has run out.'
              : 'That task can no longer be taken back.',
        },
        { status: 409 },
      );
    }
    return redirect(`/my-work/${id}`);
  }

  if (intent === 'release') {
    await releaseAssignment(assignment.id, user.id);
    return redirect(`/projects/${assignment.projectId}`);
  }

  if (intent === 'skip') {
    const choice = String(form.get('reason') ?? '');
    const detail = String(form.get('detail') ?? '').trim();
    if (!SKIP_REASONS.includes(choice)) {
      return data({ error: 'Pick a reason for skipping.' }, { status: 400 });
    }
    if (choice === 'Other' && !detail) {
      return data({ error: 'Tell us why you are skipping this task.' }, { status: 400 });
    }
    const reason = detail ? `${choice}: ${detail.slice(0, 500)}` : choice;
    const result = await skipAssignment(assignment.id, user.id, reason);
    if (!result.ok) return data({ error: 'This task is no longer yours.' }, { status: 409 });
  } else {
    const schema = projectSchema(assignment.project);
    const checked = validateAnswer(
      schema,
      assignment.task.data,
      parseAnswerJson(form.get('answer')),
    );
    if (!checked.ok) return data({ error: checked.error }, { status: 400 });
    const result = await submitAssignment(assignment.id, user.id, {
      answer: checked.answer as Prisma.InputJsonValue,
      activeSeconds: Number(form.get('activeSeconds') ?? 0),
      reviewRequired: assignment.project.reviewRequired,
      reviewSamplePercent: assignment.project.reviewSamplePercent,
      confirmed: intent === HAND_IN_ANYWAY ? parseConfirmed(form.get('seenWarnings')) : [],
    });
    if (!result.ok && result.error === 'checks') {
      return data({ error: null, refused: result.findings }, { status: 422 });
    }
    if (!result.ok && result.error === 'expired') {
      return redirect(`/projects/${assignment.projectId}?queue=expired`);
    }
    if (!result.ok) return data({ error: 'This task is no longer yours.' }, { status: 409 });
  }

  const next = await claimNextTask(assignment.project, user.id);
  if (!next.ok) return redirect(`/projects/${assignment.projectId}?queue=${next.reason}`);
  return redirect(`/work/${next.assignment.id}`);
}

/**
 * "Submit and next" moves from one assignment to the next without leaving this
 * route, so React would keep the page's state. The key makes the answer, the
 * skip form, the working time and the autosave start fresh for every task.
 */
export default function Work(props: Route.ComponentProps) {
  const { assignment, task, doneToday } = props.loaderData;
  // outside the key: the person's view is the same for the next task
  const view = useWorkView(props.loaderData.schema.kind, props.loaderData.view);
  // After "Submit and next" the new task is said in a live region that stays
  // on the page, and focus goes to the task.
  const firstId = useRef(assignment.id);
  const next = assignment.id !== firstId.current;
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (assignment.id === firstId.current) return;
    setSaid(`Next task loaded, reference ${task.ref}. ${doneToday} done today.`);
  }, [assignment.id, task.ref, doneToday]);
  return (
    <>
      <p role="status" className="sr-only">
        {said}
      </p>
      <WorkPage key={assignment.id} {...props} next={next} view={view} />
    </>
  );
}

function WorkPage({
  loaderData,
  actionData,
  next,
  view,
}: Route.ComponentProps & { next: boolean; view: WorkView }) {
  const { assignment, project, schema, task, instructionsHtml, instructionsChanged } = loaderData;
  const instructions = useInstructions(view.layout, instructionsChanged || loaderData.firstTask);
  // A draft wins over the suggestion; the suggestion is never the answer by itself.
  const [answer, setAnswer] = useState<Answer | null>(assignment.draft);
  const [fromSuggestion, setFromSuggestion] = useState(loaderData.suggestion?.taken ?? false);
  const suggestionTaken = useFetcher();
  // the answer just before the suggestion was taken on this page, so an undo
  // that goes back to it can take the mark back too
  const beforeTake = useRef<Answer | null | undefined>(undefined);
  const takeSuggestion = () => {
    if (!loaderData.suggestion) return;
    beforeTake.current = answer;
    setAnswer(structuredClone(loaderData.suggestion.answer));
    setFromSuggestion(true);
    // the server keeps that it was taken; the submission reads it from there
    suggestionTaken.submit({ intent: 'take-suggestion' }, { method: 'post' });
  };
  /**
   * Every change to the answer. Undo can go back past "Start from the
   * suggestion" (spans keep a history): then the answer is not started from
   * it any more, and the server is told, and a redo marks it again.
   */
  const changeAnswer = (next: Answer) => {
    setAnswer(next);
    const suggestion = loaderData.suggestion?.answer;
    if (beforeTake.current === undefined || !suggestion) return;
    const before = beforeTake.current ?? emptyAnswer(schema, imageSize);
    if (fromSuggestion && sameAnswer(next, before) && !sameAnswer(next, suggestion)) {
      setFromSuggestion(false);
      suggestionTaken.submit({ intent: 'untake-suggestion' }, { method: 'post' });
    } else if (!fromSuggestion && sameAnswer(next, suggestion)) {
      setFromSuggestion(true);
      suggestionTaken.submit({ intent: 'take-suggestion' }, { method: 'post' });
    }
  };
  // A text without entities or an image without objects is submitted as it
  // is: nothing marked is the answer. For boxes that needs the loaded image.
  const [imageSize, setImageSize] = useState<ImageSize | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const toSubmit = answer ?? emptyAnswer(schema, imageSize);
  const [skipping, setSkipping] = useState(false);
  const skipForm = useRef<HTMLFormElement>(null);

  // closing the skip form puts the cursor back where it was (before the
  // effect below moves it into the form)
  useRestoreFocus(skipping);
  useEffect(() => {
    if (skipping) skipForm.current?.querySelector<HTMLInputElement>('input[type=radio]')?.focus();
  }, [skipping]);
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';
  const [activeSeconds, raiseActiveSeconds] = useActiveTime(assignment.draftSeconds);
  // a question in the comment panel can release the task, too
  const [lettingGo, setLettingGo] = useState(false);
  const draftState = useDraftSave({
    url: `/work/${assignment.id}/draft`,
    user: loaderData.userTag,
    answer,
    seconds: activeSeconds,
    restored: assignment.draft !== null,
    // Submit, skip and release end the claim; a save after them would be
    // refused. Asking for more time and the layout's sign-out do not.
    handingIn:
      lettingGo ||
      (navigation.formAction === `/work/${assignment.id}` &&
        navigation.formData?.get('intent') !== 'extend'),
    onRecover: (unsaved) => {
      const fitted = fitDraft(schema, task.data, unsaved.draft).answer;
      if (fitted) setAnswer(fitted);
      raiseActiveSeconds(unsaved.seconds);
    },
  });
  const submitRef = useRef<HTMLButtonElement>(null);
  const taskRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (next) taskRef.current?.focus({ preventScroll: true });
  }, [next]);
  const skipRef = useRef<HTMLButtonElement>(null);

  // The keys of this page are rows of the key map (domain/hotkeys.ts). While
  // the skip form is open the labeling interface gets no keys.
  useHotkeyPage('work', skipping ? 'skipping' : 'labeling');
  usePageHotkeys((action) => {
    // Ctrl+Enter hands in what the page is on: the task, or with the skip
    // form open the skip. It never submits the task from the skip form.
    if (action === 'submit') submitRef.current?.click();
    else if (action === 'confirmSkip') skipRef.current?.click();
    else if (action === 'skip') setSkipping(true);
    else if (action === 'closeSkip') setSkipping(false);
    else if (action === 'instructions') instructions.toggle();
    else return false;
    return true;
  });

  return (
    // The same tree in every layout: `app.css` arranges it. The parts are in
    // the order they are seen in all of them, so Tab follows the page.
    <WorkFrame view={view} instructions={instructions}>
      <div className="work-main">
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <div className="mr-auto">
            <Link
              to={`/projects/${project.id}`}
              className="text-sm text-indigo-700 hover:underline"
            >
              {project.name}
            </Link>
            <span className="work-extra ml-2 text-xs text-slate-500">{task.batch}</span>
            <span
              className="ml-2 font-mono text-xs text-slate-500"
              title="Quote this reference when you report a problem with this task"
            >
              ref {task.ref}
            </span>
            <span className="work-extra ml-3 text-xs text-slate-500">
              {loaderData.doneToday} done today
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
            {/* room for the usual note, so that a save does not move the task down */}
            <span className="min-w-20 text-right">
              <DraftNote state={draftState} />
            </span>
            <KeyboardHelp page="work" schema={schema} />
            <span
              className="text-xs text-slate-500"
              title="Time you have actively worked on this task"
            >
              Working time {formatDuration(activeSeconds)}
            </span>
            <Countdown expiresAt={assignment.expiresAt} />
          </div>
          <InstructionsButton view={view} instructions={instructions} page="work" />
          {/* last: its choices open in a row of their own under this one */}
          <ViewOptions view={view} onLayout={instructions.close} />
        </div>
        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {loaderData.takeBack && <TakeBack key={loaderData.takeBack.id} {...loaderData.takeBack} />}
        {assignment.draftNote && <Alert tone="info">{assignment.draftNote}</Alert>}
        <TimeWarning
          key={assignment.expiresAt}
          expiresAt={assignment.expiresAt}
          extensionsLeft={assignment.extensionsLeft}
          payNote={assignment.extensionPayNote}
        />
        {instructionsChanged && (
          <Alert tone="info">
            <p>
              The instructions were updated since{' '}
              {loaderData.firstTask ? 'you took this task' : 'your last submission'}. Please read
              them again before you continue.
            </p>
            <ReadInstructions instructions={instructions} />
            <WhatChangedLink to={`/projects/${project.id}/instructions`} />
          </Alert>
        )}
        {loaderData.suggestion && (
          <SuggestionNote
            text={loaderData.suggestion.text}
            taken={fromSuggestion}
            hasAnswer={answer !== null}
            onTake={takeSuggestion}
          />
        )}
        <section ref={taskRef} tabIndex={-1} aria-label="Task" className="focus:outline-none">
          <Card className="task-card">
            <LabelingInterface
              key={assignment.id}
              schema={schema}
              data={task.data}
              value={answer}
              onChange={changeAnswer}
              onImageSize={setImageSize}
              onImageFailed={setImageFailed}
              viewKey={assignment.id}
            />
          </Card>
        </section>
        <TaskContext schema={schema} data={task.data} />
        {/* what the person should see before they hand in goes here, above the buttons */}
        <Form method="post" className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="answer" value={toSubmit ? JSON.stringify(toSubmit) : ''} />
          <input type="hidden" name="activeSeconds" value={activeSeconds} />
          <SubmissionChecks
            checks={loaderData.checks}
            schema={schema}
            data={task.data}
            answer={toSubmit}
            seconds={activeSeconds}
            result={actionData}
            disabled={busy || !toSubmit || imageFailed}
          />
          <Button
            ref={submitRef}
            type="submit"
            name="intent"
            value="submit"
            // a picture that did not load cannot be labelled: Skip is the way on
            disabled={busy || !toSubmit || imageFailed}
            title={`Shortcut: ${pageShortcut('work', 'submit')}`}
          >
            Submit and next
          </Button>
          <Button
            type="button"
            variant="secondary"
            title={`Shortcut: ${pageShortcut('work', 'skip')}`}
            aria-expanded={skipping}
            onClick={() => setSkipping((s) => !s)}
          >
            Skip…
          </Button>
          <Button
            type="submit"
            name="intent"
            value="release"
            variant="ghost"
            formNoValidate
            disabled={busy}
            title="Stop for now and give the task back to the queue"
            onClick={(event) => {
              if (
                answer &&
                !confirm('Your answer for this task has not been submitted. Release it anyway?')
              ) {
                event.preventDefault();
              }
            }}
          >
            Stop and release
          </Button>
        </Form>
        {skipping && (
          <Form
            ref={skipForm}
            method="post"
            onKeyDown={noImplicitSubmit}
            className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-slate-200"
          >
            <fieldset className="space-y-1">
              <legend className="mb-1 text-sm font-medium">Why are you skipping this task?</legend>
              {SKIP_REASONS.map((reason, i) => (
                <label key={reason} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="reason" value={reason} defaultChecked={i === 0} />
                  {reason}
                </label>
              ))}
            </fieldset>
            <textarea
              name="detail"
              aria-label="Details"
              rows={2}
              placeholder="Details (required for Other)"
              className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
            />
            <Button
              ref={skipRef}
              type="submit"
              name="intent"
              value="skip"
              variant="secondary"
              disabled={busy}
              title={`Shortcut: ${pageShortcut('work', 'confirmSkip')}`}
            >
              Skip task
            </Button>
          </Form>
        )}
      </div>
      {/* beside the task or under it, depending on the layout: one panel after another */}
      <div className="work-side">
        <InstructionsPanel html={instructionsHtml} instructions={instructions} />
        <CommentPanel
          place={{ assignmentId: assignment.id }}
          schema={schema}
          data={task.data}
          answers={{ [assignment.id]: answer }}
          live
          claim={{
            projectId: project.id,
            hasAnswer: answer !== null,
            onLettingGo: setLettingGo,
          }}
        />
      </div>
    </WorkFrame>
  );
}

/**
 * "Take back the last task", for `TAKE_BACK_MINUTES` after a submission. It
 * goes away by itself when the time is up; the server checks the time again.
 */
function TakeBack({ id, until }: { id: string; until: string }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const left = new Date(until).getTime() - Date.now();
    if (left <= 0) {
      setOpen(false);
      return;
    }
    const timer = window.setTimeout(() => setOpen(false), left);
    return () => window.clearTimeout(timer);
  }, [until]);
  if (!open) return null;
  return (
    <Form method="post" className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
      <input type="hidden" name="submissionId" value={id} />
      <span>Handed in the last task by mistake?</span>
      <Button name="intent" value="take-back" variant="secondary">
        Take back the last task
      </Button>
    </Form>
  );
}
