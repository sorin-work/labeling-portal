import type { Prisma } from '@prisma/client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { data, Link, redirect, useLocation, useNavigation } from 'react-router';

import { CommentPanel } from '~/components/comment-panel';
import { LabelingInterface } from '~/components/labeling';
import { OlderInstructions } from '~/components/instructions/older-instructions';
import { LlmCheckPanel } from '~/components/llm-check-panel';
import { KeyboardHelp } from '~/components/keyboard-help';
import { useHotkeyPage, usePageHotkeys } from '~/components/labeling/use-hotkeys';
import { ComparePanel } from '~/components/review/compare-panel';
import {
  DecideForm,
  DecisionBar,
  NothingToDecide,
  ReserveForm,
  SpotCheckForm,
} from '~/components/review/decision-bar';
import { QueueStrip } from '~/components/review/queue-strip';
import {
  AboutSubmission,
  AnnotatorRecordSection,
  EarlierRounds,
  InstructionsSection,
  SidePanel,
} from '~/components/review/side-panel';
import { StagePanel, StageWait } from '~/components/review/stage-panel';
import { useHoldRenewal } from '~/components/review/use-hold-renewal';
import { IgnoredWarnings } from '~/components/submission-checks';
import { Alert, Badge, Card } from '~/components/ui';
import { useRestoreFocus } from '~/components/use-dialog-focus';
import { parseAnswerJson, validateAnswer, type Answer } from '~/domain/answers';
import { readIgnoredWarnings } from '~/domain/checks';
import { activeCategories, parsePicked, pickedLabels } from '~/domain/error-categories';
import { decisionsOpen, pageShortcut } from '~/domain/hotkeys';
import { renderMarkdown } from '~/domain/markdown';
import { withoutModels } from '~/domain/model-columns';
import { isWaitingForReview, standingFix } from '~/domain/outcome';
import { parseReviewForm, type ReviewChoice } from '~/domain/review-form';
import { activeHold, REVIEW_HOLD_MINUTES } from '~/domain/review-hold';
import { readReviewFilter, withFilter } from '~/domain/review-queue';
import { SAMPLE_LABELS } from '~/domain/review-sampling';
import { readShownStage } from '~/domain/review-stages';
import { parseSpotCheckForm, spotCheckRefusal, type SpotCheckRefusal } from '~/domain/spot-check';
import { requireUser } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';
import { formatDateTime } from '~/lib/format';
import { forbidden, notFound } from '~/lib/http';
import { projectCategories } from '~/models/error-categories.server';
import { pageTaskData } from '~/models/files.server';
import { olderInstructions } from '~/models/instructions.server';
import { checksOf } from '~/models/llm-check.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import {
  annotatorRecord,
  compareWith,
  queueFacets,
  reviewStrip,
} from '~/models/review-view.server';
import { stageAccess, stageCounts, stageView } from '~/models/review-stages.server';
import {
  holdReview,
  letGoOfReviewHold,
  recordReview,
  recordSpotCheck,
  renewReviewHold,
  reserveNextReview,
  type ReviewRefusal,
} from '~/models/reviews.server';

import type { Route } from './+types/review';

export function meta() {
  return [{ title: 'Review submission · Labeling Portal' }];
}

const SPOT_REFUSED: Record<SpotCheckRefusal | 'not_found', string> = {
  not_found: 'Submission not found.',
  not_unseen:
    'Only accepted work that no reviewer has seen can be spot checked, and this one has been.',
  gold: 'Gold tasks are scored against their expected answer, so they are not spot checked.',
  own_work: 'This is your own submission, so someone else has to check it.',
};

