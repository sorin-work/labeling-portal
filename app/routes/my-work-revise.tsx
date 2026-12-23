import type { Prisma } from '@prisma/client';
import { useState } from 'react';
import { data, Form, Link, redirect, useNavigation } from 'react-router';

import { CommentPanel } from '~/components/comment-panel';
import { DisputePanel } from '~/components/dispute-panel';
import { WhatChangedLink } from '~/components/instructions/what-changed-link';
import { DraftNote } from '~/components/draft-note';
import { KeyboardHelp } from '~/components/keyboard-help';
import { LabelingInterface } from '~/components/labeling';
import { HAND_IN_ANYWAY, SubmissionChecks } from '~/components/submission-checks';
import { PickedCategories } from '~/components/review/category-picker';
import { useHotkeyPage, usePageHotkeys } from '~/components/labeling/use-hotkeys';
import { Alert, Button, Card } from '~/components/ui';
import { useActiveTime } from '~/components/use-active-time';
import { useDraftSave } from '~/components/use-draft-save';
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
import { parseAnswerJson, validateAnswer, type Answer } from '~/domain/answers';
import { parseConfirmed } from '~/domain/checks';
import { annotatorDisputeState, DISPUTE_REFUSALS, parseDisputeReason } from '~/domain/disputes';
import { droppedNote, fitDraft } from '~/domain/drafts';
import { shownCategories } from '~/domain/error-categories';
import { tallyTotal } from '~/domain/attributes';
import { describeGoldAnswer, formatGoldScore, goldFeedback, scoreAttributes } from '~/domain/gold';
import { withoutImportId } from '~/domain/import';
import { renderMarkdown } from '~/domain/markdown';
import { withoutModels } from '~/domain/model-columns';
import { decidingReview } from '~/domain/outcome';
import { requireUser } from '~/lib/auth.server';
import { userTag } from '~/lib/user-tag.server';
import { prisma } from '~/lib/db.server';
import { notFound } from '~/lib/http';
import { checksForPage } from '~/models/checks.server';
import { disputeTerms, openDispute, withdrawDispute } from '~/models/disputes.server';
import { projectCategories } from '~/models/error-categories.server';
import { pageTaskData } from '~/models/files.server';
import { instructionsNews } from '~/models/instructions.server';
import { mayOpenProject, projectSchema } from '~/models/projects.server';
import { resubmitAssignment } from '~/models/queue.server';
import { ownOrderData } from '~/models/ranking-order.server';
import { workView } from '~/models/work-layout.server';

import type { Route } from './+types/my-work-revise';

export function meta() {
  return [{ title: 'Revise submission · Labeling Portal' }];
}