const REFUSED: Record<ReviewRefusal, string> = {
  not_pending: 'Someone already reviewed this submission.',
  held: `Another reviewer has reserved this submission. It frees up if they do not decide within ${REVIEW_HOLD_MINUTES} minutes.`,
  other_stage: 'This submission is in a review stage you do not work on.',
  four_eyes:
    'You already decided on this submission in another review stage, so someone else has to do it here.',
  stages_changed:
    'The review stages of this project changed while you had this open, and nothing was saved. Look at where this submission is now and decide again.',
};

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const assignment = await prisma.assignment.findUnique({
    where: { id: params.assignmentId },
    include: {
      task: { include: { batch: { select: { name: true } } } },
      user: { select: { name: true } },
      _count: { select: { reviews: true } },
      reviewHeldBy: { select: { name: true } },
      reviews: {
        orderBy: { createdAt: 'desc' },
        include: { reviewer: { select: { name: true } } },
      },
    },
  });
  if (!assignment || assignment.status !== 'SUBMITTED') throw notFound('Submission not found');
  const project = await requireProject(current, assignment.projectId, 'review');
  const now = new Date();
  const hold = activeHold(assignment, current.user.id, now);
  // accepted work that no reviewer has seen opens in spot-check mode
  const spotCheck =
    spotCheckRefusal({
      status: assignment.status,
      reviewStatus: assignment.reviewStatus,
      isGold: assignment.task.isGold,
      isQualification: assignment.task.isQualification,
      reviews: assignment._count.reviews,
      ownWork: assignment.userId === current.user.id,
    }) === null;
  const checks = await checksOf(project.id, assignment.task, [assignment], current.user.id);
  const older = await olderInstructions(project.id, assignment.id);

  const schema = projectSchema(project);
  const errorCategories = projectCategories(project);
  // whoever knows which model wrote an answer judges the model
  const taskData = withoutModels(project, assignment.task.data);
  const search = new URL(request.url).searchParams;
  const filter = readReviewFilter(search);
  // null for a project without review stages, here and below
  const [stages, access, counts] = await Promise.all([
    stageView(project, assignment, current.user.id),
    stageAccess(project.id, current.user.id),
    stageCounts(project, current.user.id),
  ]);
  // what a later stage decides on: with the correction an earlier one made
  const corrected =
    stages && isWaitingForReview(assignment.reviewStatus) ? standingFix(assignment.reviews) : null;
  const answer = corrected ? corrected.correctedAnswer : assignment.answer;
  const [compare, record, strip, facets] = await Promise.all([
    compareWith(
      { ...assignment, answer, ...(corrected ? { original: assignment.answer } : {}) },
      { data: taskData, suggestion: assignment.task.suggestion },
      schema,
      current.user.id,
      search.get('compare'),
    ),
    annotatorRecord(project.id, assignment.userId, assignment.id),
    reviewStrip(project.id, current.user.id, filter, now, access),
    queueFacets(project.id, filter, counts),
  ]);
  // the versions that can be compared, and the ones replaced before they were kept
  const comparable = new Set(compare.options.map((o) => o.value));
  const decisions = assignment.reviews.filter((r) => !r.spotCheck);
  const latestStands = !isWaitingForReview(assignment.reviewStatus)
    ? decisions.at(0)?.id
    : undefined;

  return {
    project: { id: project.id, name: project.name },
    schema,
    instructionsHtml: renderMarkdown(project.instructions),
    ...(older ? { olderInstructions: older } : {}),
    filter,
    compare,
    record,
    queue: { ...strip, facets },
    ownWork: assignment.userId === current.user.id,
    categories: activeCategories(errorCategories).map(({ key, label }) => ({ key, label })),
    categoryRequired: project.errorCategoryRequired,
    spotCheck,
    ...(stages ? { stages } : {}),
    hold: hold && { reviewer: hold.reviewer, mine: hold.mine, until: hold.until },
    llmCheck: checks.get(assignment.id) ?? null,
    sampleNote: assignment.reviewSample ? SAMPLE_LABELS[assignment.reviewSample] : null,
    assignment: {
      id: assignment.id,
      annotator: assignment.user.name,
      annotatorId: assignment.userId,
      submittedAt: assignment.submittedAt,
      activeSeconds: assignment.activeSeconds,
      reviewStatus: assignment.reviewStatus,
      answer: answer as Answer,
      ...(corrected ? { correctedBy: corrected.reviewer.name } : {}),
      checkWarnings: readIgnoredWarnings(assignment.checkWarnings),
      // a reviewer should know when the answer is a suggestion handed in as it came
      suggestionUse:
        assignment.suggestionUnchanged === null
          ? null
          : assignment.suggestionUnchanged
            ? ('unchanged' as const)
            : assignment.fromSuggestion
              ? ('changed' as const)
              : ('ignored' as const),
    },
    task: {
      id: assignment.task.id,
      externalId: assignment.task.externalId,
      position: assignment.task.position,
      batch: assignment.task.batch.name,
      data: withoutModels(project, await pageTaskData(current.user.id, project, assignment.task)),
    },
    history: assignment.reviews.map((r) => ({
      id: r.id,
      reviewer: r.reviewer.name,
      decision: r.decision,
      qaScore: r.qaScore,
      feedback: r.feedback,
      categories: pickedLabels(r.categories, errorCategories),
      createdAt: r.createdAt,
      overturned: r.overturnedAt !== null,
      spotCheck: r.spotCheck,
      ...(r.stageName ? { stage: r.stageName } : {}),
      compare: comparable.has(`round:${r.id}`) ? `round:${r.id}` : null,
      versionLost: r.decision === 'SEND_BACK' && r.answer === null && r.id !== latestStands,
    })),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const assignment = await prisma.assignment.findUnique({ where: { id: params.assignmentId } });
  if (!assignment || assignment.status !== 'SUBMITTED') throw notFound('Submission not found');
  const project = await requireProject(current, assignment.projectId, 'review');
  if (assignment.userId === current.user.id) {
    throw forbidden('You cannot review your own submission.');
  }
  const form = await request.formData();
  const intent = String(form.get('intent') ?? '');
  // the filters of the queue stay on from one submission to the next
  const filter = readReviewFilter(new URL(request.url).searchParams);
  const here = withFilter(`/review/${assignment.id}`, filter);
  // what was picked as wrong, checked against the project's list
  const pickedFor = (decision: ReviewChoice, feedback: string) =>
    parsePicked(form, {
      decision,
      feedback,
      list: projectCategories(project),
      required: project.errorCategoryRequired,
    });

  // a spot check records a verdict on accepted work and changes nothing else
  if (intent === 'spot_fine' || intent === 'spot_send_back') {
    const parsed = parseSpotCheckForm(form);
    if (!parsed.ok) return data({ error: parsed.error }, { status: 400 });
    const picked = pickedFor(parsed.value.verdict, parsed.value.feedback);
    if (!picked.ok) return data({ error: picked.error }, { status: 400 });
    const checked = await recordSpotCheck(assignment.id, current.user.id, {
      ...parsed.value,
      categories: picked.picked,
    });
    if (!checked.ok) return data({ error: SPOT_REFUSED[checked.error] }, { status: 409 });
    return redirect(here);
  }

  if (!isWaitingForReview(assignment.reviewStatus)) {
    return data({ error: REFUSED.not_pending }, { status: 409 });
  }
  // the reviewer who holds it hands it back before the hold runs out
  if (intent === 'let-go') {
    const freed = await letGoOfReviewHold(assignment.id, current.user.id);
    if (!freed) {
      return data({ error: 'This submission is not reserved for you.' }, { status: 409 });
    }
    return redirect(withFilter(`/projects/${assignment.projectId}/review`, filter));
  }

  if (intent === 'hold') {
    const held = await holdReview(assignment.id, current.user.id);
    if (!held.ok) return data({ error: REFUSED[held.error] }, { status: 409 });
    return redirect(here);
  }
  // The page posts this while the reviewer is working. When the hold is no
  // longer theirs the page reloads its data and shows who has it now.
  if (intent === 'renew') {
    const renewed = await renewReviewHold(assignment.id, current.user.id);
    return data({ error: null }, { status: renewed ? 200 : 409 });
  }

  // a decision that does not validate below still shows the reviewer is at
  // work, so their hold starts over; a stored decision clears it
  await renewReviewHold(assignment.id, current.user.id);
  const parsed = parseReviewForm(form);
  if (!parsed.ok) return data({ error: parsed.error }, { status: 400 });
  const picked = pickedFor(parsed.value.decision, parsed.value.feedback);
  if (!picked.ok) return data({ error: picked.error }, { status: 400 });

  let correctedAnswer: Prisma.InputJsonValue | undefined;
  if (parsed.value.decision === 'FIX') {
    const task = await prisma.task.findUniqueOrThrow({ where: { id: assignment.taskId } });
    const checked = validateAnswer(
      projectSchema(project),
      task.data,
      parseAnswerJson(form.get('corrected')),
    );
    if (!checked.ok)
      return data({ error: `Your correction is not valid: ${checked.error}` }, { status: 400 });
    correctedAnswer = checked.answer as Prisma.InputJsonValue;
  }

  const recorded = await recordReview(assignment.id, current.user.id, {
    ...parsed.value,
    categories: picked.picked,
    correctedAnswer,
    shown: readShownStage(form),
  });
  if (!recorded.ok) return data({ error: REFUSED[recorded.error] }, { status: 409 });
  const next = await reserveNextReview(
    assignment.projectId,
    current.user.id,
    new Date(),
    prisma,
    filter,
  );
  return redirect(
    next
      ? withFilter(`/review/${next.id}`, filter)
      : withFilter(`/projects/${assignment.projectId}/review`, filter, { done: '1' }),
  );
}