async function loadReturned(assignmentId: string, userId: string) {
  const assignment = await prisma.assignment.findFirst({
    where: { id: assignmentId, userId, status: 'SUBMITTED' },
    include: {
      project: true,
      task: true,
      reviews: {
        // the decision that sent it back or fixed it; a spot check is neither
        where: { spotCheck: false },
        orderBy: { createdAt: 'desc' },
        include: { dispute: { include: { resolvedBy: { select: { name: true } } } } },
      },
    },
  });
  if (!assignment) throw notFound('Submission not found');
  return assignment;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const { user } = current;
  const assignment = await loadReturned(params.assignmentId, user.id);
  const schema = projectSchema(assignment.project);
  // their own gold submission, compared with the expected answer
  const gold = goldFeedback(assignment, schema);
  if (!gold && assignment.reviewStatus !== 'SENT_BACK' && assignment.reviewStatus !== 'FIXED') {
    throw redirect('/my-work');
  }
  // the latest one; with review stages not what one stage told another
  const decision = decidingReview(assignment.reviewStatus, assignment.reviews) ?? null;
  const fix = decision?.decision === 'FIX' ? decision : null;
  // changes that were under way before a reload
  const draft = fitDraft(schema, assignment.task.data, assignment.draft);
  const terms = decision ? await disputeTerms(assignment.project, assignment, decision) : null;
  const disputes = annotatorDisputeState(
    {
      reviewStatus: assignment.reviewStatus,
      annotatorId: user.id,
      review: decision && { ...decision, createdAt: terms?.decidedAt ?? decision.createdAt },
      windowDays: assignment.project.disputeWindowDays,
      resolvers: terms?.resolvers ?? 0,
      staged: terms?.staged,
    },
    new Date(),
  );
  const instructionsChanged = await instructionsNews(assignment.project, user.id, assignment);
  const data = await ownOrderData(
    user.id,
    assignment.project,
    schema,
    assignment.task,
    withoutModels(
      assignment.project,
      await pageTaskData(user.id, assignment.project, assignment.task),
    ),
  );
  const mode = gold
    ? ('gold' as const)
    : assignment.reviewStatus === 'FIXED'
      ? ('compare' as const)
      : ('revise' as const);
  return {
    // the key of unsaved work in the tab; the user's id does not leave the server
    userTag: userTag(user.id),
    mode,
    corrected: (gold?.expected ?? fix?.correctedAnswer ?? null) as Answer | null,
    goldCheck: gold && {
      score: gold.score,
      expected: describeGoldAnswer(schema, gold.expected, data),
      attributes: tallyTotal(
        scoreAttributes(schema, assignment.answer as Answer, gold.expected as Answer),
      ),
    },
    id: assignment.id,
    projectName: assignment.project.name,
    view: await workView(assignment.project, user.id),
    instructionsHtml: renderMarkdown(assignment.project.instructions),
    // since they handed it in: the revision has to follow the new ones
    instructionsChanged,
    // the page that says what is new is part of the project, which may be closed to them by now
    ...(instructionsChanged && (await mayOpenProject(current, assignment.projectId))
      ? { whatChanged: `/projects/${assignment.projectId}/instructions?for=${assignment.id}` }
      : {}),
    schema,
    checks: checksForPage(assignment),
    data: withoutImportId(data),
    answer: assignment.answer as Answer,
    draft: draft.answer,
    draftNote: droppedNote(schema, draft.dropped, draft.droppedValues),
    draftSeconds: assignment.draftSeconds,
    feedback: decision?.feedback ?? '',
    categories: shownCategories(decision, projectCategories(assignment.project)),
    // the annotator took it back themselves, right after handing it in
    takenBack: assignment.takenBackAt !== null && assignment.reviewStatus === 'SENT_BACK',
    ...disputes,
    // The answer can only change, and the draft be saved, on a revision that
    // is not disputed. While a dispute is open the page is read-only and the
    // draft route refuses saves, so the page does not send any.
    editable: mode === 'revise' && disputes.dispute?.status !== 'OPEN',
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { user } = await requireUser(request);
  const assignment = await loadReturned(params.assignmentId, user.id);
  const form = await request.formData();
  if (form.get('intent') === 'dispute') {
    const reason = parseDisputeReason(form);
    if (!reason.ok) return data({ error: reason.error }, { status: 400 });
    const opened = await openDispute(assignment.id, user.id, reason.text);
    if (!opened.ok) {
      if (opened.error === 'not_found') throw notFound('Submission not found');
      return data({ error: DISPUTE_REFUSALS[opened.error] }, { status: 409 });
    }
    return redirect(`/my-work/${assignment.id}`);
  }
  if (form.get('intent') === 'withdraw-dispute') {
    const withdrawn = await withdrawDispute(assignment.id, user.id);
    if (!withdrawn.ok) {
      return data({ error: 'There is no open dispute to withdraw.' }, { status: 409 });
    }
    return redirect(`/my-work/${assignment.id}`);
  }

  const checked = validateAnswer(
    projectSchema(assignment.project),
    assignment.task.data,
    parseAnswerJson(form.get('answer')),
  );
  if (!checked.ok) return data({ error: checked.error }, { status: 400 });
  const result = await resubmitAssignment(assignment.id, user.id, {
    answer: checked.answer as Prisma.InputJsonValue,
    activeSeconds: Number(form.get('activeSeconds') ?? 0),
    confirmed:
      form.get('intent') === HAND_IN_ANYWAY ? parseConfirmed(form.get('seenWarnings')) : [],
  });
  if (!result.ok && result.error === 'checks') {
    return data({ error: null, refused: result.findings }, { status: 422 });
  }
  if (!result.ok) {
    const error =
      result.error === 'disputed'
        ? 'You disputed this decision. Wait for the outcome before you revise the work.'
        : 'This submission is not waiting for changes.';
    return data({ error }, { status: 409 });
  }
  return redirect('/my-work?filter=returned');
}

/**
 * Keyed by submission, like the work page: going back and forth in the
 * browser history between two sent-back submissions stays on this route, and
 * without the key the first one's answer would be saved as the other's draft.
 */
export default function Revise(props: Route.ComponentProps) {
  const view = useWorkView(props.loaderData.schema.kind, props.loaderData.view);
  return <RevisePage key={props.loaderData.id} {...props} view={view} />;
}

function RevisePage({ loaderData, actionData, view }: Route.ComponentProps & { view: WorkView }) {
  const { projectName, schema, data: taskData, answer, feedback, mode, corrected } = loaderData;
  const [value, setValue] = useState<Answer>(loaderData.draft ?? answer);
  // a picture that did not load cannot be revised and handed in again
  const [imageFailed, setImageFailed] = useState(false);
  const navigation = useNavigation();
  // revising is work too: on an hourly project this time is paid. It is
  // saved with the draft, so a reload does not start the count again
  const { editable } = loaderData;
  const [activeSeconds, raiseActiveSeconds] = useActiveTime(loaderData.draftSeconds, editable);
  const instructions = useInstructions(view.layout, loaderData.instructionsChanged);
  // only a revision has the instructions on the page, and with them their key
  useHotkeyPage(mode === 'revise' ? 'revise' : null, editable ? 'labeling' : 'viewing');
  usePageHotkeys((action) => {
    if (action !== 'instructions') return false;
    instructions.toggle();
    return true;
  });
  const disputePanel = (
    <DisputePanel
      dispute={loaderData.dispute}
      until={loaderData.disputeUntil}
      closed={loaderData.disputeClosed}
      busy={navigation.state !== 'idle'}
    />
  );
  const comments = (
    <CommentPanel
      place={{ assignmentId: loaderData.id }}
      schema={schema}
      data={taskData}
      answers={{ [loaderData.id]: editable ? value : answer }}
      live={editable}
    />
  );
  // nothing is saved in compare mode: the answer there cannot change
  const draftState = useDraftSave({
    url: `/my-work/${loaderData.id}/draft`,
    user: loaderData.userTag,
    answer: value,
    // only a revision has time to keep; a correction is just looked at
    seconds: mode === 'revise' ? activeSeconds : 0,
    restored: loaderData.draft !== null,
    handingIn: navigation.formAction === `/my-work/${loaderData.id}`,
    // a withdrawn dispute reloads this page's data, and saving starts then
    paused: !editable,
    onRecover: (unsaved) => {
      raiseActiveSeconds(unsaved.seconds);
      const fitted = fitDraft(schema, taskData, unsaved.draft).answer;
      if (fitted) setValue(fitted);
    },
  });

  if (mode === 'compare' || mode === 'gold') {
    const { goldCheck } = loaderData;
    return (
      // two answers side by side already: only the size and the spacing are theirs to choose
      <WorkFrame view={view}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link to="/my-work" className="mr-auto text-sm text-indigo-700 hover:underline">
            ← My work
          </Link>
          <ViewOptions view={view} />
        </div>
        <h1 className="text-xl font-semibold">
          {goldCheck ? 'Gold check' : 'Reviewer correction'}: {projectName}
        </h1>
        {goldCheck && (
          <p className="rounded-md bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200">
            This was a gold task: it has a known answer and is mixed into the queue to measure
            accuracy. You scored {formatGoldScore(goldCheck.score)}; the expected answer was{' '}
            {goldCheck.expected}.{' '}
            {goldCheck.attributes &&
              `Of the attributes of what you both marked, ${goldCheck.attributes.same} of ${goldCheck.attributes.total} are as expected; they are not part of the score. `}
            Gold tasks are paid like any other task, whatever the score.
          </p>
        )}
        <PickedCategories labels={loaderData.categories} />
        {feedback && (
          <p className="rounded-md bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200">
            {feedback}
          </p>
        )}
        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {disputePanel}
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="task-card">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              Your answer
            </h2>
            <LabelingInterface
              schema={schema}
              data={taskData}
              value={answer}
              onChange={() => {}}
              readOnly
              viewKey={`${loaderData.id}:answer`}
            />
          </Card>
          <Card className="task-card">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              {goldCheck ? 'Expected answer' : 'Corrected'}
            </h2>
            <LabelingInterface
              schema={schema}
              data={taskData}
              value={corrected}
              onChange={() => {}}
              readOnly
              viewKey={`${loaderData.id}:corrected`}
            />
          </Card>
        </div>
        {comments}
      </WorkFrame>
    );
  }

  return (
    <WorkFrame view={view} instructions={instructions}>
      <div className="work-main">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link
            to="/my-work?filter=returned"
            className="mr-auto text-sm text-indigo-700 hover:underline"
          >
            ← My work
          </Link>
          <InstructionsButton view={view} instructions={instructions} page="revise" />
          <ViewOptions view={view} onLayout={instructions.close} />
        </div>
        <h1 className="text-xl font-semibold">Revise: {projectName}</h1>
        {loaderData.takenBack && (
          <p className="rounded-md bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200">
            You took this task back. Change your answer and hand it in again; it goes where it would
            have gone the first time.
          </p>
        )}
        {feedback && (
          <div className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <div className="font-medium">Reviewer feedback</div>
            <PickedCategories labels={loaderData.categories} className="mt-1" />
            <p className="mt-1 whitespace-pre-wrap">{feedback}</p>
          </div>
        )}
        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {disputePanel}
        {loaderData.draftNote && <Alert tone="info">{loaderData.draftNote}</Alert>}
        {loaderData.instructionsChanged && (
          <Alert tone="info">
            <p>The instructions were updated since you handed this in. Please read them again.</p>
            <ReadInstructions instructions={instructions} />
            {loaderData.whatChanged && <WhatChangedLink to={loaderData.whatChanged} />}
          </Alert>
        )}
        <Card className="task-card">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            {editable ? 'Your revised answer' : 'Your answer'}
          </h2>
          <LabelingInterface
            // a history of its own for editing; going read-only and back adds no steps
            key={editable ? 'edit' : 'view'}
            schema={schema}
            data={taskData}
            value={editable ? value : answer}
            onChange={setValue}
            readOnly={!editable}
            viewKey={loaderData.id}
            onImageFailed={setImageFailed}
          />
        </Card>
        {/* what the person should see before they hand in goes here, above the button */}
        {editable && (
          <Form method="post" className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="answer" value={JSON.stringify(value)} />
            <input type="hidden" name="activeSeconds" value={activeSeconds} />
            <SubmissionChecks
              checks={loaderData.checks}
              schema={schema}
              data={taskData}
              answer={value}
              seconds={activeSeconds}
              result={actionData}
              disabled={navigation.state !== 'idle' || imageFailed}
            />
            <Button type="submit" disabled={navigation.state !== 'idle' || imageFailed}>
              Resubmit for review
            </Button>
            <DraftNote state={draftState} />
            <KeyboardHelp page="revise" schema={schema} />
          </Form>
        )}
      </div>
      <div className="work-side">
        <InstructionsPanel html={loaderData.instructionsHtml} instructions={instructions} />
        {comments}
      </div>
    </WorkFrame>
  );
}