/**
 * Approving, sending back or fixing moves on to the next submission without
 * leaving this route, so React would keep the page's state. The key makes the
 * score, the feedback and the fix start fresh for every submission.
 */
export default function Review(props: Route.ComponentProps) {
  return <ReviewPage key={props.loaderData.assignment.id} {...props} />;
}

function ReviewPage({ loaderData, actionData }: Route.ComponentProps) {
  const { project, schema, assignment, task, history, ownWork, hold, spotCheck } = loaderData;
  const { compare, record, queue, filter, stages } = loaderData;
  const [score, setScore] = useState<number | null>(null);
  const [fixing, setFixing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [corrected, setCorrected] = useState<Answer>(assignment.answer);
  const [picked, setPicked] = useState<string[]>([]);
  // while the focus is in the categories the number keys pick there
  const [picking, setPicking] = useState(false);
  const categoriesRef = useRef<HTMLFieldSetElement>(null);
  const categories = {
    categories: loaderData.categories,
    required: loaderData.categoryRequired,
    picked,
    onPick: (key: string) =>
      setPicked((all) => (all.includes(key) ? all.filter((k) => k !== key) : [...all, key])),
  };
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';
  const approveRef = useRef<HTMLButtonElement>(null);
  const feedbackRef = useRef<HTMLTextAreaElement>(null);
  const pending = isWaitingForReview(assignment.reviewStatus);
  // the decision form is only there for the reviewer who holds the submission
  const deciding = pending && !ownWork && hold?.mine === true;
  const renewHold = useHoldRenewal(deciding);
  // "a" does not approve, it arms: the button says so and Enter approves. One
  // slip must not record a decision, and neither may a key that is still held
  // down when the next submission appears.
  const [armed, setArmed] = useState(false);
  const armedHint = useRef<HTMLParagraphElement>(null);
  // the hint takes focus while armed, and gives it back when that ends
  useRestoreFocus(armed);
  const shownAt = useRef(0);
  useLayoutEffect(() => {
    shownAt.current = Date.now();
  }, []);
  useEffect(() => {
    if (!armed) return;
    // focus goes to the hint, so that Enter cannot press some other button
    const hint = armedHint.current;
    hint?.focus();
    const disarm = () => setArmed(false);
    window.addEventListener('pointerdown', disarm);
    // something else opened over the page, such as the search
    hint?.addEventListener('blur', disarm);
    return () => {
      window.removeEventListener('pointerdown', disarm);
      hint?.removeEventListener('blur', disarm);
    };
  }, [armed]);
  // a picture that did not load can be sent back, not approved or fixed
  const [imageFailed, setImageFailed] = useState(false);
  const startFix = () => {
    if (imageFailed) return;
    setArmed(false);
    setFixing(true);
    renewHold();
  };

  // The links in the side panel are away from the comparison they open, and the
  // one that closes it is gone after that: they put focus on its heading.
  const compareHeading = useRef<HTMLHeadingElement>(null);
  const goToCompare = useRef(false);
  const focusCompare = () => {
    goToCompare.current = true;
  };
  const location = useLocation();
  useEffect(() => {
    if (!goToCompare.current) return;
    goToCompare.current = false;
    compareHeading.current?.focus();
  }, [location.key]);
  const requested = new URLSearchParams(location.search).get('compare');
  const compareHref = (value: string) =>
    withFilter(`/review/${assignment.id}`, filter, { compare: value });

  // The keys of this page are rows of the key map (domain/hotkeys.ts). While
  // looking, "a" approves and the digits score; while fixing they belong to
  // the labeling interface.
  useHotkeyPage(
    deciding ? 'review' : null,
    picking ? 'picking' : fixing ? 'fixing' : armed ? 'approving' : 'viewing',
  );
  usePageHotkeys((action, key) => {
    if (!deciding) return false;
    // keys that decide wait until this submission has been on screen a moment
    const settled = navigation.state === 'idle' && decisionsOpen(shownAt.current, Date.now());
    // whatever else is pressed after "a" (the list of shortcuts, too) calls it off
    if (armed && action !== 'approve') setArmed(false);
    if (action === 'score') setScore(Number(key));
    else if (action === 'armApprove') setArmed(settled && !imageFailed);
    else if (action === 'approve') {
      setArmed(false);
      if (settled) approveRef.current?.click();
    } else if (action === 'disarm') {
      setArmed(false);
      // any other key only calls the approval off and still does what it does
      return key === 'Escape';
    } else if (action === 'feedback') feedbackRef.current?.focus();
    else if (action === 'categories') {
      const first = categoriesRef.current?.querySelector('input');
      if (!first) return false;
      first.focus();
    } else if (action === 'pickCategory') {
      const category = loaderData.categories[Number(key) - 1];
      if (!category) return false;
      categories.onPick(category.key);
    } else if (action === 'leaveCategories') {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    } else if (action === 'fix') startFix();
    else if (action === 'cancelFix') setFixing(false);
    else if (action === 'compare') {
      if (!compareHeading.current) return false;
      compareHeading.current.focus();
    } else return false;
    return true;
  });

  const error = actionData?.error && <Alert>{actionData.error}</Alert>;

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Review a submission</h1>
      <DecisionBar
        bar={
          <>
            {error}
            {ownWork ? (
              <NothingToDecide>
                This is your own submission, so someone else has to review it.
              </NothingToDecide>
            ) : spotCheck ? (
              <SpotCheckForm busy={busy} categories={categories} />
            ) : !pending ? (
              <NothingToDecide>Already reviewed.</NothingToDecide>
            ) : hold && !hold.mine ? (
              <NothingToDecide>
                {hold.reviewer} is reviewing this submission. It frees up at{' '}
                {formatDateTime(hold.until)} if they do not decide.
              </NothingToDecide>
            ) : stages?.here?.refusal ? (
              <StageWait here={stages.here} />
            ) : !hold ? (
              <ReserveForm busy={busy} />
            ) : (
              <DecideForm
                holdUntil={hold.until}
                score={score}
                onScore={setScore}
                feedback={feedback}
                onFeedback={setFeedback}
                categories={{
                  ...categories,
                  shortcut: pageShortcut('review', 'categories', fixing ? 'fixing' : 'viewing'),
                  onFocusChange: setPicking,
                  fieldRef: categoriesRef,
                }}
                corrected={fixing ? JSON.stringify(corrected) : ''}
                fixing={fixing}
                onFix={startFix}
                onCancelFix={() => setFixing(false)}
                armed={armed}
                imageFailed={imageFailed}
                busy={busy}
                approveRef={approveRef}
                feedbackRef={feedbackRef}
                armedHintRef={armedHint}
                stage={stages?.here ?? undefined}
              />
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
          <Link
            to={withFilter(`/projects/${project.id}/review`, filter)}
            className="text-indigo-700 hover:underline"
          >
            ← {project.name} review queue
          </Link>
          <Link
            to={`/projects/${project.id}/tasks/${task.id}`}
            className="text-slate-500 hover:text-slate-800"
          >
            All submissions for this task
          </Link>
          <KeyboardHelp page="review" schema={schema} />
        </div>
        <QueueStrip
          projectId={project.id}
          currentId={assignment.id}
          strip={queue}
          facets={queue.facets}
          filter={filter}
          keep={requested === null ? {} : { compare: requested }}
          busy={busy}
          unsaved={deciding && (fixing || feedback.trim() !== '' || picked.length > 0)}
        />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-lg font-semibold">Answer by {assignment.annotator}</h2>
              <span className="text-sm text-slate-500">
                Task #{task.position}
                {task.externalId && <span className="ml-2 font-mono">{task.externalId}</span>}
              </span>
              {stages?.here && (
                <Badge tone="indigo">
                  Stage {stages.here.number} of {stages.steps.length}: {stages.here.name}
                </Badge>
              )}
              {assignment.correctedBy && (
                <Badge tone="sky">Corrected by {assignment.correctedBy}</Badge>
              )}
              {compare.open?.kind === 'round' && (
                <button
                  type="button"
                  className="text-sm text-indigo-700 hover:underline"
                  title={`Shortcut: ${pageShortcut('review', 'compare')}`}
                  onClick={() => compareHeading.current?.focus()}
                >
                  {compare.open.headline} since it was sent back
                </button>
              )}
            </div>
            {/* a rubric is wider than a phone: it scrolls in here, not the page */}
            <Card className="overflow-x-auto">
              {fixing && (
                <p className="mb-3 rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800">
                  You are editing a copy of the annotation. The annotator&apos;s original is kept.
                </p>
              )}
              <LabelingInterface
                key={fixing ? 'fix' : 'view'}
                schema={schema}
                data={task.data}
                value={fixing ? corrected : assignment.answer}
                onChange={setCorrected}
                readOnly={!fixing}
                onImageFailed={setImageFailed}
                viewKey={assignment.id}
              />
            </Card>
            <ComparePanel
              schema={schema}
              data={task.data}
              options={compare.options}
              open={compare.open}
              hrefFor={compareHref}
              headingRef={compareHeading}
              onClose={focusCompare}
            />
          </div>
          {/* One section under the other. What a feature knows about the
            submission goes here as a `PanelSection` of its own. */}
          <SidePanel>
            {stages && <StagePanel stages={stages} />}
            <IgnoredWarnings warnings={assignment.checkWarnings} />
            <LlmCheckPanel check={loaderData.llmCheck} />
            {loaderData.olderInstructions && (
              <OlderInstructions {...loaderData.olderInstructions} />
            )}
            <AboutSubmission
              submittedAt={assignment.submittedAt}
              activeSeconds={assignment.activeSeconds}
              usualSeconds={record.usualSeconds}
              batch={task.batch}
              sampleNote={loaderData.sampleNote}
              suggestionUse={assignment.suggestionUse}
            />
            <CommentPanel
              place={{ assignmentId: assignment.id }}
              schema={schema}
              data={task.data}
              answers={{ [assignment.id]: assignment.answer }}
            />
            <EarlierRounds rounds={history} hrefFor={compareHref} onCompare={focusCompare} />
            <AnnotatorRecordSection
              name={assignment.annotator}
              href={`/projects/${project.id}/annotators/${assignment.annotatorId}`}
              record={record}
            />
            <InstructionsSection html={loaderData.instructionsHtml} />
          </SidePanel>
        </div>
      </DecisionBar>
    </div>
  );
}
