# Architecture

labeling-portal is a single React Router 7 app in framework mode: every page is
rendered on the server, and loaders/actions talk to PostgreSQL through Prisma.
There is no separate API service: the JSON API under `/api/v1/` is a few
resource routes of the same app (see [api](api.md)).

```
app/
  domain/      pure TypeScript: schemas, answer validation, consensus,
               agreement (kappa), gold scoring, payouts, import/export
  models/      *.server.ts data access on top of Prisma, one file per area
  lib/         sessions, auth, permissions, formatting, small helpers
  components/  shared UI and the labeling interfaces
  routes/      route modules (loader + action + component)
prisma/        schema, migrations and the demo seed
tests/unit/         domain logic, no database
tests/integration/  loaders and actions against a real PostgreSQL
tests/browser/      the main path and every page in Chromium (browser-tests.md)
```

## Core objects

| Model                  | What it is                                                           |
| ---------------------- | -------------------------------------------------------------------- |
| `Organization`         | A labeling vendor or team. Everything below belongs to one org.      |
| `Membership`           | Role in an org: admin, project manager, reviewer, annotator, client  |
| `Project`              | Instructions, schema, overlap, time limit, review and stages, pay    |
| `ProjectTemplate`      | The setup of a project, kept for the next one of its kind            |
| `InstructionVersion`   | The instructions from one change to the next: text, note, author     |
| `InstructionRead`      | Someone pressed "I have read this" on a version                      |
| `ProjectMember`        | Who may work on or review a project; `qualifiedAt` after the test    |
| `ProjectClient`        | A client on a project; never a `ProjectMember`                       |
| `ClientAlias`          | What clients call someone in a project: "Annotator 3"                |
| `ClientVerdict`        | A client accepted a batch or sent it back, with their comment        |
| `ClientReturn`         | A task a client marked or sent back, and what a reviewer answered    |
| `ClientChange`         | A result that changed after its batch was accepted, with the old one |
| `Team` / `TeamMember`  | People of an org who are given work together; opens no project       |
| `BatchTeam`            | A team a batch is for; `BatchPerson` is a person it names            |
| `Batch` / `Task`       | Imported rows. Tasks can be gold (honeypots) or qualification items  |
| `Assignment`           | An annotator's claim on a task: a draft first, then their answer     |
| `Review`               | A reviewer's decision on a submission, and the stage it was made in  |
| `ReviewPay`            | What one review decision pays, at the rate it was made at            |
| `PayLine`              | A bonus or correction, or a minus that a run carried over            |
| `Dispute`              | An annotator's objection to one review decision, and its outcome     |
| `CommentThread`        | A question or remark on a task or a submission, open or resolved     |
| `Comment`              | One message in a thread, plain text                                  |
| `GoldRevision`         | A change to a gold task: who, when, why, the answer before and after |
| `QueueSecret`          | The key of a project's queue hashes; no page ever gets it            |
| `QualificationAttempt` | A graded attempt at a project's qualification test                   |
| `PracticeTask`         | An example to learn from: the task, its right answer and the reason  |
| `PracticeAnswer`       | What somebody said to one: the first try, and the last               |
| `PracticePay`          | What a first try pays, where a project pays for practice             |
| `QualityAudit`         | A random sample of accepted work, to measure how much of it is right |
| `QualityAuditItem`     | One drawn submission: its answer as it stood, and what was found     |
| `QualityAuditor`       | A reviewer a manager asked to work on a quality audit                |
| `Activity`             | The audit trail: changes, sign-ins and downloads, never changed      |
| `LlmCheck`             | A project's language model check: switch, rules, model, share, limit |
| `LlmCheckResult`       | What came of checking one version of one answer                      |
| `LlmTrial`             | The last "Try it" of a project; its results hang on it               |
| `LlmSuggester`         | A project's settings for a language model's suggestions              |
| `LlmSuggestionRun`     | One run over a batch: state, model, limit, tokens                    |
| `LlmSuggestionResult`  | How one task ended in one run, which also keeps it from coming twice |
| `MailToken`            | The link of a mail that sets a password; only its hash               |
| `MailNotice`           | A notification that waits for its mail                               |
| `Webhook`              | An address a project tells about events, with its messages, attempts |
| `Automation`           | "When ..., if ..., then ..." for a project, with its runs            |
| `AutomationProposal`   | What an automation wants to do about a person; a manager decides     |
| `AnnotatorHold`        | A manager's decision: review all of their work, give them no tasks   |
| `WorkSign`             | Something odd in the work of a person, and what a manager decided    |
| `LlmUsageDay`          | Calls and tokens of a project per UTC day                            |
| `DatasetVersion`       | The results of the finished tasks at one moment, under a number      |
| `DatasetItem`          | A task in a version, pointing at its result; a gap once it is gone   |
| `DatasetResult`        | What a version holds of a task, once per distinct result             |
| `DatasetAnswer`        | An answer versions point at, once per project however often it is so |
| `ModelRun`             | Answers of a model, uploaded to be compared with the labels          |
| `ModelRunFile`         | The uploaded file of a run, until it was read                        |
| `ModelAnswer`          | A model's answer to one task, and what came of comparing it          |
| `ExportSchedule`       | An export a project writes to the file storage by itself             |
| `ExportRun`            | One file of it: its name, size and tasks, or why there is none       |
| `ExportSent`           | What "only what is new" files have said of a task, as a hash         |

## Task lifecycle

1. An annotator presses **Start**. `claimNextTask` releases expired claims,
   then picks an open task that the annotator may be given (`eligibleFor`:
   not done or skipped by them, not in a paused batch or one for other people,
   fewer live claims and submissions than the project's overlap) in the order described in "Which
   task comes next" below. The task row is locked while the claim is created.
   With a daily task limit on the project (`Project.dailyTaskLimit`), the
   claim is refused (`reason: 'limit'`) once the person's submissions in the
   project since midnight UTC plus the claims they hold reach it. That is the
   "done today" count of the work page plus open claims; skips do not count.
   The count is taken in the claim's transaction under a lock on the
   person's work clock, so two tabs claiming at once are counted one after
   the other, and a tab that finds the other tab's new claim under the lock
   resumes it. `countAvailable` answers 0 for a project whose limit the
   person has reached, so the dashboard does not offer work the claim would
   refuse. A resubmission moves `submittedAt`, so revising sent-back work
   counts towards the day it is handed in again. While there are instructions
   the person has to confirm first it is refused too (`reason:
'instructions'`, see "Versions of the instructions" below).
2. The claim expires after the project's time limit. In the last two minutes
   the annotator can ask for more time, up to three times per claim
   (`MAX_EXTENSIONS` in `domain/time-limit.ts`), and each time adds another
   full limit. Three leaves room for people who need longer and keeps one
   person from sitting on a task for ever. `extendAssignment` refuses a
   request outside the last two minutes (`inExtendWindow`), so extensions
   cannot be stacked, and only updates the claim as it read it, so two
   requests at once count once. However many extensions a claim got, its
   first submission is credited at most two limits (see "Pay").
   An admin or project manager can release a claim from the task page
   (`releaseClaim`). That is the annotator's own release without the owner
   check: the draft is dropped and the task goes back to the queue, with an
   `assignment.released` entry in the audit trail in the same transaction.
   On an hourly project the working time the draft saves recorded is
   credited as a submission's would be (see "Pay").
   Expired claims are released lazily the next time anyone asks for work in
   that project, and a submission that arrives after the limit is refused.
3. On submit the answer is validated against the schema. A text without
   entities or an image without objects is an answer too and is submitted with
   nothing marked. Gold tasks are scored immediately; other work goes to
   review, or is accepted straight away when the project does not require
   review or reviews only a share and the draw left this submission out (see
   "Review sampling" below).
4. Reviewers approve, send back with feedback, or fix the answer themselves.
   A submission is reserved for one reviewer while they look at it (see
   "Reviewer reservations" below). Sent-back work can be revised and
   resubmitted by the annotator, and always returns to review. Instead of
   revising, the annotator can dispute the decision (see "Disputes" below).
   For two minutes after a submission (`TAKE_BACK_MINUTES` in
   `domain/take-back.ts`) the work page offers "Take back the last task".
   `takeBackSubmission` turns it into sent-back work the annotator revises
   on `/my-work/:id`, marked `takenBackAt`, with the answer as the draft.
   `takeBackRefusal` is the rule: the annotator's last submission in the
   project, taken back once, never reviewed or spot checked, and either
   waiting for review with no live hold or accepted without review on a task
   that is still open and was not measured for agreement yet (no extra
   slots, no stored agreement). A gold task is refused when the project shows gold
   feedback, since the annotator has seen the expected answer; with feedback
   off it is offered like any other task, or the missing offer would tell
   gold apart, and scored again when handed in. The take-back locks the task
   row and then the submission's row, which a spot check takes too, so a
   spot check at the same moment either waits or is seen; then it writes
   the submission with every changeable part of the rule in its `where`.
   The resubmission returns to the review status kept in `takenBackFrom`:
   work that was waiting for review waits again with the same sample draw,
   work that needed no review is accepted again at once (and can complete
   its task) and keeps the payable date of its first submission, so no pay
   period that included it changes. The credited time and the rate
   stay; revising adds time within the revision cap.
5. When `overlap` submissions (plus any extra slots) are accepted the task is
   complete and the accepted answers are merged into a consensus with an
   agreement score. With an agreement threshold on the project, a task under
   it gets extra annotators and then goes to `ADJUDICATION` instead
   (`decideCompletion` in `domain/adjudication.ts`; see "Low agreement" in
   [quality.md](quality.md)). A task that was adjudicated is left alone.
   `refreshTaskStatus` runs in the transaction that accepted the submission
   and locks the task row before it counts, so acceptances that arrive at the
   same moment are counted one after the other and none is missed.

## Versions of the instructions

`Project.instructions` is the text every page shows. Each settings save that
changes it (`sameText` in `domain/text-diff.ts`: other line ends or spaces
around the text are no change) also writes an `InstructionVersion` with the
next number of the project, in the same transaction and under the lock on the
project row, so two saves cannot take one number. A new project and a copy
start with version 1 (`firstInstructions`), and so did every project that
existed when versions came. **Whatever else creates a project has to call
`firstInstructions` too.** A project without versions still works: its work
gets no version, and its first change writes both version 1 and version 2.

**Which rules was this made under?** An assignment has two numbers:

| `instructionsAtClaim` | `instructionsAtHandIn` | Means                                     |
| --------------------- | ---------------------- | ----------------------------------------- |
| 3                     | 3                      | made under version 3                      |
| 3                     | 4                      | the text changed while they were working  |
| empty                 | empty                  | from before versions were kept; not known |

Two plain numbers answer the question without a join and without comparing
dates, and the second one is written by every hand-in, so after a revision it
is the version of the answer that is stored now. Old rows are left empty: a
guess from the dates would look like a fact in an export. `madeUnder` turns the
two into one. For a first submission that is the version of the claim, since
nothing tells an open page that the text changed; once the work was revised it
is the version of the last hand-in.

**Confirmation.** With "Annotators have to confirm" (`mustConfirm`, asked with
every change and off unless ticked) nobody is given a new task before they have
pressed "I have read this" on that version or a later one (`mustReadFirst`). A
typo fixed afterwards neither lifts the wait nor starts a second one. It holds
for people who join later as well. `claimNextTask` reads it inside its
transaction, so an old page or a direct request gets no task either. A claim the
person holds is returned before that point, and handing in, drafts and
revisions never look at it. `countAvailable` answers 0 meanwhile, and the
dashboard and the overview say why. A manager can stop asking on the overview;
that is an audit entry of its own.

`/projects/:id/instructions` shows the comparison with the version the person
knows, next to the full text. The button sends the number that was on the page,
so a version that came meanwhile is not confirmed by it. The notice on the
labeling pages goes by the same numbers (`hasNews`) and ends when the version is
confirmed or new work was made under it, and so do the unread notifications
about that text once it is confirmed. For work without a version the notice goes
by the dates, as before.

**The comparison** (`compareTexts`) is by line: the shortest edit between the
two texts, then lines that went in one place and came in another are called
moved, and lines that share enough words are called changed, with the words
marked. Long stretches of a changed line that stayed are cut, and so are runs of
unchanged lines. Texts with too little in common are shown one after the other,
which keeps the work bounded. It compares the Markdown source and the page shows
the result as text nodes: nothing in it is rendered, so it is no way around
`renderMarkdown`.

## Which task comes next

`nextTaskSql` in `models/queue.server.ts` is the whole decision, one
statement that picks the task and locks it (`FOR UPDATE OF t SKIP LOCKED`).
Given the same data, the same annotator and the same secret it returns the
same task, so a reload or a second tab gets the task the first one got. Every
hash in it is an HMAC keyed with the project's queue secret (`QueueSecret`, a
random key per project in a table of its own that no loader reads, made by
the migration for existing projects and on the first claim for new ones). So
nothing an annotator sees, ids, times or which of their tasks were gold, tells
them what comes next. The order:

1. **Gold spacing** (`Project.goldEvery`, empty by default). When it is set,
   each claim is a draw: a gold task is due with a chance of 1 in N
   (`goldDraw`), from an HMAC of the annotator and their latest submission or
   skip. The draw has no memory, so the tasks right after a gold task can be
   gold too and no gap is ever certain; it is new after every task handed in
   or skipped and the same on a reload. Gold is not due for the first task of
   a session (no submission in the project in the last 30 minutes) or someone's
   first task ever; the task after that is an ordinary draw. A cap keeps a
   streak from running away: with 10 gold tasks among the last 5N submissions
   (fewer for N below 3) the next claim is regular. The wanted kind is tried
   first and the other kind second, so the queue serves what is left when
   only gold or no gold remains. The pick passes over tasks that other claims
   hold locked at that moment. When that leaves nothing, or only the other
   kind (the wanted ones may just be being claimed), `claimNextTask` looks up
   the task that would come next without taking a lock, ends the transaction,
   and waits for that one row in a transaction of its own (`waitForTask`,
   with a two-second `lock_timeout`), holding nothing else. Then it picks
   again with `SKIP LOCKED`; a wait counts as one of the claim's attempts.
   A waiting claim never holds one row while it waits for another, so two
   waiters, or a waiter and an expiry or a gold copy, cannot deadlock.
   Without the wait, annotators claiming at the same time could get gold as
   their first task and leave a regular slot unused. Without spacing, gold tasks
   stay where their position puts them, as before.
2. **Batches**: not paused (`Batch.pausedAt`) and for this annotator (see
   "Who a batch is for" below), the highest `Batch.priority`
   first, then in the order they were imported (`Batch.createdAt`). The
   batch's lowest task number only settles ties: a task that is moved to
   another batch keeps its number and must not pull that batch forward.
3. **Inside a batch**: by position, or with `Project.queueOrder = SHUFFLED`
   by the HMAC of the annotator and the task: the order is the annotator's own
   and stays the same for them.

The levels are nested lateral joins with `LIMIT 1`, so PostgreSQL stops at
the first batch that has an eligible task and only the picked task is locked.
Import order inside a batch uses `Task(batchId, status, position)`, and
with gold spacing, where each kind is looked for on its own,
`Task(batchId, status, isGold, position)`, so a kind that is used up costs
nothing to look for. The batch order uses `Task(batchId, position)`. A
shuffled order has no index: it sorts the open tasks of a batch, one batch at
a time. On a project with 40 batches and 40,000 tasks, 30,000 of them
complete, and an annotator with 2,000 submissions who has done every gold
task, the statement took 8 to 10 ms in import order and 11 to 12 ms shuffled,
with gold spacing off, on, and with gold due on every claim (roadmap item 17
is about larger projects).

Pausing stops new claims at the next request. Claims that exist can be
submitted, and nothing else about the batch changes, so after a resume a task
that has some of its answers gets the rest. A priority change only affects
the next claim. The dashboard count (`countAvailable`) uses the same
`eligibleFor` and so leaves paused batches out too.

After the pick, `claimNextTask` checks `eligibleFor` again on the locked row,
because a slot count taken before the lock may miss a claim that was committed
in between, and retries with a new pick if it fails.

**The slot counter.** `Task.takenSlots` is the number of the task's
assignments that are `ACTIVE` or `SUBMITTED`. A trigger on `Assignment`
(`task_taken_slots`, in the migration `task_taken_slots`) keeps it, in the
statement that inserts, updates or deletes the assignment, so no code path
can forget it and it cannot drift. `eligibleFor` compares it with the overlap
and the extra slots on the task's own row, so a task that is full (waiting for
review, say) is passed over without a query per task. A claim past its time
limit stays counted until it is marked expired, so `claimNextTask` and
`countAvailable` first mark expired claims with the same `now`; after that the
counter is exactly what the old per-task count gave.

**Lock order.** Every transaction that writes an assignment takes its row
locks in one order, so two of them can only queue, never wait for each other
in a circle:

1. the person's work clock (their `Membership` row, `lockWorkClock`), for
   the transactions that credit time: a submission, a revision and a
   manager's release of a claim, and for a claim in a project with a daily
   limit, which counts under it;
2. task rows, in id order when there are several (`lockTaskOfAssignment` in
   `lib/db.server.ts` for one; `expireClaims` and `promoteToGold` lock theirs
   `ORDER BY id`; a claim takes its task through the pick's `FOR UPDATE`);
3. assignment rows, in id order when there are several (`holdReview` locks
   the submission to reserve and the reviewer's other reservations in one
   statement `ORDER BY id`).

Closing a pay period adds one lock in front of this order, the
organisation's pay run lock, which a close takes before any assignment row.
The one exception is a write that sets a payable date: it takes the lock
shared after its own rows, which cannot close a circle for the reason given
under "Pay runs" below.

The slot counter is why the task row comes before the assignment row: when an
assignment enters or leaves `ACTIVE`/`SUBMITTED` (a claim, a skip, a release,
an expiry, a deletion), the trigger updates its task's row inside the
assignment write. So submit, skip, release, the expiry of a late submission,
a resubmission, a review decision and the overturn of a dispute all lock the
task row first. A take-back locks it too, to read the task's status under
the lock. A revision reads the organisation of the assignment without a
lock (it never changes), then takes the clock, the task row and the
assignment, in that order. A review decision and an overturn read the review
stages with the project row locked `FOR SHARE`, between the task row and the
assignment; saving the stages takes the project row and then the assignments
it moves, so it never waits for one that waits for it. Gold scoring reads the expected answer under the
same `FOR NO KEY UPDATE` lock, not `FOR SHARE`, so a shared lock is never
upgraded in a circle. Writes that never change an assignment's state and never
lock a task or a clock (draft saves, extensions, renewing, letting go of or
releasing a review hold, the single-statement reservation of the next
review, a spot check) take only the assignment row. As a backstop, `retryOnLockConflict` runs the claim, a submission, a
skip, a release (the annotator's or a manager's), expiry, a revision, a gold
promotion and a review hold once more if PostgreSQL still aborts one with a
deadlock (40P01) or a serialization failure (40001). The cost: writers of the
same task queue on its row for the moment each takes, including annotators
submitting the same gold task. `tests/integration/lock-order.test.ts` holds locks from a second
connection and checks the order for skips, releases, submissions (gold among
them), expiry, revisions, review holds, a manager's release and a claim
under a daily limit.

The migration puts the trigger in place and fills the counters in one
statement, with the `Assignment` table locked against writes, so nothing
written while the app runs is missed. To check the counters, or to repair them
after a restore that skipped triggers:

```sql
-- tasks whose counter disagrees with their assignments
SELECT t.id, t."takenSlots", c.n
FROM "Task" t
LEFT JOIN (
  SELECT "taskId", count(*)::int AS n FROM "Assignment"
  WHERE status IN ('ACTIVE', 'SUBMITTED') GROUP BY "taskId"
) c ON c."taskId" = t.id
WHERE t."takenSlots" <> COALESCE(c.n, 0);

-- set them right (run inside BEGIN; LOCK TABLE "Assignment" IN SHARE ROW EXCLUSIVE MODE; ... COMMIT;)
UPDATE "Task" t SET "takenSlots" = COALESCE((
  SELECT count(*)::int FROM "Assignment" a
  WHERE a."taskId" = t.id AND a.status IN ('ACTIVE', 'SUBMITTED')
), 0);
```

## Who a batch is for

`Batch.audience` is `EVERYONE`, the default, or `CHOSEN`: only the teams
(`BatchTeam`), tags (`Batch.audienceTags`) and people (`BatchPerson`) chosen
for it. Being in any of them is enough. Tags are on `ProjectMember` and count
in that project only. A team lets nobody into a project; its people have to be
on it too. When the last team, tag or person of a `CHOSEN` batch is gone, the
batch is for nobody, never for everyone.

- **One rule.** `batchIsFor` in `models/audience.server.ts` is the condition.
  `eligibleFor` has it, so the claim, its second look under the lock, the
  dashboard count, extra annotators for low agreement and the "no work" message
  all follow it. The pick also asks it of the batches, so a batch for other
  people is passed over once and not task by task. `batchCoverage`, which tells
  managers what cannot be finished, uses the same condition for everybody.
- **Its cost.** A batch for everyone is decided by a column of its own row. For
  the others the database function `batch_names_person` looks the person up. It
  is a function because three subqueries in the claim were planned on every
  claim: 0.2 to 0.3 ms more on a claim of 7 ms, also in projects without any
  such batch. With the function there is no difference to measure there (the
  20,000 task fixture of the tests, 700 claims each, old and new code taking
  turns: 7.26 and 7.32 ms, then 15.74 and 15.63 ms on tables that had grown).
  With all ten batches for a team the claim took 11.10 ms against 10.76.
- **Only the pick asks.** A held claim, more time for it, its submission, a
  revision of sent-back work and the pay never look at the audience. Someone
  who leaves the team, or whose batch is given to others, finishes what they
  started and is paid. A claim that runs out goes back to the people the batch
  is for by then, and so does an extra slot. Answers of people who left count.
- **What cannot be finished.** A person answers a task once, so a task needs as
  many people as answers. `batchCoverage` counts, per open task, the people who
  can still answer it (in the audience, able to work on the project, qualified,
  and not done with the task or skipping it) against the answers it still
  needs. The batch page, the batch list and the needs-attention list say how
  many tasks are stuck and why (`coverageProblem` in `domain/audience.ts`). A
  batch for everyone is only looked at task by task when the project has fewer
  people than answers per task. Admins may label anywhere, so they count.
- **Gold** follows the batch it is in. `openBatches` offers batches for the
  same people as the original's first, and the task table warns before it puts
  copies among tasks for other people, where they would stand out.
- **What annotators see.** Their own teams by name on the account page. Not who
  else is in them, not their tags, and not who a batch is for.
- **Who manages it.** Teams: admins and project managers (`manageTeams`).
  Project managers run every project of the organisation already and know who
  can do what, and a team gives no access. A team cannot be deleted while a
  batch with work left is for it.
- **Locks.** Choosing an audience locks the batch row, then the memberships of
  the people named, then the teams, each by id, before it writes. Removing
  someone from the organisation deletes their membership first and takes them
  out of teams and batches after it, so it sees what a change that was faster
  wrote. No claim waits for any of these.

## Review sampling

A project with review on has a "Share to review" from 0 to 100
(`Project.reviewSamplePercent`, 100 by default). Below 100 only part of the
work goes to a reviewer:

- `submitAssignment` asks `decideReview` in `app/domain/review-sampling.ts`
  once per submission and stores the outcome in `Assignment.reviewSample`
  (`NEW_ANNOTATOR`, `FLAGGED`, `DRAWN`, `PERSON` or `NOT_DRAWN`) next to the
  `reviewStatus` it leads to. Nothing draws again later: pages only read the
  stored value, and the claim is written with a condition on its status, so a
  form posted twice cannot replace the first outcome.
- The random function is a parameter of `submitAssignment`, like `now`. The
  app passes `Math.random`; tests pass a fixed one.
- Until ten of an annotator's submissions in the project have gone to review,
  all of them do. Everything from an annotator the quality page flags for low
  gold accuracy is reviewed too. Only after those two rules does the draw
  decide.
- A manager can decide that all work of one person is reviewed
  (`AnnotatorHold.reviewAllAt`, see "Automations"). It is `PERSON` then, also in
  a project that reviews nothing.
- Work that is not drawn is `NOT_REQUIRED`: accepted at once, counted towards
  the task's overlap and paid like approved work.
- Changing the share affects work submitted afterwards. Work already waiting
  for review stays in the queue.

## Review stages

A project can have one to three review stages in order
(`Project.reviewStages`, a list of name, who, share and where a send-back
goes). The rules are in `app/domain/review-stages.ts`, the queries in
`app/models/review-stages.server.ts`.

**The decision.** `reviewStatus` keeps its meaning. Work is `PENDING` from
the moment it is handed in until it leaves the last stage or goes back to its
annotator, and `Assignment.reviewStage` says which stage it is in. So
everything that asks whether work is accepted, payable or waiting is right
without knowing about stages. The other way, a status per stage, would have
changed the answer nearly everywhere, and money hangs on it. Those
questions are asked in one place now: `app/domain/outcome.ts` for a row in
hand, `app/models/review-state.server.ts` for a query. Left out on purpose:
branching on the answer, stages before the labeling, and layouts per stage.

A project without stages has `reviewStages` null and runs as before: its
submissions have no stage, its reviews have none, and the migration that
added the columns rewrote no row.

- **What a stage looks at.** The first stage gets what "Share to review" draws,
  with the rules for new and flagged annotators. A later stage draws its share
  of what reaches it, and what it does not draw goes on to the stage after it
  (`nextStage`). Work the project's draw left out is offered to the later
  stages in the same way when it is handed in, and is accepted without a review
  only when none of them draws it. A stage that decided on a submission before
  sees it again without a draw.
- **Who works on it**: everyone who can review the project, admins and project
  managers, or named people. `worksOn` is the only function that answers this,
  so another kind of choice is one more case there. Being named gives nobody
  a right they do not have: a person who can no longer review drops out.
- **Four eyes.** Nobody decides on the same submission in two stages, and
  settling a dispute counts as deciding in the stage it was about. The same
  person may decide again in the same stage. `takeableWhere`, `takeableSql`
  and `decidedElsewhere` are this rule for a filter, for the reservation and
  for a row in hand.
- **A decision** (`stepFrom` in `reviews.server.ts`). Approving or correcting
  passes the work on. A correction goes with it: the next stage looks at the
  corrected answer and can compare it with the annotator's. Only the decision
  that takes the work out of the last stage writes `payableAt`, in the same
  conditional write as the status, at the rate frozen when it was handed in. It
  is `FIXED` if a correction stands then, and the annotator is told at that
  point, not before.
- **Sending back** goes to the annotator or to the stage before, as the stage
  says; the first one always sends to the annotator. Revised work returns to
  the stage that sent it. A return to the stage before is stored as `RETURN`
  and the work stays `PENDING`; the annotator is not told and never sees that
  note (`decidingReview` picks what they see).
- **The page and the stage must agree.** The decision form posts the stage and
  the way of a send-back it showed. If either changed since, nothing is
  saved, so a note for a colleague cannot reach the annotator.
- **Reservations** work as in a project with one review, for the stage the work
  is in. **Take-back** is refused as soon as any stage has decided. **Spot
  checks** are for work no stage looked at.
- **Numbers.** Several stages can decide on one version of an answer, which
  counts once in an annotator's numbers (`countedDecisions`): sent back if a
  stage sent it back, else corrected, else approved.

**Changing the stages** while work is in them never accepts, pays or sends back
anything. Work in a stage that stays, stays, also when the stage was renamed
or moved. Work in a removed stage goes to the next stage after it that is
still there, or else to the last one. When the first stages are added, waiting
work goes to the first; when all are removed, it waits for the one review.
Work that was sent back returns to the stage found by the same rule. When a
save would move work, or leave a stage without anybody for it, the server
answers 409 with what would happen and saves nothing. The form then posts that
plan back (`agree`), which names the moves and not the numbers, so a team
that keeps working does not make it stale. `base`, the list the form started
from, stops it from overwriting a save by someone else. Work that nobody on
its stage may take is named on the review queue.

## Reviewer reservations

Two reviewers must not do the same review. `Assignment.reviewHeldById` and
`reviewHeldAt` say who is on a waiting submission and since when. A hold
lasts 15 minutes from the moment it was taken or last renewed
(`app/domain/review-hold.ts`) and then simply stops counting; there is no
background job that clears it.

- "Start reviewing" posts to `/projects/:id/review`. `reserveNextReview` in
  `app/models/reviews.server.ts` runs one `UPDATE` whose subquery picks the
  reviewer's current hold or else the oldest free submission with
  `FOR UPDATE SKIP LOCKED`, so reviewers who ask at the same moment get
  different rows. After a decision the next submission is reserved the same
  way.
- A submission opened from the list is read-only until the reviewer presses
  "Review this submission" (`holdReview`). A reviewer keeps one reservation
  per project, so the previous one is let go.
- `recordReview` takes the submission with one conditional write: still
  pending, and not held by someone else. Of two decisions sent at the same
  moment one is stored and the other gets a 409. The same write clears the
  hold.
- While the reviewer works, the review page renews the hold every five
  minutes with a POST (`intent=renew`, `renewReviewHold`), but only if the
  tab is visible and was touched since the last check. Starting a fix renews
  it at once, and so does a posted decision that does not validate. So a
  long fix keeps its submission, and a tab that was left open lets it go. A
  renewal only touches a hold that is still the reviewer's own.
- The reviewer who holds a submission can "Let go of it" on the review page
  (`intent=let-go`, `letGoOfReviewHold`), one conditional write on the hold
  being theirs. On the review queue a manager can "Release" another
  reviewer's live hold (`intent=release-hold`, `releaseReviewHold`). The
  form carries the holder the page showed, and the write only goes through
  while that reviewer still holds it, so a hold that changed hands since is
  left alone. The release is in the audit trail (`review.hold_released`).
- The queue can be filtered by annotator, batch and why the work went to
  review (`app/domain/review-queue.ts`). The filters live in the address and
  go along from "Start reviewing" through every decision. With a filter on,
  `reserveNextReview` only looks at what it leaves, the reviewer's current hold
  included, and lets go of a hold that the filter leads away from.

## The review view

`/review/:assignmentId` has three parts: the task with the answer, a side
panel, and a decision bar. The parts are in `app/components/review/`, the
queries in `app/models/review-view.server.ts`.

- **The decision bar** is `sticky` at the bottom of the window, so at the end
  of the page it stands below the content and not over it. Everything above
  it has a scroll margin as high as the bar, so what gets keyboard focus is
  never under it. It takes at most half of the window. What it holds depends on
  the state: the decision form for the reviewer who has the submission, the
  button that reserves it, the spot check, or a line that says why there is
  nothing to decide.
- **The side panel** is a plain list of `PanelSection`s in
  `app/routes/review.tsx`. A feature that knows something about a submission
  adds one.
- **Earlier versions.** A resubmission replaces `Assignment.answer`, so every
  review and spot check keeps the answer it was about in `Review.answer`. The
  migration filled in what was certain for older reviews: the copy a dispute
  had kept, and the latest review of work that is not waiting. For the other
  older rounds the page says that the version was not kept. These copies are
  history: they do not count as stored answers when a schema is edited, and
  `diffAnswers` shows a label that the schema no longer has as it was.
- **Comparing.** `diffAnswers` in `app/domain/answer-diff.ts` compares two
  answers of one task and returns the differences as entries in words, with
  the spans, boxes or changed words to mark. Every mark on the text or the
  image has the number of its entry, and lines differ in style as well as in
  colour. What is open is the `compare` parameter of the address. Without it
  the page opens the version that was sent back last, or the suggestion when
  the annotator started from it and changed it.
- **Not steering the reviewer.** Another accepted answer is only named. Its
  content leaves the server when the reviewer opens it, and never for a
  viewer who labels the same task. The page does not say that a task is gold
  or what is expected. All it says about gold is the reason of the sample,
  when work is reviewed because its annotator was flagged.

## What was wrong

`app/domain/error-categories.ts` holds the categories a reviewer or an auditor
picks from, `app/models/error-categories.server.ts` reads, saves and counts
them.

- **The list** is `Project.errorCategories`, a JSON list of
  `{ key, label, needsNote?, removed? }`. Null is the standard list for the
  project's kind (`ERROR_CATEGORIES`), which is what every project has until
  somebody edits it. At most nine can be picked from, one for each number key.
- **A key is for ever, a name is not.** Records store the key, so a rename
  shows everywhere at once. Removing one only sets `removed`: it is not
  offered any more, and old records still have their name. A new category gets
  a key made from its name, never one that was used before; a new one with
  the name of a removed one is that one, brought back.
- **Saving** compares the list the form started from with the one there is,
  under a lock on the project's row, and refuses when somebody else changed it
  in between. The same form posted twice changes nothing the second time. The
  trail entry (`project.error_categories`) names what was added, renamed,
  removed and brought back.
- **What was picked** is `Review.categories`, a list of `{ category: key }`. An
  approval stores none. They are objects and not bare keys so that a later
  version can say where one came from, for example that the language model
  check proposed it. Nothing is filled in from that check today.
- **Required or not** is `Project.errorCategoryRequired`, off by default. It
  covers a send-back, a fix and a spot check that would have sent the work back,
  never an approval, and not a project whose list is empty. A category marked
  "needs words" can only be sent with feedback. One that was removed while the
  reviewer had the page open is still taken; one the project never had is
  refused.
- **The counts** leave out decisions that a dispute overturned. The managers'
  also leave out gold and qualification tasks. The annotator's own summary
  leaves out nothing else, since a count that skips a task would hint that it
  is gold.
- **Quality audits** copy the list when the sample is drawn; see below.

## Disputes

An annotator who thinks a send-back or a correction is wrong can dispute it
from `/my-work/:assignmentId`, with a reason. Approvals and gold scores cannot
be disputed.

- **Opening** (`openDispute` in `app/models/disputes.server.ts`): only the
  annotator whose work it is, only on the latest decision while the work is
  sent back or fixed, once per decision (`Dispute.reviewId` is unique), and
  only within `Project.disputeWindowDays` of the review (14 by default, 0
  turns disputes off). The dispute keeps a copy of the answer as it stood.
- **Somebody must be there to settle it.** Opening is refused, with a message
  that says so, when nobody but the deciding reviewer and the annotator can
  review in the project (`countResolvers`, by the rule of `requireProject`).
  A dispute that nobody may settle would hold the work for good: unpaid, not
  revisable, its task never complete.
  With review stages (`disputeTerms`) it has to be someone who works on the
  stage of the decision, or a manager, and who has not decided on the
  submission in any stage. The time runs from when the annotator was told.
- **Revise or dispute, never both.** Opening a dispute and `resubmitAssignment`
  both start by locking the submission row, so the second one waits and then
  sees what the first did: a revision is refused while a dispute is open, and
  a dispute is refused once the work is back in review. A draft of a revision
  is not saved while a dispute is open either (`saveRevisionDraft`); one that
  was saved before waits for the outcome.
- **Withdrawing** (`withdrawDispute`): the annotator can take their own open
  dispute back. The decision stands and the work is exactly where it was,
  sent back and revisable or fixed. The dispute is kept as `WITHDRAWN`, so
  that decision cannot be disputed a second time.
- **Settling** (`resolveDispute`): anyone who can review in the project,
  except the reviewer who made the decision and the annotator who did the
  work, with a note. The rules are checked in the model, not only on the page.
  It is one transaction. The dispute is closed with a write that requires it
  to be open, so of two people settling at once one gets a 409.
- **Upheld** changes nothing but the dispute. The annotator sees the note and
  can revise again.
- **Overturned** takes the decision back in the same transaction:
  - the `Review` row is kept exactly as it was and gets `overturnedAt`;
  - the submission becomes `APPROVED` and `refreshTaskStatus` runs, so the
    consensus is rebuilt from the annotator's own answer (`finalAnswer` skips
    overturned corrections) and the task may complete;
  - an overturned send-back gets `reviewedAt` set to the time of the overturn,
    which is the day the work became payable. An overturned fix was accepted
    and payable since the review, so its `reviewedAt` stays. The pay reports
    go by that date (`payableAt`, see "Pay"), so an overturned send-back shows
    in the period of the overturn, once, and never in the period it was
    submitted in, which may be paid already. A dispute that is upheld or
    withdrawn leaves the work as the review left it and changes nothing that
    is payable;
  - a draft of a revision that was started before the dispute is dropped, so
    approved work never carries one;
  - if the submission is not in the state the decision left it in, the
    transaction throws and nothing is changed.
- **With review stages** an overturned send-back stands for an approval in that
  stage: the work goes on to the stage after it, waiting and not payable, and is
  accepted only if that stage was the last. The annotator's answer stands, so
  corrections that earlier stages made to it are marked overturned too.
- **Who reads an overturned review.** `standingReviews` in
  `app/domain/outcome.ts` leaves it out, and with it the quality page
  (reviewed, approval, sent back, QA score), the reviewer's own numbers (which
  get an "overturned" count instead), the corrected answer and the `qa_score`
  in the export. "My work", the revise page and the annotator page show the
  outcome of the dispute in place of the review's feedback and score. The
  histories on the review page and the task page keep the row and mark it.

## Comments on tasks

A thread (`CommentThread`, with its `Comment` rows) is about one claim or
submission, or, without one, about the task itself. The rules are pure
functions in `app/domain/comments.ts`; everything that reads or writes is in
`app/models/comments.server.ts`.

- **Who sees a thread** is one function, `threadScope`: all threads of a
  project (managers of the organisation; reviewers who are on the project
  while it is active or paused), those on one's own work (its annotators), or
  none. `maySeeThread` applies it to one thread and `visibleWhere` turns it
  into the filter of the lists and the tab count. A thread on someone else's
  answer gives that answer away, so an annotator never sees one, and having
  written in it earlier as a reviewer does not count. A thread on the task
  itself is for reviewers and managers. What someone may not see answers 404
  with the same body as what does not exist.
- **Names after an @** come from `audience`: the project's reviewers and
  managers, plus the annotator the thread is about, each checked with
  `maySeeThread`. The suggestions, the mentions, and who hears of a reply all
  use it, so no annotator learns the name of another one. Naming someone who
  may not see the thread tells nobody and gives no access; the author reads
  "nobody by that name can see this thread", which is what a typo says too. A
  first name is enough when one person has it.
- **Who is told** (`comment.opened`, `comment.reply`, `comment.mention`): people
  named; on a reply also everyone who wrote in the thread and its annotator;
  the annotator when a reviewer comments on their submission; the reviewer who
  decided when the annotator asks about reviewed work. Each person gets one
  notice per comment. A new question tells nobody else: it is on the Comments
  tab and in its count. A mention alone is no subscription.
- **Gold.** What an annotator gets is the same for a gold task: no `gold` key,
  no id, number or external id of the task, and notices name the claim's
  reference instead of the task's number. The id column of the row is no field
  a thread can point at, since a gold copy has none. Someone who let a task go
  can be given it again, or its gold copy; `sameItem` shows their earlier
  question next to either one. Reviewers and managers see that the task is
  gold, except on their own work (`maySeeGold`): an admin who labels is an
  annotator there. On a gold task the panel starts a reviewer on "Reviewers
  and managers only" and warns them.
- **What it points at** is stored with its words (`Anchor`): the start of the
  field, the text and type of the span, the label and place of the box, the start of
  the turn. The
  words are taken from the row on the server. `anchorChange` compares with the
  answer as it is now, the unsaved one on the page included, and the panel says
  when the span or box is gone, moved or has another type. Reviewers are never
  shown a comparison with a draft.
- **The claim.** Asking does not touch it: no time is added, and when it runs
  out the task goes back to the queue as always. "Ask and let it go" is the
  question followed by `releaseAssignment`; the task can come back to the same
  person, with their question and its answer next to it. Threads outlive the
  claim, and `/comments` lists them. Writing a comment counts as working time
  like everything else done on the page, within the same limits.
- **The panel** (`components/comment-panel.tsx`) uses plain `fetch` to
  `/comment-threads`, for the reason the draft autosave does. It is no form.
  Ctrl+Enter and Escape in it never reach the page's keys; it calls
  `preventDefault`, which the key map respects. While a thread is open it asks
  for news every 30 seconds.
- **Once.** The page makes a key per comment, unique per author in the
  database. A repeated post rolls back and answers with the first comment, and
  tells nobody again. Replies lock the thread's row, so they and a resolve
  come one after the other. A reply opens a resolved thread again.
- **Changing and removing.** Authors can change a comment for ten minutes. A
  manager's removal deletes the text and keeps the row, and the audit trail
  says whose comment it was, not what it said.
- **Text** is plain. `commentParts` cuts it into words, `http(s)` links and
  names, and React renders each piece as text. Control characters and the
  marks that reverse the reading direction are dropped. 2000 characters, 200
  comments in a thread, 20 open threads in one place, and 30 comments and edits
  per person in ten minutes (`commentLimiter`).

## Gold tasks

Gold tasks come in with a `_gold` column at import or are made from completed
tasks. `app/models/gold.server.ts` holds everything a manager can do to them;
`docs/quality.md` says what each action means.

- **History.** Every change writes a `GoldRevision` (created, edited, retired,
  restored) with who, when, why and the expected answer before and after, in
  the same transaction as the change, plus an entry for the activity tab that
  describes the answers in words.
- **Edit, then rescore.** `editGoldAnswer` validates with `parseGold`, the
  validator the import uses, and leaves `Assignment.goldScore` alone.
  `previewRescore` and `applyRescore` share one planner (`rescore` and
  `goldImpact` in `app/domain/gold.ts`). A plan has a digest of the expected
  answer, every score change and every annotator's standing before and
  after. The page posts the digest of the plan it showed; `applyRescore`
  plans again under the lock and writes nothing when the digest differs. So
  the button does what the page showed, or nothing. Applying is one
  transaction that only writes `goldScore`.
- **One lock.** Everything that changes a gold task first locks its row
  (`FOR NO KEY UPDATE`). `submitAssignment` scores a gold submission inside
  its own transaction under a shared lock on the same row
  (`scoreGoldSubmission`). So an edit either comes first and is used, or
  waits and is picked up by the rescore: no submission is scored against an
  answer that was replaced while it was being stored.
- **Retired** (`Task.goldRetiredAt`): `eligibleFor` leaves the task out, and
  every place that averages gold scores (quality page, flag, needs attention,
  the annotator's own stats) filters it out. The scores stay.
- **Copies** (`promoteToGold`, `Task.goldSourceId`): a copy takes the data of
  its original, but not its external id, and goes into a batch that still has
  open tasks (chosen by the manager, the most recent by default), at the
  position of one of that batch's open tasks (the random function is a
  parameter, as in `submitAssignment`). Without an open batch nothing is
  copied. An original has one live copy at most: promoting again is refused
  while one is live, and so is bringing back a retired copy while another is
  live; both lock the original, so they cannot pass each other.
- **One item, one group.** `eligibleFor` takes a task, the task it was copied
  from and that task's other copies as one group, and leaves out every task
  of a group in which the annotator has an active claim, a submission or a
  skip. Nobody is handed the same item twice, whichever of them came first.
- **What reaches an annotator.** `goldFeedback` in `app/domain/gold.ts` is the
  only gate for results: nothing before the submission, and afterwards the
  score and the expected answer if the project's `goldFeedback` setting is on,
  the task is not retired and the stored score is the one the current
  expected answer gives (between an edit and its rescore it is not, and
  nothing is shown). The work loader sends nothing about gold and no id of
  the task: no task id, no external id and no id column from the import row
  (`withoutImportId`). It sends `assignmentRef`, a reference cut from the
  assignment's id, which the task page and the batch search resolve.

## Practice tasks

A practice task has a right answer and an explanation in Markdown. Somebody
answers it on `/projects/:id/practice/:practiceId`, sees at once what was
right, what was not (`answer-diff.ts` in words) and why, and goes on or tries
again. It is for learning: no pass mark, no clock on the page, and nothing of
it in a quality number. The rules are in `app/domain/practice.ts`, the round
in `app/models/practice.server.ts`, and making the tasks in
`app/models/practice-make.server.ts`.

- **Tables of their own.** Neither a `Task` nor an `Assignment` is written.
  Every number about work, time, quality and pay is made from those two, and
  one query that forgot to leave practice out would count it.
  `tests/integration/practice-counts.test.ts` opens every page with such a
  number before and after people practise and compares them.
- **The answer stays on the server** until this person has answered.
  `practiceFor` gives `mine: null` before that and while they try again, and
  sends only the fields the task shows, since another column of the file may
  give the answer away. The overview, the round and the qualification test
  get counts and states. The test looks at the responses and not at the page.
- **What is right** is what gold scoring compares. A box in nearly the right
  place is right, free text is not compared, and neither are attributes,
  questions, turns or scores that the right answer leaves out. A label in a
  tree that is only half right is not right here, because the explanation is
  about where to stop.
- **The first try counts.** `PracticeAnswer` keeps the first answer, whether
  it was right and the version of the instructions it was given under, and
  apart from them the last one. The form says how many tries the page knew
  of, so a form posted twice or a second tab writes nothing. A corrected right
  answer is held against the stored answers in the same transaction.
- **Never gold as well.** Somebody who practised has seen the answer. A gold
  task or a test question and a practice task never have the same content, by
  the measure of the import (`content-hash.ts`, wrapped by
  `practice-content.ts`). Whatever makes one of them asks about the other
  side: the import of tasks and of practice, gold copies from a page or in
  bulk, gold answers through the API, a practice task by hand or as a copy,
  and work moved over from another tool. An edit of the schema that would make
  two of them the same is refused too. Retired gold counts, since it can come
  back, and so do practice tasks that were taken out.
- **One lock for that line.** All of these take the advisory lock
  `practice:<projectId>` (`lockPracticeLine`) before they look and hold it to
  the commit. It comes before every row lock and after the lock of an import.
- **Taking one out** deletes it when nobody has answered it, and else hides it
  and keeps the answers.
- **Not ready** (`notReady`) is a task without an explanation, which is how a
  copy of a finished task starts, or one whose right answer does not fit the
  schema any more. People do not get it, and managers read why. An edit of the
  schema is not held up by practice.
- **Who sees what.** Managers see who practised and what most people get wrong
  at the first try, by version of the instructions, on the members page and on
  `/projects/:id/practice-tasks`. A task is called out once three people have
  tried it. Everybody else sees their own answers only. People who manage
  projects know the answers, so their own tries are in no number.

## Drafts

An answer in progress would otherwise live only in the browser tab. The work
page therefore saves it to the assignment (`draft`, with the working time in
`draftSeconds`) two seconds after the last change, at least every ten seconds
while changes keep coming, when the tab is hidden or closed, and when the
annotator leaves the page inside the app. Working time alone is saved every
thirty seconds. After a reload the page starts from the draft and the working
time counts on from the saved value.

- A draft is not a valid answer (a comparison without a preference yet), so it
  is stored without `validateAnswer` and only checked for size. Submitting
  validates as before. When a draft is read back, `fitDraft` in
  `app/domain/drafts.ts` keeps what still fits the task schema and drops the
  rest: unknown labels, spans outside the text, boxes outside the image or
  under `minBoxSize`. A stored draft therefore cannot break the page or block
  the submit after a schema change, and the page says how many parts were
  left out.
- The draft ends with the claim: submitting, skipping, releasing and running
  out of time all clear it.
- The same task in two tabs: the last save wins, and only the submit counts.
  A tab that was only looked at sends no answer, so it cannot overwrite the
  draft of the tab that was worked in. The saved working time never goes down
  (`GREATEST` in the one statement that writes it).
- Saving pauses only while the page's own submit, skip or release is on its
  way. If that hand-in fails, saving goes on. Leaving through a link saves on
  the way out, and the sign-out button saves before its own request is sent,
  while the session is still there.
- Revising sent-back work keeps its draft in the same column. That assignment
  is `SUBMITTED`, so the guard is "sent back", and resubmitting clears it.
  While the annotator disputes the decision the revise page is read-only, the
  draft route refuses saves and the page sends none and counts no time. When
  the dispute is withdrawn the page's data reloads and saving starts.
- The qualification test has no row to keep a draft on. Its answers stay in
  `sessionStorage`, tagged with the attempt they belong to.
- A reload is faster than the save the closing page sends, so the new page
  would read the draft from before it. The closing page therefore also leaves
  what the server has not confirmed in `sessionStorage`, and the next page
  takes it from there. What can still be lost is the last couple of seconds
  before a crash (up to ten while typing without a pause).
- Everything in `sessionStorage` is filed under the user's id and names the
  user inside, and a copy that belongs to someone else is not read. Signing
  out removes all of it, and handing in the qualification test removes that
  test's answers. Nothing waits for the next person on a shared computer.
- The save is a plain `fetch` to a small resource route (see
  [routes](routes.md)), not a fetcher. A fetcher whose request fails puts the
  error page in place of the task, and the unsaved answer would go with it.
  React Router checks the origin of page actions but not of resource routes,
  so these two routes do it themselves (`requireSameOrigin`).
- The work page and the revise page are rendered under a key (the assignment
  id). "Submit and next" and the browser's back button stay on the same
  route, and without the key React would keep the previous task's answer and
  seconds and save them as the next task's draft.

## Keyboard shortcuts

Every shortcut is a row in one key map, `app/domain/hotkeys.ts`: the keys of
the work, review and revise pages and the audit view (`PAGES`), the keys of each labeling
interface (`INTERFACE_KEYS`) and the label keys (`1` to `9`, `0` for the
tenth, then letters). The key handlers, the list behind `?` and the hints
next to buttons are all made from these tables, so they cannot drift apart.
A new shortcut is added there first; the unit tests fail when a key gets two
meanings on one page.

- **Modes.** A page key can be limited to a mode: `labeling` or `skipping` on
  the work page, `viewing`, `picking`, `approving` or `fixing` on the review page,
  `auditing` or `looking` in the audit view. Each page names the one mode in
  which the labeling interface gets its keys, or none: the audit view never
  edits an answer, so digits add findings there and only zooming is left to
  the interface. That
  is why `a` is for approving while a reviewer looks at a submission and picks
  response A while they fix it, and why the label keys are off while the skip
  form is open.
- **Picking what was wrong** is a mode of the review page for as long as the
  focus is in the categories. The digits pick there instead of scoring, or
  instead of labeling during a fix, and the numbers are only shown then. `w`
  goes there, during a fix `s`, because `w` can be a label's key. `s` goes on to
  the feedback and Escape leaves. Approving never passes through it. A spot
  check has no keys, for this or anything else.
- **Keys that commit** (a task, a skip, a review decision) are marked
  `commits` and must name their mode; a unit test walks the table for that.
  Ctrl or Cmd with Enter hands in what the mode is about: the task while
  labeling, the skip while the skip form is open, never the task from the
  skip form. A review decision takes two keys: `a` arms the approval (the
  button and a line under it say so), Enter approves, and Escape or any other
  key calls it off. After a decision the next submission appears on the same
  page, and the keys that decide are ignored until it has been on screen for
  a moment (`DECISION_PAUSE_MS`), so a key that is still held or pressed twice
  cannot decide on work nobody has looked at.
- **Label keys** skip the letters that mean something else somewhere (`a`,
  `e`, `s` on the pages, `f`, `n` and `r` in the box interface), on every
  page, so a label always has the same key. That leaves thirty keys, as many
  as a schema may have labels. `r` joined the list with box editing, so
  labels 24 to 30 moved one letter on: they were `r` to `y` and are now `t`
  to `z`.
- **Labels in a tree** have keys of their own (`LABEL_TREE_KEYS`): `1` to `9`
  for the rows on the screen, of a level or of a search, `0` to stop at the
  open branch, `u` to go up and `f` for the search. A row past the ninth has
  no key: a letter would change its label with every level.
- **What is not a shortcut.** Anything with Ctrl, Cmd or Alt belongs to the
  browser and to screen readers; the exceptions are Ctrl or Cmd with Enter and
  with Z, which the browser only uses inside text boxes, and the key of the
  [search](#search): Ctrl with K, on a Mac Cmd with K. There Ctrl with K
  deletes the rest of a line, and is left alone. A key that is held
  down does not repeat, except the rows marked `repeat` (moving a box with
  the arrows, zooming). What is typed into a text box is text, also `?` and
  Escape while the list of shortcuts is open; only handing in and closing the
  skip form work from there. While the list is open nothing else acts. A
  focused radio button keeps its arrow keys and Space, a button its Enter.
- **Layouts.** A digit is taken as typed. Only when the key did not type a
  digit is the physical key read (`event.code`), which makes the digit row
  work where it needs Shift. The number pad works with Num Lock on. Letters
  and `?` are taken as typed.
- **One press, one action, one interface.** The page, the list and every
  interface on the page listen on `window`. A press that one of them handled
  is not offered to the others. With several interfaces on a page (the
  qualification test) the keys go to one card only: the one that holds the
  focus or was clicked last, anywhere in it. That card is marked, and before
  any card is, the keys do nothing. A key never changes an answer the person
  is not working on.
- **Nothing is thrown away by a slip.** No single letter or digit skips,
  releases, deletes or decides: `s` only opens the skip form, releasing has
  no key, approving takes two keys. Removing a box takes Delete or Backspace
  on a box that was selected first, and undo brings it back. Removing a span
  takes Delete (Backspace is left to text boxes), a span is let go when the
  cursor moves into a text box, and undo brings it back.
- **Undo and redo for spans** use the same `domain/history.ts` as boxes, the
  same keys (Ctrl+Z; Ctrl+Shift+Z or Ctrl+Y for redo, in both interfaces)
  and two buttons. Marking, removing and
  changing the type of a span are a step each, and the picked span travels
  with every step. An answer set from outside, "Start from the suggestion"
  or a tab's unsaved work put back, is a step of its own, so undo returns to
  the answer before it and stops there. An undo back to the answer before
  the suggestion also takes back the server's mark that it was taken
  (`intent=untake-suggestion`), and a redo marks it again, so the quality
  page does not count an answer as started from a suggestion it no longer
  holds. The live region says what came back,
  went or changed type (`describeSpanStep` in `domain/spans.ts`). The history
  lives in memory for one assignment: a reload starts from the draft with
  none, as for boxes.
- **Rows that are only listed.** A row marked `passive` shows up in the list
  of shortcuts but is not handed out by the key map: Tab is the browser's,
  and Space and Escape in the box interface only mean something while the
  pointer is on the picture or dragging.

The hooks are in `app/components/labeling/use-hotkeys.ts` and only listen and
pass on what the key map decides. Pairwise score rows are real radio groups:
one tab stop each, the arrows choose, and a typed digit scores the row that
has focus (or the first empty one) and moves to the next, A then B for each
dimension.

- **The task builder** has its keys in the same file, in `BUILDER_KEYS`. They
  are no page keys: they act while the focus is in the builder, most of them
  only on a component of its canvas, and `builderAction` decides that.
  `useKeyNeighbour` keeps the label keys out of the preview until somebody
  uses it.

## Search

Ctrl+K, or the magnifier in the header, opens one field on every page and for
every role. It finds pages, projects, batches, templates, people, a task by
its number, id or external id and a submission by its reference, and offers
what can be done to the project whose page is open.

- **One table of pages.** `app/domain/pages.ts` has the pages of the app, the
  pages and tabs of a project, those of a client's project, and the actions.
  The header, `project-layout.tsx`, `client-project.tsx` and the search read
  it, so a tab is never in one and missing in another. A row names the right
  the page asks for, and with `when` what has to be true of the project. A
  unit test compares the table with `app/routes.ts`: a new page without a
  parameter goes into the table, or gets a reason in the test.
- **One route.** `GET /search?q=&at=` returns the results as JSON, `at` being
  the address of the page. Who finds what is in `models/search.server.ts`: a
  result is only there for who may open the page it leads to, and
  `tests/integration/search.test.ts` opens every result as each role. What is
  new to find gets its query there, starting from the projects the person may
  open.
- **Nobody learns what they may not open.** Annotators and clients have no
  page of a task, so no task is looked for: a number, an id or an external id
  finds nothing, whether it exists or not, and takes the same time. An
  annotator finds their own work by its reference. For that their own rows are
  read first and compared after, and the link is the same for a gold task as
  for any other. Clients find their projects with the names they know, not a
  batch that only holds gold tasks. No result holds anything of a task's row,
  neither its text nor the names of models. An external id is shown to people
  who read it on the task's page.
- **Actions are the forms of the pages.** "Pause this project" posts
  `intent=pause` to the settings page and "Next task" posts to
  `/projects/:id/work`; the page's own action checks and does it. What others
  notice takes a second Enter, and not from a key that is held down. Archiving
  is left to the settings page.
- **Texts are not searched.** That reads every task of a project and takes too
  long for each key. Inside a project the last result leads to the task table
  with what was typed as its filter.
- **Typing.** The menu asks 150 ms after the last key and drops the answer to
  an earlier query. Enter before the answer waits for it and then opens the
  first result, if that is a link. One person may ask 150 times a minute. Each
  sort of result has at most six rows.
- **What was opened last** is offered while nothing is typed: the projects
  somebody was in and what they opened from the menu, six at most. It is a list
  of addresses and names in `localStorage`, under the person's id, without
  external ids, mail addresses or anything typed. Signing out removes it, and
  so does the next person who signs in to the same browser.
- **Focus.** The field is a combobox: the focus stays in it, the arrows move
  `aria-activedescendant`, and a live region says how many results there are
  and what an action asks. Escape gives the focus back. While the menu is open
  no key means anything to the page, and an approval that was armed on the
  review page is called off.

Two lookups had no index they could use. Measured in the database on 160,000
tasks with 1.5 KB of text and 297,000 assignments in four projects, six runs
each (twelve for the last two), on a machine that was busy with other work,
so the spread is wide:

| What                                 | Before, median (range) | With an index, median (range) |
| ------------------------------------ | ---------------------- | ----------------------------- |
| External id, in all projects         | 350 ms (190 to 540)    | 0.2 ms (0.1 to 14)            |
| Reference, in all projects           | 210 ms (100 to 430)    | 0.2 ms (0.1 to 7)             |
| Number, in all projects              | 0.1 ms (0.1 to 4)      | no new index                  |
| An annotator's reference, 3,667 rows | 23 ms (8 to 2,600)     | no new index                  |

The slowest of each with an index, and the 2.6 seconds, were the first run,
with nothing in memory yet. The indexes take 8.8 MB and 2.5 MB there.

`Task_external_id_idx` is on the first 100 characters, since an external id can
be longer than an index row may be, and `Assignment_ref_idx` on `right(id, 6)`.
Both are on expressions, which `schema.prisma` cannot say, so they are only in
the migration, and a query has to write the expression the same way.

## Layouts of the labeling page

The work page and the revise page can be laid out in four ways: **standard**
(instructions beside the task), **focus** (only the task), **split** (source
left, answer right, each scrolling on its own) and **wide** (the whole width,
instructions under the task). `app/domain/work-layout.ts` decides which one,
`app/components/work-view.tsx` has the parts of the page and `app/app.css`
draws them.

- **Which one wins** (`chooseLayout`): the project's when it is locked
  (`Project.workLayoutLocked`), else the person's own for this labeling kind
  (`LayoutChoice`, one row per person and kind), else the project's default
  (`Project.workLayout`), else standard. Text size and spacing are always the
  person's, also in a locked project: someone may need the larger text.
- **One tree.** The layout, text size and spacing are attributes on
  `.work-view`, and the stylesheet arranges the same elements. Nothing is
  mounted again on a switch, so the answer, undo, the zoom and the working
  time stay. The loader sends the choice and the server writes the
  attributes, so the first paint is already the right layout.
- **Order.** The parts are in the page in the order they are read, and every
  layout shows them in that order. The stylesheet must not reorder them (no
  `order`, no reversed rows, no placed grid cells); a unit test reads it for
  that. Tab then follows what is seen without any code.
- **Split** needs to know what is source and what is answer. Every interface
  is built from `TaskPanes`, `TaskTools`, `TaskSource` and `TaskAnswer`
  (`components/labeling/panes.tsx`). For entities and boxes the source is the
  thing that is marked, so it stays the place to work in: the types and tools
  are above both sides, and the list of what was marked is on the right. The
  "View" choices say this for each kind (`describeLayout`). A kind that is not
  in `SPLIT_MEANS` is shown in the standard layout, and the choices say so.
  Under 64rem, or in a low or zoomed window, the page scrolls as a whole.
- **Areas that scroll** (a side of the split page, a long response, the
  instructions) are a tab stop while they scroll and hold nothing else that
  takes focus (`useScrollStop`), so the keyboard can scroll them.
- **Instructions.** `e` goes to them and back. In focus it opens and closes
  them. They open by themselves there when they changed since the last
  submission, or when the person has not handed in anything yet. The notice
  that they changed, the time warning, "Take back the last task" and errors
  are above the task in every layout; focus only leaves out the batch name and
  the count for today (`.work-extra`).
- **Text size** moves Tailwind's type scale by 1.15 or 1.35 in `rem`, so it
  adds to the browser's zoom and font size. **Spacing** changes gaps, padding
  and the lines of the task's text. It never changes the size of a button.
- **Saving** is a `fetch` to `/layout-choice`, like the draft autosave, so a
  save that fails does not take the task off the screen. The page then says
  so, and the choice holds until it is left. Choices are saved one after
  another, and the page keeps them across "Submit and next".
- A reviewer's correction and a gold check show two answers side by side
  already. Only text size and spacing apply there.

## Suggested answers

A task can carry a suggested answer (`Task.suggestion`, with
`suggestionSource`: `file`, the name of a rule, or `llm`), so annotators correct
instead of starting from nothing.

- **Where they come from.** A `_prediction` column in the import file or the
  API (any model that ran elsewhere; both are source `file`), or the project's rule (`Project.prelabel`, set
  under Settings). A rule is one entry of `PRELABEL_RULES` in
  `app/domain/prelabel.ts`: a name, the kinds it works for, a zod schema of
  its settings and a function `(schema, data, config) => Answer | null`. Two
  ship with the app and call no service: keyword lists per label for text
  classification, and phrase lists per entity type for spans. Both match
  with `findTerms`: one pass from left to right over word starts, terms
  deduplicated and indexed by their first character, the longest term where
  several start at the same place, never two that overlap, compared on the
  text itself so offsets stay right where lower case changes a character's
  length. No rule calls a service (a language model is
  [apart from them](#suggestions-from-a-language-model)), and there is no
  regular expression written by a manager. The lists are capped (`MAX_TERMS`, `MAX_TERM_LENGTH`), only the
  first `MAX_SCAN` characters of a text are read, and one task stops after
  `MAX_SPANS` matches or a fixed number of comparisons, so one task costs a
  bounded amount of work and the run's time limit holds.
- **Checked like answers.** What a rule returns, and every `_prediction`,
  goes through the kind's answer validator before it is stored; what the
  schema refuses is not suggested. The work page reads it like a draft, so a
  later schema edit cannot offer something the schema refuses.
- **Off the request path.** The import stores the file's predictions and
  marks the batch `PENDING` when the project has a rule, and `startPrelabel`
  (`app/models/prelabel.server.ts`) adds a `prelabel` job in the same
  transaction. A job loop runs it (see "Background jobs"), and it stops after
  `PRELABEL_TIME_LIMIT_MS` (15 seconds), keeping what it did and saying so on
  the batch page (`TIMED_OUT`), where "Continue" goes on with the tasks still
  to do. "Run again from scratch", for a changed rule, takes back what the
  rule suggested on tasks nobody has been handed and runs it again; both add
  a job with the change. A run that a restart cut short is a job whose lease
  runs out, and another loop takes it. Only tasks
  without a suggestion that nobody has been handed are touched, so a file's
  prediction wins and nobody sees a suggestion change under them. Writes and
  the reset lock the task rows by id first and then check, under the lock,
  that no assignment exists, the lock order a claim uses too.
- **A suggestion, not an answer.** The work page shows it in a dashed,
  labelled box and fills nothing in. "Start from the suggestion" makes it the
  answer, which the annotator then checks or changes; a draft wins over it,
  and taking it over a draft asks first. Nothing hands a suggestion in
  without an action. Pressing the button is posted to the server at once
  (`markSuggestionTaken` sets `fromSuggestion` on the claim); the submission
  reads it from there, not from the form, and records `suggestionUnchanged`
  (from `sameAnswer`). The review page, the quality page and the export show
  both.
- **Counted nowhere.** Consensus, agreement, gold scores and pay read
  answers only. The suggestion is kept apart on the task.
- **Gold and qualification.** Qualification questions never get one. Gold
  tasks only show the rule's suggestions, which come from the task's data
  alone, like any other task's; a task without one would stand out as gold.
  A `_prediction` on a `_gold` row is refused at import, since a prediction
  written next to the answer could be the answer, and a gold copy keeps
  only a rule's suggestion of the task it was copied from, or a language
  model's when it goes among tasks that have those. A project that
  uses only file predictions therefore has gold tasks without suggestions,
  and the quality page says that they can be told apart.
  Suggestions handed in through the API are written without knowing which
  tasks are gold, so gold tasks take those (`suggestions.server.ts`), and a
  batch that hands out tasks takes them only if no gold task is left without.

## Suggestions from a language model

A manager lets a language model suggest answers for a batch.
`domain/llm-suggest.ts` has what is asked for each kind, how a reply becomes an
answer, the estimate and the words; `domain/llm-prices.ts` the prices;
`models/llm-suggest.server.ts` the run and the queries. The call, the untrusted
data and the errors are those of the
[language model check](#language-model-checks). What comes out is a suggestion
like any other, and everything in "Suggested answers" holds for it.

- **Not one of the rules.** A rule is a function that answers at once and for
  nothing, and it runs by itself after an import. A model costs money, so it
  runs when somebody has seen the estimate and said yes.
- **The kinds** are in one `switch` in `suggesterFor`, without a default: a new
  kind does not compile until it is decided. Each gives its setup in words, a
  JSON schema for the reply and `read`, which makes the kind's answer of it.
  Then `validateAnswer` decides, as for an annotator. A model cannot count
  characters, so for entities it copies the passage and what stands before it,
  and `placeQuotes` finds the offsets in the text. Where that leaves a doubt
  the whole reply is given up. Image kinds, and forms that show a picture, are
  refused: the picture is not sent, and a guess is no suggestion.
- **The reply's schema** has closed objects, everything required and no
  unions, which all models on offer take. "Not answered" is an empty text or
  list and "cannot tell" has a value of its own, so the model is never forced
  into a made-up answer.
- **A run is a row and a chain of jobs.** A job (`llm-suggest`, `beside`) works
  for 15 seconds with four requests at a time and then adds the next one in
  the transaction that ends its part. So other jobs get their turn and a
  restart loses no more than the requests under way. `slice` numbers the
  jobs: one that is delivered twice finds another number and does nothing.
  `working` says that a job is still finishing, so a run that is stopped and
  goes on at once does not get a second chain.
- **No task twice.** A task that ended has a row in `LlmSuggestionResult`,
  written with the suggestion, and the next look leaves it out. The one
  exception: a process that dies during a request asks about that task again,
  since nobody knows what came of it. It is counted and paid twice, and stored
  once.
- **Only tasks nobody was handed.** `OPEN_FOR_IT` is the condition, read when a
  task is chosen and again under its row lock when the reply is stored. A task
  handed out during the request ends as `DROPPED`. A file's prediction is never
  touched, and a rule's neither.
- **The batch is paused while a run goes.** Otherwise tasks would be handed out
  before their turn, gold tasks among them, and those can never get a
  suggestion afterwards. The run lifts the pause it made (`pausedAt` is the
  same moment) when it is done, and leaves somebody else's. After a stop the
  batch stays paused until the run ends or somebody resumes it.
- **Limits.** Before each request the run reads its state, the switch, the
  pause and its token limit. What is under way counts with its estimate, so
  the four lanes cannot pass the limit together; only a reply longer than
  expected can end above it. The daily limit is the same upsert as for checks
  with a column of its own, so a large run does not use up the checks of that
  day. Ten tasks in a row without a usable answer (`MAX_FRUITLESS`) stop the
  run: something is wrong with the setup, and it would only cost.
- **Errors.** `afterError` sorts them: the task's own (declined, cut off, too
  long) are written down and the run goes on; a missing or refused key, the
  bill or a rejected request stop it; a busy or unreachable service makes it
  wait, 30 seconds after some progress and with the job's growing wait
  otherwise, until the fifth attempt in a row fails.
- **The estimate** comes from the bytes of the tasks and the prompt, a third of
  a token each, which is on the high side, and from the average reply of the
  project's earlier runs with that model or an assumed one. The service can
  count tokens exactly, but only when it is sent the tasks, before anybody
  agreed to that. The start carries the number of tasks the manager saw and is
  refused when more are waiting by then.
- **The share without a suggestion** is an HMAC of the task's id with the
  project's queue secret, so it is the same in every run and a larger share
  only adds tasks. `Task.suggestionHeldOut` is true for those, false for tasks
  the model was asked about, null for all others. No page or answer an
  annotator or a reviewer gets on a task mentions it. The comparison is in
  [quality](quality.md#with-and-without-a-models-suggestion).
- **Gold.** A gold task is asked about, drawn and stored like any other, and a
  wrong suggestion for it is kept: taking it back would say which tasks are
  gold, and whether people fall for it is what gold is there to show. A task
  without a suggestion says nothing, because the draw and unusable replies
  leave some of every sort without one. What would tell is gold that no run
  reached. So a run does not start in a batch where gold was handed out
  without a suggestion already, a gold copy takes over what its original had
  and is refused when the original was never asked, and the batch page counts
  gold that came in some other way.
- **Not here**: the Message Batches API, which costs half and answers within a
  day; prompt caching; a notification at the end of a run.

## Checks before a submission

`Project.checks` is a list of rule checks: an id, a rule, `warning` or `block`,
and the rule's settings. A rule is one entry of `CHECK_RULES` in
`app/domain/checks.ts`: a name, the kinds it works for, the zod schema of its
settings, the fields the settings page shows for them, and a pure function
from an answer to what is wrong with it. A new rule needs nothing else.

- **Texts and choices.** Rules do not know the answer of a kind. They ask
  `answerParts` (`app/domain/answer-parts.ts`) for what was chosen and what
  was written. A new labeling kind gets a case there, and its name in
  `ALL_KINDS` (and `TEXT_KINDS`, if annotators write something) in
  `checks.ts`.
- **Bounded.** Lists of words and numbers, never a manager's regular
  expression. At most 20 checks, 300 words over all of them, 20 earlier
  answers, and the first 10,000 characters of a text.
- **The server decides**, in `submitAssignment` and `resubmitAssignment`,
  through `checkBeforeStoring` (`app/models/checks.server.ts`). It runs in
  their transaction once the work clock and the task row are locked and the
  work is known to be still open, before anything is credited or scored. A
  refusal writes `CheckFiring` rows for the quality page and nothing else:
  the claim, its draft and its time stay. Those rows take a key-share lock on
  the assignment, after the task row, so the lock order holds.
- **The page asks first.** `SubmissionChecks` runs the same code when the form
  is submitted and shows what it finds at once. The form is posted all the
  same, because the server knows the last answers, decides and counts; its
  answer replaces the page's.
- **"Hand in anyway"** posts the keys of the warnings on the page. A key names
  the check, its setting and what was found (which words, which text), not the
  wording, so a working time that went on is the same warning. If the server
  finds a warning whose key was not posted it stores nothing and shows the
  whole list again. A block has no way past it.
- **Working time.** The rule reads the time the page counted (or the draft
  saved, if that is more), cut to the time since the claim. It does not read
  the credited time, which leaves out minutes already credited to other work.
  For a revision it adds what the assignment was credited before. It never
  asks for more than half the time limit, so a claim cannot run out first.
- **The last answers** are read with one query from the index on
  `(projectId, userId, submittedAt)`, only when a check asks for them, and
  without the assignment itself. The work clock puts one person's submissions
  in line, so two at once are compared one after the other.
- **Gold.** Nothing in the checks is told whether a task is gold.
- **After a schema edit** a check that names a label the schema lost does not
  run, and the settings page says so.

## Webhooks

What a receiver sees is in [api](api.md#webhooks). The code: `domain/webhooks.ts`
(events, addresses, the form), `lib/webhook-sender.server.ts` (the request and
the signature), `models/webhooks.server.ts` (queue, job, settings) and
`models/task-events.server.ts` (what happened to a task).

- **One place for task results.** Every transaction that can complete a task,
  open it again or change its answer calls `taskChanged` with the task before
  and after. There are two: `refreshTaskStatus`, which every submission,
  resubmission, review and overturned dispute goes through, and
  `adjudicateTask`. A take-back needs none, since it is refused on a complete
  task. `moveTasks` calls `tasksLeftBatches`, because a batch is also done when
  its last open tasks move away. Automations hear of finished batches and of
  adjudication in the same place, and `sendToAdjudication` calls it too.
- **No longer complete.** That sends `task.reopened`. Saying nothing would
  leave the receiver with an answer that does not hold. A complete task whose
  answer changes sends `task.completed` with `corrected`; the same answer
  counted again sends nothing.
- **Gold** and qualification tasks return at the top of `taskChanged` and are
  left out of the count in `batch.completed`. A payload has no task number
  either: gaps in the numbers would show where gold rows were.
- **The last two tasks at once.** Two transactions that complete the last two
  tasks of a batch would each see the other's as open. An advisory lock per
  batch, taken after the task row, lets the second one count after the first
  has committed.
- **Outbox.** `queueWebhook(tx, ...)` queues one delivery to one webhook and
  `tellWebhooks(tx, ...)` one to every webhook that is on and subscribed. Both
  write a `WebhookMessage` with its body and a job in the caller's
  transaction. The webhook row is held `FOR KEY SHARE`, so deleting it cannot
  make a submission fail. A new event is a line in `WEBHOOK_EVENTS`.
- **The job** sends one message and writes a `WebhookDelivery` per attempt. It
  counts tries on the message, not on the job, and puts itself back with
  `JobLater`; the attempts of the job only count runs that broke. A job names
  the time its message was queued, so a message that is queued again leaves the
  old job with nothing to do. Lock order: job, webhook, message; none is held
  during the request.
- **Hold.** A failure holds the whole webhook back (`holdUntil`, 30 seconds
  doubling to an hour), and its other jobs are put back without a request.
  Otherwise a dead address with a thousand messages would keep the job loop
  busy with timeouts. Any request that arrives ends the hold. A message is
  given up a day after it was queued, and the webhook is turned off when
  `failingSince` is a day old.
- **Where a request can go.** The server sends to an address someone typed, so
  the sender looks the name up itself, refuses it when any answer is not public
  (`isPublicAddress`, which fails closed), and hands the checked addresses to
  the socket, which never looks the name up again. TLS still checks the
  certificate against the name. No redirects, no kept connections, ten seconds
  for everything, and at most 16 KB of the answer is read and dropped. The page
  shows the status code and words of our own, never text from the other side.
- **Secrets** are sealed like the two-step secrets, under a key of their own
  made from `TOTP_KEY`. Without the variable, production refuses to make a
  webhook; plain text is not a fallback. A secret that cannot be read (another
  key) counts as a failure and nothing is sent unsigned.
- **Audit.** Made, changed, new secret and deleted are in the trail with the
  host only, since a path or a query can hold a key. A webhook that turns itself
  off has no actor and so no entry; the notification and the page say it.
- **Cleaning up.** `webhook-cleanup` runs daily and removes finished messages,
  their attempts and their jobs after 30 days.

## Automations

A rule of a project: "When ..., if ..., then ...". The code: `domain/automations.ts`
(triggers, facts, actions, reading a rule, conditions, every sentence; pure),
`models/automation-events.server.ts` (events become runs),
`models/automation-actions.server.ts` (what a run does),
`models/automations.server.ts` (making them, the jobs, proposals) and
`models/annotator-holds.server.ts` (what was decided about a person).

- **Events are outbox rows.** The transaction that finishes a batch, scores a
  gold task or takes a task from the queue writes an `AutomationRun` and its job
  for each automation that listens. A change that is rolled back leaves
  neither. `(automationId, eventKey)` is unique and the key names the event, so
  one event fires an automation once. A project without a listening automation
  pays one count.
- **Crossing.** Gold accuracy and the length of the queue fire on the way under
  their value, not while they stay there. An `AutomationMark` says who is under
  it now; it goes when they are back at or over the value with enough scored
  tasks, and only then can it fire again. Making, changing or turning on an
  automation marks who is under the value already, without firing. The accuracy
  is `goldStandings`, the number of the quality page.
- **Two at once.** An advisory lock per batch (the one of the webhooks), per
  project's gold scores or per project's queue makes transactions look one after
  the other, so two people who finish the last two tasks fire once. They are the
  last locks of a transaction, in that order; then the automation rows
  `FOR KEY SHARE`, so that removing one cannot make a submission fail.
- **A run** is one transaction: job row, automation row, run row, then what the
  actions write. The actions and the end of the run commit together, so a job
  that runs twice does nothing the second time. What an action cannot do (the
  batch is gone) fails the run; an exception rolls it back and the job tries
  again. Three failed runs in a row turn the automation off and tell its maker.
- **Conditions** use what was true at the event. Only the counts of the project
  (waiting for review, for adjudication, left to hand out) are taken when the
  run's turn comes. What is not known never holds.
- **No chains.** Actions write no events. One that pauses a batch can leave the
  queue short: the mark is set without a run.
- **People are only proposed.** `review_all` and `take_off_queue` write an
  `AutomationProposal` with the numbers of the event. A manager accepts or
  declines it, never about themselves. Accepting sets an `AnnotatorHold`:
  `claimNextTask` gives them no new task, or `submitAssignment` sends everything
  to review. Work that exists, its reviews and its pay are not touched, and a
  claim they hold can be finished. The hold is apart from `ProjectMember`, so
  leaving and joining again does not end it; a manager does, on the same page.
- **Annotators hear nothing** of rules, proposals or measures; somebody without
  new tasks reads that there are none for them for now. Only admins, managers
  and reviewers of the project can be told, and never the person it is about,
  which is checked when the message is sent. A notice names the event, no score.
- **Webhooks.** An automation can send to one webhook of the project
  (`queueWebhook`), with nothing about a person in the body. The action is not
  offered for gold accuracy, since a receiver must not learn that there is gold.
- **The clock.** `automation-day` adds a job for each timed automation of the UTC
  day, keyed by automation, day and time; saving one adds today's when the time
  is still to come. Paused projects run them too, drafts and archived ones do not.
  The same daily job removes runs that ended 90 days ago.
- **A new action** is a row of `ACTIONS`, its shape, its fields in the form and
  its function in `ACTION_RUNNERS`. TypeScript asks for each.
- **Copies.** "Duplicate project" copies no automations: they name batches and
  webhooks that the copy does not have.

## Pictures the portal keeps

What users see of it is in [files](files.md). A task holds the name of a file in
its row and nothing else; `StoredFile` ties the name to an object, per project.

- **Storage** (`app/lib/file-storage.server.ts`): a folder or an S3-compatible
  bucket behind one type, `FileStorage`. `fileStorage()` is null without
  settings, and everything else asks it first. Requests to a bucket are signed
  by `domain/s3-signature.ts`, tested against the examples Amazon publishes.
  A key is made of ids from the database (`storageKey`) and checked again by the
  storage. A name from outside is never part of a path.
- **Upload.** `startUpload` writes a `FileUpload` row and gives out an address
  for exactly the announced number of bytes: the bucket's own, or `/uploads/:id`
  for a folder. What arrives is under `incoming/` and is shown to nobody. An
  address for an upload still works after the file was looked at, so an upload
  is never served or kept as it is: the import reads the bytes, checks those
  bytes, and writes them as a new object.
- **Zip files** are read by `domain/zip-read.ts` through ranges: the directory
  first, then only what rows name, one file at a time in memory. The comment at
  the top of that file lists what is refused.
- **Import.** `importFiles` gives `importFile` three things: what is wrong with
  a name (`ImportOptions.fileProblem`; the rows are read twice, first to collect
  the names), `keep`, which stores what is new, and `done`. A `StoredFile` is
  written before its object, without a name. `createBatch` gives the names in
  the transaction that writes the tasks (`claimFiles`), so a file without a name
  is one nobody uses, whatever stopped the import. Lock order: project `FOR
SHARE`, the advisory lock on the project's file names, then the files used
  again `FOR SHARE`.
- **Showing.** Every loader that sends a task's data to the browser sends it
  through `pageTaskData` or `pageData` (`app/models/files.server.ts`), after it
  has decided that the person may see the task. Names become addresses there. A
  new page with task data has to do the same; without it the picture does not
  load, and nothing leaks.
- **The address** (`app/lib/file-address.server.ts`) has a sealed part with file,
  task and person, encrypted because ids are in the order of time and a gold
  copy's picture is older than its neighbours, and a date with a signature.
  `openFile` asks again at every request who the session is and whether the
  task is theirs to see (`maySeeTask`). A new role or a new way to see a task
  needs an answer there. The sealed part stays the same when the date changes,
  so `useImageFailed` keeps the picture on screen when a loader runs again, and
  asks for a new address once when one fails.
- **The end.** `deleteBatch` adds a `files-unused` job when the project has
  files. The job takes the name from every file that no task of the project has
  in any field, holding the files `FOR UPDATE`, and then deletes the objects and
  the rows. An import that wants one of them again at the same moment either has
  its tasks counted or fails with `files_changed`. `files-cleanup` runs once a
  day for uploads and nameless files that are left over.

## Background jobs

`Job` rows hold work that runs off the request: a kind, a JSON payload, when
it is due (`runAt`), the attempts so far out of `maxAttempts`, a lease
(`lockedUntil`, `lockedBy`), the last error, and `doneAt` or `failedAt`. The
code is `app/lib/jobs.server.ts`; the kinds and their handlers are
`JOB_HANDLERS` in `app/models/jobs.server.ts`: `prelabel`, `llm-check`,
`llm-suggest`, `task-hashes`, `webhook`, `automation`, `automation-time`,
`work-signs`, `dataset-version`, `model-run`, `files-unused`, `export-time`, `export-run`,
`mail-invite`, `mail-reset`,
`mail-notices`, `mail-org-day`, `demo-tend`, and `forecast`, `webhook-cleanup`,
`automation-day`, `work-signs-day`, `dataset-sweep`, `files-cleanup`, `export-day`,
`mail-day` and `demo-day`, which run once a day.

- **Adding.** `enqueueJob(tx, ...)` takes the transaction of the change the
  job belongs to, so the batch and its job commit together. A job with a
  `key` (`prelabel:<batchId>`) is not added again while one with the same
  key is open; the key is guarded by an advisory lock, the last lock its
  transaction takes. After the commit the caller calls `wakeJobs()`, so the
  loop of the same process starts at once instead of at its next look.
- **Taking.** `takeJobs` is one statement: it picks due jobs whose lease is
  free with `FOR UPDATE SKIP LOCKED`, sets a lease of `LEASE_MS` (a minute)
  and counts the attempt. Two loops never take one job while its lease holds.
  Every take counts, also one whose process was killed: a job whose lease ran
  out on its last attempt is failed with "The last attempt never finished"
  and its `giveUp` is called, instead of being taken again. Its dates go
  through `utc()`, like every other raw query.
- **Running.** The handler runs after that statement has committed, so the
  loop holds no lock while a handler works. Job rows are the only rows the
  loop locks, and never together with anything else, so the claim path's
  lock order (task, then assignment) is not touched; the prelabel handler
  keeps that order in its own writes.
- **Beside.** Jobs of one take run one after the other. A kind marked
  `beside` (`llm-check`, `llm-suggest`, `dataset-version`, `dataset-sweep`,
  `model-run`, `export-run`, `export-day`) spends its time waiting for another service, so its
  jobs of one take run at the same time and next to the others. Otherwise ten
  slow calls would hold up an import, and the leases of the last ones would
  run out before their turn. The loop still waits for the whole take: at most
  one call's timeout, and 15 seconds more while a model runs over a batch.
- **After.** Done sets `doneAt`. A failure stores the first line of the error
  and puts the job back after `retryDelayMs` (30 seconds, doubling, at most
  an hour); after the last attempt it sets `failedAt` and calls the
  handler's `giveUp` (for `prelabel`: the batch becomes `FAILED`). Both
  writes name the attempt they belong to, so a run whose lease ran out
  cannot undo what a newer run of the same job wrote. A handler that throws
  `JobLater(at)` is put back until then without the run being counted, and one
  that throws `JobFailed` fails at once, for when another try cannot help.
- **Twice.** While a handler works, its lease is renewed every
  `HEARTBEAT_MS` (20 seconds) through the attempt fence, so only a run that
  hangs or whose process stopped loses its job. A lease that runs out while
  a handler still works lets another loop take the job. Handlers must be
  safe to run twice, and get `holds(tx)`, which locks the job row and says
  whether this attempt still holds it: the prelabel run writes the batch's
  state only then (job row first, then the batch), so a stalled run cannot
  write over a newer result. The prelabel
  handler leaves a batch alone that is no longer `PENDING`, and a run only
  touches tasks without a suggestion that nobody was handed.
- **The loop.** `startJobLoop` looks for due jobs every `POLL_MS` (five
  seconds), straight away again after it found some, and when woken. It is
  polling, not `LISTEN`/`NOTIFY`: one indexed query, and no connection held
  open. The web process starts it from `app/entry.server.tsx` unless
  `JOBS_IN_WEB=false`. The `worker` compose service runs the same build with
  `docker/worker.mjs`, which calls `runJobWorker` from the entry. On SIGTERM
  the loop takes no more jobs; the one it runs finishes, or the process is
  killed and its lease runs out. A reload in development starts a new loop
  with the current handlers and stops the old one.
- **Daily jobs.** A handler with `daily: true` runs once per UTC day by
  itself. There is no scheduler and no job that adds the next one, since such
  a chain ends for good with the first link that is lost. Instead every loop
  calls `addDailyJobs` at its first look of each day, also right after it
  starts, and adds the job `<kind>:<day>` with `once`: under the key's
  advisory lock, any job with that key, finished ones too, makes it a no-op.
  So several processes and restarts leave one job per day, a day on which
  nothing ran is skipped, and the next day does not depend on this one. The
  process that adds a day's job removes the finished ones of that kind after
  30 days.
- **Tests** call `runDueJobs(now)` instead of waiting for timers.
- **Upgrade.** The migration turns every batch that was still `PENDING` into
  a job, so nothing waits for its batch page to be opened.
- **Not here**: done and failed jobs other than daily ones and those of
  webhooks, automations and mail are never removed (one per import and one per
  checked submission; a run over a batch removes its own), and there is no page that
  lists all jobs. Admins see the failed ones of their organisation on `/server`.
- **A new kind** needs a line in `domain/job-kinds.ts`: its words, and which
  field of its payload leads to its organisation. A unit test asks for it.

## Language model checks

A manager writes up to ten rules, and a language model holds submissions
against them. `domain/llm-check.ts` has the rules' form, what is sent and how
the reply is read; `lib/llm.server.ts` makes the call;
`models/llm-check.server.ts` has the job and the queries.

- **A hint, nothing more.** The job writes `LlmCheckResult` and
  `LlmUsageDay`. It never writes an assignment, a task, a review or anything
  about pay, and takes no lock on them.
- **Failed rules on accepted work.** Work that sampling left unseen is
  accepted in the submission's own transaction: it is payable from then on, it
  can complete the task, and a pay run may have closed over it. So a failed
  rule does not undo that. With `onFail = SPOT_CHECK` the result is `flagged`,
  and the review page lists it for a spot check, which records a verdict and
  changes nothing either. The other way, holding work back until the check is
  done, was turned down: pay and completion would wait for an outside service,
  and a passing verdict would then be what accepts the work.
- **When.** `startLlmCheck` runs in the transaction of a submission or a
  resubmission, after the answer is written: it draws the share, and adds the
  row and the job. Gold and qualification answers are left out. They have a
  known answer already, and a check that is missing or there must not tell
  anybody which tasks are gold.
- **Which answer.** `Assignment.submittedAt` moves with every hand-in and the
  answer is written at no other time, so it is the version of the answer. The
  job compares it before the call and again when it stores the reply; a
  result about another version ends as `DROPPED`. The pages compare it too.
- **Twice.** Only a row that is `WAITING` is worked on, and the reply is
  written only while the attempt holds its job. A run that lost its job still
  adds its tokens. Lock order: job, result, day.
- **How it ends.** `DONE` with a verdict per rule, `FAILED` (asked, no usable
  reply), `SKIPPED` (not asked) or `DROPPED`; `error` is a key of
  `LLM_ERRORS`, which has the words. A busy or unreachable service is asked
  again up to five times, a timeout or a malformed reply once, the rest never.
- **The daily limit** is one upsert on `LlmUsageDay` before each call that adds
  one only while the count is under the limit, so two workers cannot both take
  the last one. A call the service rejected without running it is given back;
  a timeout is not, since it may have run. A process that dies during a call
  leaves the call counted.
- **Untrusted text.** The system text and the rules are ours and the
  manager's. The task and the answer go as JSON in a tool result, which the
  model is told to read as data. The reply has a JSON schema with exactly the
  rules' ids, and `readVerdicts` checks it again: a missing or an extra rule,
  an unknown verdict or an empty reason is no result. The ids are positions,
  so there are at most ten different schemas; the service compiles each one.
  A task can still talk a model into a wrong verdict, which is one more reason
  it decides nothing.
- **Not sent**: people's names, addresses and ids, ids of tasks and projects,
  gold answers and suggestions. The address of an image is left out as well.
  It can be signed or internal, and passing it on would have a third party
  fetch it, while this server never fetches addresses from task data. The
  model is told that the picture is missing and answers "could not tell".
- **Try it** runs typed rules over the last ten submissions a reviewer decided
  on, up to half of them sent back or corrected unless there are too few
  approved ones. It is a job per submission under the same limit, one try at a
  time per project (the project row is locked while it starts), and the next
  one replaces it. Its results are shown on the settings page only.
- **The provider.** `LlmProvider` takes system text, a prompt, one piece of
  untrusted data and a JSON schema, and returns parsed JSON or a named error,
  with the tokens. It knows nothing of rules, so other uses can share it. The
  Claude API is the one implementation. Tests set a fake with
  `setLlmProvider`; without one `llmProvider()` is null under test, so no test
  can reach the network.

## Accessibility

What a keyboard or screen reader user gets, and where it is checked.

- **Every action has a keyboard path.** Entity spans: Tab to the text, the
  left and right arrows walk it word by word (`wordRanges` in
  `domain/spans.ts`: words, and punctuation marks on their own), Shift with
  an arrow selects one word more or less, Enter marks the selection with the
  active type. These keys only act while the text has focus. Boxes: see
  "Boxes on an image" below; the list under the picture says every box with
  its label and position, and picking one there gives it focus on the
  picture, where the arrows, the label keys and Delete work on it. A box's
  label can also be changed in the list.
- **Radio groups are real radio buttons**: the labels of a single-label
  classification (checkboxes for multi-label), the pairwise preference, the
  pairwise score rows and the reviewer's quality score. One tab stop per
  group, the arrows choose, and the hotkeys still work while one has focus.
  A chosen label or preference also shows a tick, not only a colour.
- **Focus.** After a navigation focus goes to `<main id="main">`
  (`app-layout.tsx`), unless the page put it somewhere itself. After "Submit
  and next" it goes to the next task, and a live region says the task's
  reference and the count for today. The list of shortcuts is a modal
  dialog: focus moves into it, Tab stays inside, and closing it puts focus
  back. The skip form and the armed approval give focus back the same way
  (`use-dialog-focus.ts`), unless the person moved it on themselves. Every
  focusable element shows the `:focus-visible` ring from `app.css`;
  visually hidden radio buttons draw it on their visible part, and a box on
  the picture draws a dashed ring, since SVG shows no outline. The questions
  about a box or an entity give focus back to it, or to the button in the
  list they were opened from.
- **The search** (Ctrl+K) is a combobox in a modal dialog, see
  [Search](#search).
- **What is said aloud.** One live region per interface: the word or words
  under the entity cursor and what was marked or removed; a box added,
  moved, resized, relabelled or removed, undo and redo, the zoom. The
  countdown says the time left at 10, 5 and 1 minutes and when it is up
  (`timeAnnouncement`); two minutes belongs to the warning, which is an
  alert. A draft that could not be saved is said; a save that worked is not.
- **Colour.** Text is at least 4.5:1 on its background. `text-slate-400` is
  gone (2.6:1 on white); hints and meta text use `text-slate-500`, and red
  text is `rose-700`. The chart on the quality page and the gold flag are
  also there in words.
- **The task builder** needs no drag and drop. The palette and the canvas are
  one tab stop each, the arrows walk them, and every move has a button and a
  key (Shift with an arrow). The focus stays on what was moved, and a live
  region says the new place (`placeOf` in `domain/task-builder.ts`), what was
  removed and what an undo took back. Controls that have nothing to do are
  `aria-disabled` and keep the focus.
- **Checked by tests.** `tests/dom` runs in jsdom with Testing Library and
  `vitest-axe` (the `dom` project in `vitest.config.ts`): all
  interfaces, editable and read-only; the work page for every kind; review,
  revise (both modes), qualification test and task page for every kind;
  project settings, quality, payouts and earnings; the list of shortcuts and the skip
  form. Every page renders inside the real app layout, and `tests/dom/axe.ts`
  is the one place where an axe rule may be switched off, each with its
  reason. The only one is `color-contrast`, because jsdom computes no
  colours: `tests/unit/contrast.test.ts` reads Tailwind's palette from the
  theme the stylesheet imports, finds every text colour class in `app/` and
  the background it sits on, in every state the class string names (a
  hover or focus background is checked with the text colour in effect then):
  its own class string first, else a parent background listed for that file,
  else the page and card surfaces. It works the ratios out
  (`domain/contrast.ts`), in light and in dark. It also checks the focus ring
  (3:1) and the text on the default entity colours. Small key tests in `tests/dom` cover the
  entity cursor, the radio groups, the shortcut list, the box list and the
  next task.
- **Not checked by machine.** Anything that needs layout: the size of
  targets, reflow at 400% zoom, and the colours a schema gives its entity
  types or what is under a box on an image. Box labels on the picture are
  drawn in the label's colour over the image and cannot be checked; the list
  under the picture is the readable version.

## Light and dark

Everybody chooses light, dark, or as their system has it, on the account page or
in the search (`User.theme`, `domain/theme.ts`). The server writes the choice into
`<html data-theme>`, so the first paint is right without a script. Pages without a
person (signing in, the demo's front page) follow the system. The product page
in `site/` has no `data-theme` and is always light, and so is anything printed.
Mails do not use the stylesheet.

- **Components do not say which theme they are in.** They use Tailwind's names,
  and `app/theme.css` gives each name a second value with `light-dark()`. The
  names are places on a scale:

  | For                         | Name                                                                          |
  | --------------------------- | ----------------------------------------------------------------------------- |
  | The page, a well in a card  | `bg-slate-50`                                                                 |
  | A card                      | `bg-white`; with `shadow-lg` it lies over the page and is lighter             |
  | Under the pointer           | `hover:bg-slate-50`, `hover:bg-slate-100`                                     |
  | Chosen                      | `bg-indigo-50`                                                                |
  | A line, the edge of a field | `border-slate-200`, `border-slate-300`                                        |
  | Text, quiet text            | `text-slate-900` to `600`, `text-slate-500`                                   |
  | A box about something       | `bg-rose-50`, `border-rose-200`, `text-rose-800`; amber, emerald, sky, indigo |
  | A filled button             | `bg-indigo-600`, `bg-rose-600` with `text-white`                              |

  In light every value is Tailwind's own. The other families of Tailwind have no
  second value; add the family to `theme.css` before using it.

- **One name, two jobs.** White is a card and also the text on a button, and
  `indigo-600` is a button and also a ring. `--background-color-*` and
  `--text-color-*` give such a use a value of its own. That is why `bg-white`
  gets dark and `text-white` does not.
- **Colours that are not on the scale**, of labels, entities and charts, are in
  `domain/palette.ts`. `paint(colour)` with the class `paint-bg`, `paint-fill` or
  `paint-stroke` shows them. A chart names both values; a colour from a
  schema gets its partner from `darkPartner`, which changes only one that is too
  dark or too light to be seen.
- **A picture in a task is never touched**, and what is drawn over it is the same
  in both themes. `theme-light` on an element keeps all that is in it light: the
  frame of a picture, the toast, the bar of the demo.
- **`dark:`** is for the little the names cannot say, such as the white edge
  a QR code needs.
- **A choice counts from the click on.** `components/theme.tsx` posts it to
  `/theme` with a plain `fetch`, one after the other, and the page stays as it is.
- **Browsers from before spring 2024** do not know `light-dark()` and show the
  light theme.

Tests: `tests/unit/theme.test.ts` names file and line of a colour in `app/` that has
no value for dark, and checks that the light half is Tailwind's own.
`tests/unit/contrast.test.ts` works out text (4.5:1) and marks (3:1) on every
surface in both themes. `tests/browser/dark.spec.ts` runs axe on the main pages.

## Boxes on an image

`app/components/labeling/bounding-boxes.tsx` wires the pointer and the keys to
pure code: the geometry in `app/domain/geometry.ts`, undo in
`app/domain/history.ts` and the keys in the key map.

- **Image pixels.** A box is stored in pixels of the image, whatever is on
  screen. The view is `{ zoom, x, y }`: zoom 1 fits the whole image, `x` and
  `y` are the image pixel in the top left corner. `toImage` and `toScreen`
  convert at any zoom and position, and the picture is shown with one CSS
  transform (`viewTransform`). Zoom and position are kept for the session
  under the assignment's id (`viewKey`) and never reach the draft or the
  answer. Coordinates are kept to a tenth of a pixel and inside the image
  (`storedBox`). The component stores every box that way, and `validateBbox`
  and the draft reader compare the minimum size on the same rounded box, so a
  box the interface keeps is never refused or dropped as too small.
- **What a press does** is decided by `hitTest` and `pointerIntent`. The
  handles of the selected box come first. Of the boxes under the pointer the
  smallest wins, so a box inside a larger one can always be reached, and of
  two equally large ones the topmost. A press on a handle resizes, on a box
  moves, on the background draws. With Space held or the middle button it
  moves the view. Handles, lines, labels and the reach of a press are sized
  in screen pixels, whatever the size of the image and the zoom.
- **A drag** starts only after four screen pixels, so a click never moves a
  box. While it lasts the component shows a preview, and the answer changes
  once, when the drag ends, so the draft autosave never sees a half dragged
  box. Escape, a lost pointer (`pointercancel`) and a release more than 24
  pixels outside the picture put the box back; inside that margin it stops
  at the edge. `moveBox` keeps a box inside the image, `resizeBox` flips it
  when a handle is dragged past the opposite side, and neither lets it get
  smaller than the schema's `minBoxSize`. The drag is measured in the view it
  started in, so zooming meanwhile does not make the box jump, and only the
  view keys work while it lasts: a removal or an undo during a drag is
  ignored.
- **Without a pointer.** Every box can take focus, and the box that has focus
  is the selected one, so Tab walks through them. `n` puts a new box in the
  middle of the view. The arrow keys move the focused box by one image pixel,
  with Shift by ten, and after `r` they resize it instead. They only do so
  while a box has focus; elsewhere they scroll the page or move inside a
  radio group as usual. Resizing is a mode and not a second modifier, because
  Alt and Ctrl with the arrows belong to the browser, the system and screen
  readers.
- **Undo and redo** (Ctrl+Z, Ctrl+Shift+Z, and two buttons) step through one
  history for the picture: drawing, moving, resizing, relabelling and removing
  are a step each, a whole drag is one step, and a run of arrow presses on one
  box is one step too. The selection is part of every step, which is why boxes
  need no ids. The history starts over when the answer is replaced from
  outside (a restored draft).
- **Zooming.** The wheel zooms around the pointer, `+` and `-` do the same,
  `f` fits the whole image. On a page where the picture can be edited the
  wheel always zooms. A read-only picture leaves the wheel, and touch, to the
  page until it has been zoomed with a button or a key, so a page with
  several pictures still scrolls.
- **Read-only** is the same component with `readOnly`: it can be zoomed and
  moved around and nothing else. The pointer learns that in `pointerIntent`,
  the keys from the `readOnly` rows of the key map, and `apply` in the
  component is the one gate every change to the boxes has to pass.
- **Touch and pen** use the same pointer events. A picture that can be edited
  or is zoomed sets `touch-action: none`, so a finger draws and moves instead
  of scrolling the page. There is no pinch zoom.

## Attributes of boxes and entities

A label can ask for more about each of its objects. `app/domain/attributes.ts`
holds the whole of it, for both kinds: the schema of the list, reading and
checking values, what a new label keeps, merging, comparing and the words.
The values are in the box or span itself (`attributes`, by key). An object
about which nothing was said has no such property, and a schema without
attributes parses to what it was, so projects without them store and export
what they always did.

- **One place asks.** `components/labeling/attribute-panel.tsx` floats beside
  the object, right, left or under it, in the box around the picture or the
  text. The interface decides when it opens: after drawing or marking, or
  after a new label, when something required is open. When nothing is, the
  focus stays where it was and drawing goes on as before; a note at the box
  says that `a` opens the questions. The list of objects has a button with
  what was said, and the panel goes back to where it was opened from.
- **Keys.** The rows are in the key map with `within: 'attributes'` and count
  only while the focus is in the panel, where the other keys of the interface
  rest: a digit answers there, and relabels everywhere else. The panel handles
  them itself, so Enter in its text box can never hand in a form around it.
  Undo and redo work in it too.
- **Another label** (`relabelled`) keeps the values the new one also has: the
  same key and type, and a choice that is in its list. The others go. Values
  are part of the object and the object part of the history, so undo brings
  them back with the label.
- **Missing answers.** `validateAnswer` refuses a required attribute that is
  open and names the object, so the server decides as for everything else. The
  page says how many are open before that. Gold answers and suggestions may
  leave them open (`allowOpen`).
- **A draft** keeps what still fits the schema and says what had to go.
- **Scores** come from `matchedObjects` in `domain/consensus.ts`, the same
  pairs the F1 counts. See [quality.md](quality.md).

## Duplicates on import

`Task.contentHash` is a hash of what a task shows. `contentHasher` in
`app/domain/content-hash.ts` makes it, with a `switch` over the kinds that
says which fields count and how each is read (as words, code, an address or
turns). `createBatch` hashes the rows before it opens its transaction, looks
the hashes up in the index on project and hash, and then writes, leaves out or
stops (`app/domain/duplicates.ts` has the counting).

- **One import at a time.** `createBatch` first takes an advisory lock for the
  project (`lockImports`), so the second of two imports finds the rows of the
  first. It is not the project's row: claims, submissions and a settings save
  do not wait for an import longer than before. It comes before every other
  lock of the transaction and nothing else takes it. Its other effect is that
  two imports at once no longer give out the same positions. The transaction
  may take a minute, since it can have to wait for its turn.
- **A hash says how it was made.** It is `<how>:<what>`, and the first part
  stands for the fields, how they are read, and `VERSION`. An edit of the
  schema that shows other fields gives another first part. The stored hashes
  are then neither right nor wrong but recognisably old: they match nothing,
  and nothing has to be emptied in the transaction of the settings save.
  Moving a field of a form, or new labels, leave it as it is. Raise `VERSION`
  when the evening out changes; every hash is then made again.
- **What is missing** is every regular task whose hash is empty or starts
  differently. The column compares by bytes (`COLLATE "C"`, which Prisma's
  schema cannot say, so it is only in the migration), and that makes it three
  ranges of the index: asking costs a few milliseconds however large the
  project is.
- **The job** `task-hashes` fills them in, 200 tasks to a transaction, with the
  task rows locked by id like everywhere else. After five seconds it puts
  itself back (`JobLater`), so other jobs get their turn. The migration adds
  one job that adds a job per project, `updateProject` adds one when the shown
  fields change, and the import page and `importFile` add one when they notice
  that something is missing and no job is there. Its key has the first part of
  the hash in it, and a job whose schema is no longer the project's stops.
- **Gold tasks and test questions have no hash** and every query leaves them
  out as well. A gold copy repeats its task on purpose. The counts, the
  examples and "how many can be compared" are about regular tasks only, so
  they do not say that there is gold.
- **The question** on the import page is the same form sent once more: the
  first time without a `duplicates` field, which is read as `stop`. The file
  stays in the browser. The decision is made against what is there when the
  answer arrives, not against what the question said.

## Work from another tool

`/projects/move` reads the export of another tool and makes finished tasks
([moving over](moving-over.md) is the page for people). `domain/moving/` has a
reader per tool; each gives the same thing (`Found`: a schema, rows with one or
more answers, and what was lost on which line). `prepareRows` checks every
answer with the validator of its kind and merges several, and
`move.server.ts` finds the pictures and writes.

**The decision: no assignment.** An answer that was given elsewhere sits on the
task alone: `status` COMPLETE, `consensus`, `completedAt`, and
`Task.importedFrom` with the tool. There is no `Assignment` for it, because
nobody here was assigned, and every number about work is made from assignments
and reviews. The other way was an assignment with a mark "from elsewhere" and
a condition in every query. Those queries are many and new ones are written
all the time, and one that forgets the condition pays money. Without the row
there is nothing to forget.

What was looked at, and why it needs nothing: pay, earnings, pay runs and
budgets; speed and throughput; daily limits; gold scores and flags; kappa;
signs of careless work; review waits, samples, reservations and pay for
reviews; quality audits; disputes; the dashboard; "needs attention"; results by
model. They all start from `Assignment` or `Review`.

What starts from `Task` had to learn about it:

- **The overlap rule** (`applyRule`) counts accepted answers and would open
  the task again. It returns a task with `importedFrom` as it is.
- **The forecast** learns from settled tasks how many need extra annotators.
  These say nothing about that and are left out. They do count as complete.
- **The quality page** says how many completed tasks are from another tool. A
  mean agreement is of tasks that have one, and these have none.
- **The project's rule** for suggestions skips them: nobody is going to label
  them.
- **The schema in use** (`schemaUsage`) counts the labels of a proposal that
  waits for a reviewer, so that nobody can remove a label under it.
- **Deleting a batch** is refused once a reviewer has settled one of its
  tasks or a client has decided on it, as it is for tasks with submissions.

`tests/integration/move.test.ts` opens every page that shows a number about
people, work, time or money before and after a move, and compares them value
by value. It also compares every table: a move writes tasks, a batch and the
activity, and nothing else. A new page with such numbers belongs in its list.

- **A reviewer first.** The task goes to ADJUDICATION with the answer as its
  `majority`, so the adjudication page works as it is.
- **What was shown is what happens.** The server keeps nothing between the
  look and the confirmation. The browser sends the file again with a hash of
  everything the preview said. When the outcome has another hash, nothing is
  written and the page shows the new one.
- **All or nothing.** A new project, its batch and its tasks are written in one
  transaction. The page gives each form a key that becomes the batch's
  `idempotencyKey` behind an advisory lock, so a double click makes one
  project.
- **What a file may cost.** 20 MB, 5,000 tasks, the depth limit of any import;
  in a zip the text files together have 20 MB unpacked, whatever the directory
  of the zip claims.
- **Pictures** of another tool are only taken as an address when they are a
  public one, by the same check as on import. A path on this server is only
  believed in a file that this app wrote.

## The task table

`/projects/:id/tasks` lists a project's tasks with columns the reader
chooses, filters that combine, saved views and actions on many rows. It is
open to who may open the single task page, managers and reviewers, and a row
says no more than that page does: that a task is gold is shown, its expected
answer and the scores are not.

The parts are separate, so that the board and the gallery (below) show the same
tasks:

- `domain/task-filters.ts` reads an address into a `TaskView` (filter, sort,
  columns) and writes it back in its shortest form. Page, saved views, bulk
  actions and the download all go through it. What it does not know it drops,
  and lists and texts have a maximum length.
- `models/task-query.server.ts` turns a filter into SQL (`taskWhere`, values
  only as parameters), and has the page (`taskPage`), the count
  (`countTasks`, which stops at 10,000 and then says "more than") and what a
  row shows (`taskRows`).
- `models/task-bulk.server.ts` and `models/task-views.server.ts` are the
  actions and the saved views.
- `components/task-table/` draws it.

**Filters** are joined with AND, the values inside one with OR. The ones about
answers (review state, annotator, day it was answered) have to hold for one
and the same answer. Agreement is compared as the whole percent the page
shows. Days are in UTC. "Last change" is worked out from the dates of the task
and its claims, answers and reviews; there is no column for it.

**Pages** start after a task and not at an offset, so a page never skips or
repeats a task because others came or went, and a late page costs what an
early one costs. Every sort ends in the task's number and id. Empty values are
last in both directions.

Measured on 40,000 tasks with 1.5 KB of text and 74,000 assignments, median
of five runs of the page's statement, on a machine that was busy with other
work (so read them as sizes, not as exact times):

| What                                        | Without the index | With it      |
| ------------------------------------------- | ----------------- | ------------ |
| No filter, first page and one far down      | 38, 34 ms         | 0.1, 0.1 ms  |
| Label in the result                         | 33 ms             | 0.1 ms       |
| Agreement range                             | 33 ms             | 0.3 ms       |
| One annotator                               | 26 ms             | 1.7 ms       |
| One batch                                   | 5 ms              | 15 ms        |
| Answers waiting for review                  | 79 ms             | 53 ms        |
| Sorted by external id, agreement, completed | 39 ms             | 22 to 30 ms  |
| Sorted by last change                       | 335 ms            | 227 ms       |
| Text that no task has                       | 207 ms            | 180 ms       |
| Text that 111 tasks have                    | 0.2 to 1.2 s      | 0.2 to 1.2 s |

The index is `Task(projectId, position)`, 3 MB next to a table of 102 MB, and
an import of 5,000 rows took as long with it as without. `(projectId,
position, id)` was as fast at nearly twice the size. Counting took up to
40 ms, and about 200 ms with a text search. A text search and the last change
read every task of the project. They have no index: one on the text would be
large, and the last change is not stored.

**Actions** work on ticked rows (200 at most) or on everything the filter
finds. The server works out a plan: which tasks, which are left out and why,
and a digest of exactly that. The page shows the plan with the number on the
button and sends the digest back, and the server makes the plan again. When it
is another one, nothing is done and the new plan is shown to confirm.

- **Move to another batch**, 5,000 at most (`moveTasks`). A task keeps its
  number, its answers, its reviews and its claims; whoever is working on it
  hands it in as usual. Locks: the target batch (`FOR KEY SHARE`), then the
  task rows in id order (`FOR NO KEY UPDATE`), and the plan is compared again
  once they are held. No assignment row is locked or written. `deleteBatch`
  locks its batch before it looks for work, so it either sees the tasks that
  were moved in or the move finds the batch gone. Left out are qualification
  questions, tasks of a batch whose suggestions are still being made, and
  gold tasks when the target would have no open task to put them among. The
  plan also says when the target is paused, when tasks leave a paused batch
  and when gold is left behind alone. The target can be a new batch, which the
  move makes in its own transaction, for everyone and with the format `TASKS`.
  Its digest also names the batches the tasks come from, so the same form
  posted twice finds them moved already and makes no second batch.
- **Use as gold**, 200 at most, is `promoteToGold` with its own rules and
  locks. The plan only says beforehand what those rules will take.
- **Export** leads to the usual download with the selection and the confirmed
  number (see [import-export](import-export.md#exporting-a-selection)).

**Saved views** are an address with a name (`TaskView`). A private one is seen
by its owner only, admins included. Sharing one with the project takes a
manager, and a shared one can be changed or deleted by every manager and by
nobody else, not even an owner who is no manager any more (`mayChangeView`).
A change names the version the page showed, so two people saving over the same
view do not undo each other unseen. Changes to shared views are in the audit
trail.

### Board and gallery

`show` in the address picks how the tasks are drawn. It is part of the
`TaskView`, so saved views keep it, and changing it keeps the filters. All
three read the same `taskWhere` and `taskRows`.

**The stage of a task** is what it waits for. `TASK_STAGES` in
`domain/task-stage.ts` is the one list of stages with their names, and the
board, the filter `stage`, the column "Stage" and the SQL are made from it. A
task with several annotators can wait for several things. It is at the one
that holds it up the most (`HOLDS_UP`): an answer nobody has started, then
work that was sent back, then work in progress, then work waiting for review.
Its other answers are named on the card (`restOf`). `taskStage` works a stage
out in the domain and `stageSql` in `models/task-stage.server.ts` in SQL;
`tests/integration/task-stage.test.ts` compares them for every combination of
up to three claims. A claim that ran out counts for neither. Gold tasks and
test questions are never done, so they have no stage: the board leaves them
out, says how many and links to them.

**The board** is one statement (`boardSql`): per stage the number of tasks and
the five that wait longest, counted from when that wait began (import, claim,
last hand-in, send-back or take-back, escalation). Complete tasks wait for
nothing, so there the latest ones are on top. "Show all" leads to the table
with the stage added to the filters, which finds the same tasks. The board is
read-only, since a task moves by being worked on.

Measured on 40,000 tasks with 1.4 KB of text and 73,000 answers, of which
20,000 tasks are open, median of seven runs:

| What                                | Time        |
| ----------------------------------- | ----------- |
| Board without a filter              | 138 ms      |
| The same with the rows of its cards | 143 ms      |
| Board of one batch or one annotator | 20 to 35 ms |
| Page of the table by stage          | 1 to 57 ms  |
| Count of the table by stage         | 1 to 67 ms  |

Without `SET LOCAL jit = off` the first one took 327 ms: PostgreSQL spent 195
of them on compiling the statement. The answers are looked at for open tasks
only, through `Assignment(taskId, status)`; there is no index for the board.

**The gallery** is offered where `pictureFields` (`domain/task-picture.ts`)
names a field: image classification, boxes, and forms that show a picture. On
a card without a picture there is nothing the table does not say in less
room, so the other kinds do not have it. A card shows the first picture of
the row, and for box tasks the boxes of the result (the consensus, never the
expected answer of a gold task). They are drawn in the pixels stored with the
answer, so nothing has to be measured. The browser loads the pictures from
where they are, as on the labeling page and with the same headers, 24 on a
page and only near the screen. The frame has fixed proportions, so nothing
moves when a picture arrives, and says so when it does not load. Only http,
https and paths on this site are used, as at import. Picking tasks is the
table's own code (`useRowPicks`), and so are the actions.

## Quality

- **Gold tasks** are mixed into the queue and scored against the known answer.
- **Agreement**: Cohen's kappa per pair of annotators and Fleiss' kappa across
  the project for categorical answers (labels, preferences); span and box F1
  for entities and bounding boxes.
- **Qualification**: a project can require a passed test before claiming work.
- **Quality audits** measure what came out of all that: see the next section.

## Results by model

`Project.modelColumns` (`{ a, b }`, or null) names the columns of a row that
say which model wrote each side of a comparison. Everything about the names is
in `domain/model-columns.ts`, the statistics are in `domain/model-results.ts`
([quality](quality.md#results-by-model) explains them), and
`model-results.server.ts` reads the answers in two statements.

- **Nobody who judges sees the columns.** Someone who knows which model wrote an
  answer judges the model. `withoutModels(project, data)` takes them out of a
  row before it leaves a loader: on the work page, the revise page, the
  qualification test, the review page, a dispute, a quality audit and the task
  page of a task in adjudication. That holds for managers too: on those pages
  they judge or label.
- **Reviewers see them nowhere.** On the task page they get the row without
  them, and in the task table `viewWithoutModels` drops them as columns and as
  conditions, also from the views a manager shared: a condition says what a row
  holds by which rows it finds.
- **Managers** see them on the task page, in the task table, in exports and on
  the results page, which needs `exportLabels`.
- **Comments.** A thread can point at a field and quotes its value, so
  `openThread` reads the row without the columns. A thread that was opened on
  one before the project named it is shown as one on the whole task.
- **Language models** are not sent the columns either: a suggestion is shown to
  annotators and could name the model.
- **The task page never shows one.** `setModelColumns` refuses a column the
  schema shows and `updateProject` refuses a schema that shows one of the
  columns, both under the lock of the project row.
- **A new page that shows a row** has to call `withoutModels`. The test "who
  learns which model wrote what" runs the loader of every route as an
  annotator and as a reviewer and looks for the names, so a page that forgets
  it fails there.
- **Speed.** The fit works on counts per pair, and the draws on tasks grouped
  by outcome. The page is worked out on every request and nothing is stored.

## Comparing a model with the labels

A `ModelRun` is the answers of one model to tasks of a project, compared with
their results. [Quality](quality.md#model-runs) explains the numbers.

- **Where.** What is compared per kind, the counting and the words are in
  `domain/model-runs.ts`, reading a file in `domain/model-run-file.ts`, the
  tasks behind a number in `domain/model-run-slices.ts`. The database side is
  `models/model-runs.server.ts` and, for the conditions,
  `models/model-run-query.server.ts`.
- **Reading.** The request refuses a file that is wrong as a whole, keeps it in
  `ModelRunFile` and adds the job `model-run`. The job goes through the lines
  500 at a time: each finds its task, passes `parsePrediction` and is stored as
  a `ModelAnswer`, or is counted with its reason. An attempt that starts again
  removes what the one before it stored. The file is deleted when it was read; a run
  that failed keeps it, to be tried again.
- **One result.** It is the one the label formats of an export take: the
  consensus, or else the only accepted answer. For a version it is the row the
  version points at.
- **Comparing.** The score and the cells ("the result says bug, the model says
  praise") are stored with each answer, so a number, the list behind it and an
  action on that list are one query. `ModelAnswer.seen` stands for the result,
  the schema and the accepted answers it was made with. `catchUp` compares
  again what has another one by now. Every page about a run calls it first, for
  3,000 answers at most; the job does the rest and the page says so. Finding
  out that nothing changed took 2.4 s for a run of 50,000 answers on a busy
  machine (a load of about 80 on 20 cores), adding its numbers up 0.2 s. The
  list of runs therefore looks up the newest runs only, up to 100,000 answers.
- **Slices.** The task table has a filter `run` with a run and a slice, such as
  `["cm…",["cell","label","bug","praise"]]`. That is how the tasks behind a
  number are moved, exported or made gold with the actions that exist.
- **Nobody who labels or judges learns of it.** The pages need `exportLabels`,
  uploading and deleting `manageProjects`. Reviewers are left out on purpose:
  whoever knows what the model said does not judge the answer alone.
  `viewWithoutModels` takes the filter `run` out of addresses and shared views
  for them, since the tasks it finds tell the answer. A test reads the source
  and fails when any other file reads `ModelAnswer`, and the walk of "who learns
  which model wrote what" looks for a run on every page. Nothing writes a
  model's answer into `Task.suggestion`, and nothing sends it to a language
  model.
- **Deleting.** A deleted task takes the model's answers to it along, and the
  page says how many went. A run whose batch is deleted stays with the name of
  the batch. A run about a deleted version keeps its numbers, and no longer
  shows the results behind them. A deleted run is gone with its answers.
- **Limits.** 20 MB and 50,000 answers per file, 50 runs per project, 200
  lines listed with their reason (all are counted), four runs side by side.

## Quality audits

An audit draws a random sample of accepted work and has people who had no
hand in it say how much of it is right. It measures and changes nothing.

**Two things called audit.** The audit trail (`Activity`, `/audit`, "Audit"
in the main menu) is the record of who changed what. A quality audit is a
sample of work. In code, tables, trail actions and the project's tab the
second one is always "quality audit" (`QualityAudit`, `quality-audits.server.ts`,
`quality_audit.*`); only its addresses (`/projects/:id/audits`) and the text on
its own pages say "audit" for short.

- **The pool** (`poolSql` in `app/models/quality-audits.server.ts`) is accepted
  work on ordinary tasks: `APPROVED`, `FIXED` or `NOT_REQUIRED`. Gold and
  qualification tasks have a known answer and are scored against it. Work
  with an open dispute is left out, since someone is about to decide on it.
  The filters are a batch, the annotator, the reviewer whose standing decision
  accepted the work, and the days it became payable, in UTC. An item is a
  submission, not the merged result of a task.
- **The draw** (`drawSample` in `app/domain/quality-audit.ts`) is a pure
  function of the pool's ids, sorted, the size and the seed. The server makes
  the seed; nobody can choose one, or draw again until they like the
  sample: an audit cannot be redrawn, reopened or removed, and every one made
  is in the trail with its seed. The size of the pool is stored, since it can
  change. A unit test pins one draw, so a stored seed keeps its meaning. The
  pool is not stored, so a draw can only be repeated while the work is as it was.
- **A copy from the draw.** An item keeps the final answer, the review status
  and the reviewer as they were, and the audit keeps the project's schema. The
  draw reads one snapshot (repeatable read), so the copies agree with the pool.
- **When the work changes afterwards**, by a dispute, a take-back or a
  revision, the audit stays about the drawn answer and its result stays what it
  was. The item says what changed (`changesSinceDraw`) and the timeline marks
  what came after the draw. Being in an audit holds nobody up: it does
  not block a dispute, a take-back or an edit.
- **The timeline** (`domain/quality-audit-timeline.ts`) is made from the rows
  there are: the claim, the submission, reviews and spot checks, disputes, the
  adjudication, a take-back and the draw. Every answer that is still stored can
  be looked at. Only the last version of a submission is stored, and the
  timeline says so where an earlier one is missing.
- **Who audits.** Admins and project managers, and the reviewers they ask.
  Nobody audits work they had a hand in (`handsOn`, the one place for the
  rule): they answered the task or corrected an answer to it, reviewed or
  spot checked the submission, settled a dispute on it or adjudicated the task.
  It is read when a page opens and again in the transaction that saves. The
  results rate the reviewers, so reviewers who were asked see the items and
  their own findings, not the results or what others found.
- **When nobody there may take an item**, the page tells the manager how many
  such items there are and how many each other reviewer could take. They ask
  someone, or close the audit without those items.
- **What is recorded** is right or wrong, findings (a category, a severity and
  a note) and a note on the whole. Wrong needs a finding; right allows minor
  ones only. The categories are the project's list
  ([What was wrong](#what-was-wrong)), stored by key. The audit keeps a copy of
  the list from the draw (`QualityAudit.categories`), so a later edit changes
  neither its choices nor how its findings read. Audits from before projects
  had lists have no copy and read the standard one, which is why the keys and
  words of `ERROR_CATEGORIES` must stay as they are. An audit of a project
  with an empty list uses the standard one too, since wrong needs a finding.
  The timeline shows a review's feedback without its categories: those follow
  the project's list, and a closed audit must not.
- **Two people at once.** Each auditor starts at a place of their own in the
  list and goes round to the next open item. A save names the revision its
  form started from and an item that is nobody's or their own: the first one
  stays, the second is told and still sees what they wrote. Saves and changes to the
  auditors take the audit's row `FOR SHARE` and check that it is open;
  closing takes it `FOR NO KEY UPDATE`, so it waits for the saves under way and
  none gets in after it. That row is the only lock an audit takes.
  The form that makes an audit has a key that is unique in the project, so a
  form posted twice makes one audit.
- **The numbers** are explained in [quality](quality.md#quality-audits).
- **The trail** has who made and closed an audit, who was asked and who
  downloaded the CSV. Single findings are not in it: the items hold them, with
  the auditor and the time.

## Signs of careless work

Gold tasks catch wrong answers. They miss somebody who always presses 1 on
tasks without a known answer, or two accounts that hand in the same thing. A
daily job looks for that. The code: `domain/sign-statistics.ts` (what is odd;
pure), `domain/work-signs.ts` (what each labeling kind brings, and the words),
`models/work-signs.server.ts` (reading, the job, what managers do) and
`components/work-signs.tsx`. What each sign means is in
[quality](quality.md#signs-of-careless-work).

- **False alarms are the danger**, since people are judged by this. When in
  doubt there is no sign, and careless work that cannot be told from honest work
  is missed. The unit tests make up teams of honest and careless people
  (`tests/unit/made-up-people.ts`) and count who is found.
- **Against others, on comparable work.** On the same tasks when a person shares
  at least 40 with others, otherwise on blocks of 25 tasks next to theirs in the
  same batch. A batch with another mix, a batch for one team or a file sorted
  by label is then no difference. With fewer than two others there is no sign.
- **Three hurdles.** The difference has to be larger than honest people differ
  (`MARGIN`: 15 points for labels and rows, 30 for pace and pairs, 10 more when
  compared with tasks nearby). It has to be there on enough tasks (`MIN_TASKS`).
  And the chance of it, by Chernoff's bound and with the others counted as a
  sample too, has to be under `FALSE_ALARMS` (0.001) divided by the number of
  comparisons made in the project that day. A sign that is open stays while
  it is under 0.001 undivided, so that it does not come and go.
- **What takes a sign back.** Somebody who gives a label a lot, but not where
  the known answer is another one; who takes one label for another and gets the
  rest right; who is fast and right on known answers; who stands apart from
  some of the others only.
- **Pairs** are compared by wrong answers, never by equal ones: two people who
  are both right agree all the time. Wrong is measured against the gold answer,
  the adjudicated answer, a reviewer's correction or the result of the task.
  What is expected is how often others gave that same wrong answer to that task,
  so a task that misleads everybody links nobody. Tasks with a suggestion are left
  out: two people who both kept a wrong one did not copy.
- **The job.** `work-signs-day` adds one `work-signs` job per active project and
  day. It reads the last 400 tasks of each person from the last 90 days, 250
  tasks at a time; texts are measured in the database and stay there. The
  comparison hands the event loop back every few milliseconds. On the fixture of
  20,000 tasks and 20 people the whole job took about 1.5 seconds on a busy
  machine, for 8,000 answers.
- **What is kept** is the sign: the numbers of its sentence and the ids of the
  tasks behind it. Nobody else's numbers are written down, and there is no score
  or profile of a person. An open sign gets today's numbers each day and is
  removed when it holds no longer or the person has left. A decided one is
  removed after 180 days; the trail keeps the decision.
- **Nothing happens by itself.** No pay is held, nobody is taken off, nobody gets
  a notice. "Have all further work reviewed" sets `AnnotatorHold.reviewAllAt`
  (see "Automations", where it is ended too), for both people of a pair.
  Work that was handed in, its reviews and its pay stay as they are.
- **Put aside means aside.** `WorkSign.until` is the claim of the newest work that
  was looked at. After a decision, either one, work up to there counts for no
  further sign of that sort, and a new sign needs at least as much new work as
  the old one had. Labels and rows are one sort. A revision does not make work new.
- **Who sees them.** Admins and project managers. Annotators never do, and no page
  or message tells them that there are signs. Reviewers do not either: somebody
  who knows of a sign reviews by it, and their decisions are what the manager
  needs to judge it. Nobody is shown a sign about themselves, a manager who
  labels included, and deciding one is "not found" for them; the trail, which
  managers read, does name it once somebody has decided.
- **Reviewers' own decisions** are not looked at. Spot checks and quality audits
  are for that.

## Keeping an eye on things

- The dashboard shows managers a **needs attention** list: submissions waiting
  for review for more than a day, annotators whose gold accuracy is below
  80% after at least three gold tasks, batches the people they are for
  cannot finish (see "Who a batch is for"), and people whose work has a sign to
  look at (see "Signs of careless work").
- Every project has an **activity** tab, and admins have `/audit` for the
  whole organisation. See "Audit trail" below.
- Sign-in attempts are rate limited per email (ten failures per fifteen
  minutes). See "Rate limits".

## Log, metrics and the page about the server

How to use them is in [monitoring](monitoring.md). How they are made:

- **One place prints.** `lib/log.server.ts` writes every line, and a lint rule
  forbids `console` in the rest of `app/`. Callers pass fixed sentences and
  values the code made up (an id of a job, a kind). `errorFields` in
  `domain/log.ts` decides what is kept of an error: class, code, model and the
  frames of the stack. The message is dropped, also from the head of the stack,
  which repeats it. A class of ours whose messages are fixed sentences extends
  `PlainError`, and then they are kept as `reason`.
- **The id** is made in `lib/request-log.server.ts`, the first thing
  `docker/server.mjs` runs after the static files. An `AsyncLocalStorage` holds
  it while the request is answered, so whatever logs has it without being
  passed it; a job has its own in the same way.
- **On the error page** the id comes from a `meta` tag when the server sent the
  page. After a link inside the app there is only the data, the router keeps
  nothing of the answer but a plain "Unexpected Server Error", and
  `components/request-id.tsx` reads the header as the answer comes in.
- **The pattern of a route** comes from a tree made once from the routes of the
  build (`domain/route-patterns.ts`). React Router's `matchRoutes` ranks all
  routes at every call, about a millisecond with ours. A unit test compares the
  two for every route. An address that cannot be decoded is refused before the
  router gets it, because the router prints it.
- **The text for Prometheus** is written by `domain/metrics.ts`, about a hundred
  lines. `prom-client` would do it too, with a registry and numbers about Node
  of its own; what is needed here is small, and every label being a value out
  of a list in the code is easier to hold to without it.
- **The pool** of connections is read from `pg_stat_activity`. Prisma had its own
  numbers for it, which are deprecated and gone in its next version.
- **Whose numbers.** `/metrics` is about the installation and asks for a token of
  its own. `/server` is for an admin of one organisation: jobs, webhooks, mail
  and calls to the language model are filtered by it in the queries
  (`models/server-status.server.ts`), and what is about the whole server
  (backups, whether jobs are done, how fast pages are) is said without a number
  that tells how much others do.
- **Indexes.** The migration `job_indexes` adds three with only the open and the
  failed rows. Prisma's schema cannot say that, so they are only there.
- `tests/integration/request-log.test.ts` runs the app behind its web server and
  calls every route with marked values, good ones and ones that break, then
  looks for the marks in everything that was printed and in `/metrics`.

## Progress and forecast

`/projects/:id/progress` is for reviewers and managers. The numbers come from
`app/models/forecast.server.ts`, counted in SQL, with days in UTC. On a
project with 40,000 tasks and 72,000 submissions the loader takes about a
tenth of a second.

- **The unit is an answer**, not a task: a task needs its overlap plus its
  extra slots in accepted answers. Gold tasks and test questions are not part
  of what has to get done; gold tasks are paid, so they are in the cost.
- **The forecast** is `forecast` in `app/domain/forecast.ts`, a pure function
  of the daily counts and what is left. There are two stages, handing in and
  accepting, each with its own pace, and the later one decides. The pace is
  from the last 14 full days. The first date keeps up the best seven days in
  a row, the last date the slowest seven, each with 10% of room (25% while
  there are less than two weeks), so even a steady project gets a range.

| What                    | How the forecast treats it                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| A day without work      | counts as a day with nothing done; seven of them in a row leave no last date, the last seven no forecast     |
| Weekends                | every seven days hold one; weekdays without work in both weeks are days off, and no date falls on one        |
| A pause                 | days the project was not running from start to end (audit trail) are left out; it looks back at most 28 days |
| Before the first answer | not looked at                                                                                                |
| Today                   | not in the pace, since it is not over                                                                        |
| Extra annotators        | those that tasks have are in what is left; the last date adds more, as often as tasks needed them so far     |
| Work sent back          | still to be accepted; handed in again, it counts on that day and no longer on the first                      |
| Tasks in adjudication   | shown, not forecast: they wait for one person's decision                                                     |
| Too little to go on     | under 7 full days, 3 days with work or 10 answers in a stage; paused, draft or archived; over two years away |

- **Its limits.** A queue that ran empty for a while looks like days without
  work, and a task that everybody has skipped is still in what is left.
- **The cost so far** is `projectCost` in `app/models/payouts.server.ts`: the
  rows of the pay report for all time, added up per block by the database and
  priced by the same `computePayouts`. An hourly project closed month by month
  can differ from it by a cent per block and month, as each is rounded alone.
  The pay for its reviews and for practice and the pay lines that name the
  project are added (`projectsExtras` in `app/models/pay-report.server.ts`) and
  shown apart. The budget is compared with all of it.
- **The cost to finish** (`app/domain/cost-forecast.ts`) is an estimate and
  the page says so. The low end pays for the answers still needed at the
  project's rate of today, plus what is handed in at its frozen rates. The
  high end adds the extra annotators to expect and gold tasks at their share
  of the last four weeks. An hourly project takes the time per answer from
  the same days as the forecast. Where reviews are paid, the decisions to come
  are added at today's rate: the low end goes by the shares the settings ask
  for, the high end by the decisions per accepted answer of the last four
  weeks when that is more. Pay lines are not forecast.
- **Who sees what.** Money and the budget need `viewPayouts` and are not even
  loaded for a reviewer, who sees the work, the range and the due date.
- **Due date and budget** (`Project.dueDate`, `budgetCents`) have a form of
  their own on the settings page and are not copied to a duplicate. They stop
  nothing. The daily `forecast` job compares them with the forecast of every
  active or paused project. A limit is passed when more than half of the
  range is beyond it, or when it has been passed already. Then
  `dueNoticeAt` or `budgetNoticeAt` is set, by a write that expects it empty
  and the limit unchanged, in the transaction that writes the notices, so no
  second run tells anybody again. It is emptied when the whole range is
  inside again or the limit is changed. In between nothing happens, so a
  range that wavers around the limit is one crossing. The budget notice names
  no amount.

### All projects in one table

`/projects/numbers` has a row for every project, and what the organisation did
by month. `app/models/all-projects.server.ts` puts it together.

- **The same function as the project's own page.** `projectForecasts`,
  `projectsMoney`, `projectAgreements` and `projectGold` take a list of
  projects and ask the database once for all of them; the Progress and the
  Quality tab hand over a list of one. A number that is added here is added
  the same way, and `tests/integration/all-projects.test.ts` compares every
  row with the pages of its project over all demo projects.
- **Kappa for many projects** cannot read every answer. The database counts
  how many tasks have the same set of answers, which leaves a few rows per
  project, and `fleissKappa` takes each with its count. Which field of an
  answer it compares is `categoricalField`; a new kind needs its case there
  next to the one in `categoricalValue`. The Quality tab has read the answers
  for its pairs of people and hands them to the same function. The test holds
  the SQL against `finalAnswer` and against that tab.
- **Nothing is kept.** With 50 projects, one of 20,000 tasks and 49 of 400
  (74,000 assignments in all), the numbers took 0.3 to 0.5 seconds on a busy
  machine and the months 0.1; with 40,000 tasks in the large one 0.55 to 1.0
  and 0.15. So there is no
  nightly table of finished days, and work that is sent back or corrected
  later is right on the page at once. A project the filter leaves out is not
  worked out.
- **Sums** are only of what can be added: tasks, answers, reviews that wait,
  money. A budget only when every project of the group has one. Agreement, gold
  accuracy and ends stay empty.
- **Months** are in UTC. A task counts when it was completed here, an answer in
  the month it was last handed in, time with gold tasks, and people when they
  handed something in or decided on a review. The cost is what became payable,
  as `/payouts` has it for that month, without what a run carried over, which
  is in an earlier month already.
- **Who sees it.** Admins and project managers, who both see every project of
  the organisation (`visibleProjectsWhere`). Money needs `viewPayouts` too;
  without it it is not loaded and not in the CSV.
- **The client and the labels** (`Project.clientName`, `ownLabels`) are words
  to sort by. They give nobody access; clients who look on are
  `ProjectClient`. A duplicate takes them along, a template does not. Chosen
  columns are in `Membership.numbersColumns`, empty for all.

## Rate limits

`RateLimiter` in `app/lib/rate-limit.server.ts` counts in PostgreSQL, so
every app process shares one count and a restart does not clear a lockout.
There are fifteen: `login` (ten wrong passwords per email and client address
per fifteen minutes), `login-email` (wrong passwords per email from
anywhere), `two-step` (five wrong codes per account and client address per
fifteen minutes), `two-step-account` (twenty wrong codes per account per
hour), `api` (120 requests a minute per token), `comment` (thirty comments
and edits per person per ten minutes), and `forgot`, `forgot-address`,
`forgot-email` and `invite` (see "Mail"), `setup` (see "The first
organisation"), and `demo-start`, `demo-minute` and `demo-life` (see "The
public demo").

- **Sign-in** reserves a try per email and client address before the
  password is checked, in the one `hit` statement, so a burst of parallel
  requests gets no more tries than one at a time, and a right password
  gives its try back (`giveBack`). The eleventh try of an email and address
  in fifteen minutes is refused, and the right password from another address
  always signs in, so someone hammering an email from one place does not
  lock its owner out. Past thirty wrong passwords for an email from
  anywhere, every address gets three tries instead of ten. The lockout is
  recorded once, by the first refused try. An email longer than 254
  characters is refused before any lookup.
- **The client address** (`lib/client-address.server.ts`) is the socket's
  peer, which `docker/server.mjs` (the production server, in place of
  `react-router-serve`, with the same static files and log) puts in the load
  context as `clientAddress`. With `TRUST_PROXY=true` it is the last
  `X-Forwarded-For` entry instead; without it no header is believed. The same
  setting makes `X-Forwarded-Proto` the scheme of `request.url`, which
  `requireSameOrigin` compares the calls of the pages with. Behind a
  proxy without `TRUST_PROXY` every client has the proxy's address, so one
  attacker can lock the owner out for fifteen minutes. Where there is no
  peer (the development server, tests) the address is `unknown` and the
  limits apply to everyone together; nothing is ever unlimited. The same
  setting makes the server believe `X-Forwarded-Proto`, so that a request that
  came by https has an https address and `requireSameOrigin` knows its page.

- **One row per key** in `RateLimitHit`. The key is the SHA-256 of the
  limiter's name and the full key, so a long or odd key cannot make the
  statement fail; `name` and `subject` (the SHA-256 of the key without its
  address) let an operator clear one email's rows (README, Troubleshooting). An attempt is one statement, `INSERT ... ON
CONFLICT (key) DO UPDATE`, that adds one to the count, or starts the row
  over when its window is past, and returns the count. A window starts with
  the first attempt of a key, as the memory limiter did, so a burst is not
  split by a clock boundary.
- **`justLocked` once.** The row puts concurrent attempts in line, so
  exactly one of them sees `limit + 1`, and a lockout is recorded once.
- **UNLOGGED.** The table is created `UNLOGGED` in its migration (Prisma's
  schema cannot say so): the API writes a row on every request, and this
  keeps those writes out of the write-ahead log. A crash empties the table,
  which only ends lockouts early. A dump still holds its rows.
- **Pruning.** Every thousandth attempt in a process removes the rows whose
  window is past, without waiting for it: a failed clean-up is logged and
  never fails the attempt. A key that comes back starts a new row.
- Dates go through `utc()`, as in every raw query.

## Two-step sign-in

An authenticator app's six-digit code after the password (TOTP, RFC 6238:
HMAC-SHA1, 30-second steps), in `app/domain/totp.ts`, which is tested
against the RFC's vectors. The rest is `app/models/two-step.server.ts`.

- **Setup** on the account page: a new 160-bit secret is kept as
  `User.totpPending` and shown as text and as a QR code of its `otpauth://`
  address, drawn on the server by the `qrcode` package (nothing is sent
  anywhere). It turns on once a code from it is right. Then ten recovery
  codes are made and shown once; only their SHA-256 is kept
  (`RecoveryCode`). Turning it on ends every other session (item 20), and
  this tab gets a new cookie.
- **The secret at rest.** It has to be read back, so it is encrypted, not
  hashed: AES-256-GCM in `lib/secret-box.server.ts` under a key made from
  `TOTP_KEY`, its own variable so that rotating `SESSION_SECRET` does not
  break every second step. Production asks for it only when someone sets up
  or uses the feature, and refuses a sample value (anything with
  `change-me`); the compose file has no default for it. A changed key makes the secrets unreadable; the
  second page says so and an admin resets the people concerned.
- **Signing in.** After the right password the cookie holds only
  `pending` (who, the organisation, the session version and the time, for
  ten minutes), which `getCurrentUser` does not read, and the browser goes to
  `/login/two-step`. A right code there makes the session; a password change
  or "sign out everywhere" in between sends it back to the password page.
  The sign-in is recorded only then, with `twoStep: code` or `recovery`.
- **A code works once.** `totpLastStep` holds the time step of the last
  code taken, and one conditional update moves it forward only, so the same
  code cannot be taken twice, not even by two requests at once. One step of
  clock drift is allowed either way. A recovery code is marked used the same
  way.
- **Wrong codes** are limited to five per fifteen minutes per account and
  client address (`twoStepLimiter`), so someone who has the password and
  guesses from elsewhere does not lock the owner out of their own browser.
  The first refused attempt is recorded (`auth.two_step_locked`). The
  address is the one the sign-in limits use (see "Rate limits"). On top of
  that, twenty
  wrong codes per account per hour from anywhere are refused
  (`twoStepAccountLimiter`), so many addresses, or a faked header, do not
  allow guessing either. That cap can hold the owner off too, which is
  acceptable here: only someone who knows the password reaches this step.
  The compose file publishes the app on 127.0.0.1 only, so nothing but a
  proxy on the same machine can send it `X-Forwarded-For`.
- **The organisation rule** (`Organization.twoStepRequired`, on People)
  asks it of admins and project managers. `getCurrentUser` reads the rule and
  whether the person has it in the query it already makes; `requireUser`
  sends those who have not set it up to `/account` until they do. An admin
  can only turn the rule on with their own second step on. API tokens are
  covered too: a member the rule asks it of cannot make a token until they
  have a second step, and `requireApiUser` answers 403 for the tokens of
  such a member, also ones made before the rule or a reset, until they set
  it up.
- **The password** is asked for when turning it on and when turning it off,
  as for a password change.
- **Reset** on People clears a person's secret and recovery codes, for every
  organisation they are in, and ends all their sessions
  (`person.two_step_reset`). Someone who lost their phone should change
  their password before asking for a reset, in case it is known too. One's own can be turned off on
  the account page with a code, unless the rule asks it of the role.
- **Not here**: passkeys (WebAuthn), and making new recovery codes without
  a reset.

## Sessions

The session is a signed cookie (`app/lib/session.server.ts`) that lives for
14 days. The server keeps no list of them. What it keeps is one number per
account, `User.sessionVersion`, and every cookie carries the number it was
made with (`v`). `getCurrentUser` reads the number in the query that already
reads the membership, so this costs no extra query, and a cookie with another
number is no session: pages redirect to the sign-in page as for a cookie that
expired.

- **The number goes up** when an admin sets someone's password, when a person
  changes their own or sets one with a link from a mail, with "Sign out everywhere" on the account page and with
  "End sessions" for a person on People. Every cookie made before stops
  counting at the next request, in every browser.
- **The tab that changed its own password** gets a new cookie with the new
  number in the same response, so it stays signed in. "Sign out everywhere"
  signs this browser out too.
- **Cookies from before** the column existed have no `v`. It is read as 0,
  the default of the column, so the upgrade signed nobody out.
- **Open work pages.** The next draft save of a page whose session ended gets
  the redirect to the sign-in page, which the page reads as "Draft not saved",
  as after a sign-out in another tab.
- **API tokens are not sessions.** A password change or ending sessions leaves
  them working, because a script that stops without a word is its own problem.
  The account page names the person's tokens that still work next to the
  button and in the message after a password change, with Revoke below. On
  People the admin sees them after "End sessions" or a new password, with a
  Revoke button each (`revokeApiTokenOf`, recorded with whose token it was).
- **Audit.** "Sign out everywhere" and "End sessions" are both
  `person.sessions_ended`; `detail.own` tells them apart. A password change
  keeps its own entry and adds none.
- **One number per account, not per organisation.** Someone who is in more
  than one organisation is signed out of all of them when an admin of one
  ends their sessions or sets their password. That fails safe after a
  takeover, and the People page says so before "End sessions".
- **Removing a person** ends their sessions too (the number goes up) and
  revokes their API tokens for that organisation, so adding them again does
  not bring an old cookie or token back. A role change is read on every
  request and needs nothing.
- **Not here**: a list of sessions with device and time. That needs a table of
  sessions and a write on every sign-in, which a version number does not.

## The first organisation

While the database has no organisation, nobody can sign in. `/login` and
`/forgot-password` then send everyone on to `/setup`, and every other page sends
whoever is not signed in to `/login`, so the pages themselves ask nothing extra.
`/setup` makes the organisation and its admin
(`models/setup.server.ts`, `createFirstOrganization`) and signs them in. Once
there is an organisation its loader and its action answer 404, and with
`PUBLIC_DEMO=true` they always do.

- **The code.** The web server writes a line with a code to its log when it
  starts without an organisation, and the form asks for it. `setupCode` works
  it out from `SESSION_SECRET` (an HMAC, twelve characters, about 59 bits). All
  processes and every restart have the same secret, or sessions would not work
  either, so they all show the same code and there is nothing to store or to
  agree on. A random code with its hash in the database was the other way: a
  restart cannot show a code again of which it only has the hash, and with a
  new one per process the line in the log of the first would be wrong. The
  price: the code of an installation is always the same. It is of use only
  while there is no organisation, so an old log opens nothing.
- **Where it never is**: in a response, in an address, in the database, in the
  audit trail. A refused form does not send the typed code back.
- **Guessing.** The comparison takes the same time however much is right, and
  ten wrong codes per client address in fifteen minutes lock that address
  (`setupLimiter`). As at the sign-in, a try is counted before the code is
  looked at and a right one is given back. Nothing counts over all addresses,
  or a stranger could keep the owner out.
- **Two at once.** The transaction takes an advisory lock and then looks for an
  organisation again. The second form finds that of the first and gets the
  404, which this page shows as "The portal is set up already" with a link to
  the sign-in. Whoever opens the page or sends the form later sees the same.
- **An account that is there already** with that email (its organisation was
  deleted in the database) is not taken over; the form asks for another one.
- **The database is not there at the start**: then there is no line in the log,
  but an error. Opening `/setup` later writes it.
- `createOrganization(tx, ...)` in `models/organizations.server.ts` makes an
  organisation with an admin in any transaction. Whether it may is up to the
  caller.
- **The demo data** goes only into a database without an organisation
  (`prisma/seed.ts`): its accounts have a published password.

The first steps on the dashboard (`models/start-list.server.ts`) are there while
`Organization.startList` is set, which only `/setup` does, so organisations from
before it, and the demo, never see them. Each step is ticked by what is there:
a second person, a project, a batch. Nothing is kept about the steps, so one
whose project was deleted is open again. Any admin puts the list away for all of
them and for good; that is in the audit trail.

## Access for clients

A client is the customer a project is done for. The role `CLIENT` starts with
nothing allowed, and everything a client gets is on pages of their own. The
rules are in `app/domain/client-access.ts`, the data access in
`app/models/client-*.server.ts`, the pages in `app/routes/client-*.tsx`.

**Refused by default.** `requireUser(request)` answers a client with 403. A
page lets them in only with `requireUser(request, { clients: true })`, and the
API has no such way in. `requireProject` finds no project for them, since they
are on a project through `ProjectClient` and never through `ProjectMember`; so
no list, count or notice about the people on a project can hold one either.
`requireClientProject` is the only way to a project: added to it, in the same
organisation, and the project active or paused. Everything else is 404.

`tests/integration/client-walk.test.ts` keeps it that way. It builds its list
from `app/routes.ts` and calls every loader and every action as a client, with
every `intent` it finds in the source. Whatever is not refused has to be in the
`OPEN` list there, with a reason, and nothing in the database may have changed.
**A new page needs nothing to be closed to clients; a page that lets them in
fails the test until it is on the list.** Another test there looks through what
the open pages send for names, addresses, gold tasks and pay.

**What goes out** is picked field by field (`client-view.server.ts`), because
whatever a loader returns can be read in the page's source. Left out are:

- gold and qualification tasks, in every list, count and file (`CLIENT_TASKS`),
  and with them task numbers, where a gold task would be a gap. A gold task
  answers like one that does not exist. One thing stays visible: when rows of
  the client's own file are turned into gold tasks they are missing from what
  the client sees, and a client who compares notices that. A copy ("Use
  ticked as gold") leaves the original where it is.
- names and ids. Whoever labeled is "Annotator 1", other staff "Reviewer 1"
  (`clientNames`). A number is given when it is first needed, in an order that
  says nothing, stays for the life of the project and goes to nobody else.
  Clients read each other's names. Annotators read "The client" in a thread;
  reviewers and managers read the name.
- times of single tasks, review decisions, scores, pay, holds on people and
  proposals about them.

Text that people wrote goes through `withoutNames`: full names and addresses of
the staff, and the first names of those who take part, become what the client
calls them, or "someone". A nickname or a misspelt name stays, which the
manager is told before opening a thread. The names of projects and batches are
shown as they are; the project's description and an audit's name are not.

**Batches.** A client can decide on a batch once all its ordinary tasks are
complete. A decision is a `ClientVerdict` with a round number; the one that
stands is `Batch.clientDecision`. The form posts the round it was drawn for, so
the second of two people, or a form posted twice, gets 409. Marks on single
tasks are seen by clients only, until the batch is sent back with them, and a
batch with marks cannot be accepted.

**What was sent back is about the result, not about anybody's work.** A client
sees the result of a task, which can come from three people and a reviewer, and
decides long after the work was accepted and maybe paid. So a send-back opens no
submission again: review status, payable date, rate and pay run stay, and the
annotators are told nothing and asked nothing. The tasks wait in a list of
their own on the review queue. A reviewer keeps the result or gives the task
another one, and answers the client in both cases. The new result is stored
like one from adjudication, so later reviews and disputes leave it alone, and
the task stays complete. When the last one is settled the batch is the client's
to decide on again, and they are told. A manager can keep all that is left with
one answer.

Who may settle one (`settleRefusal`): never someone with a submission on the
task. With review stages it goes to the last stage, where the work was
accepted: its people or a manager, and nobody who decided on it in another
stage. Whoever accepted it in the last stage may look again, as when work
comes back to a stage. Nothing is reserved; the second of two answers gets 409.

**An accepted batch is not locked.** A dispute settled in favour of an
annotator, a correction or an adjudication can still change a result: these are
other people's rights, and a client's signature must not decide about their
pay. But it is said. `taskChanged` calls `resultChanged`, which keeps a
`ClientChange` with what had been accepted; the batch then reads "Accepted,
changed since" for both sides, the task shows both results, and the first
change tells the clients and the managers. A result that comes back to what was
accepted takes the note away. The client can accept the batch as it is now or
send it back. Refused is only moving tasks into or out of a batch with a
decision, since that would change what was decided on.

**Locks.** A decision takes the batch's row `FOR NO KEY UPDATE` and no task.
A change of a result has the task's row already and then takes the batch's
`FOR SHARE`, and settling takes the task and then the batch, so the order is
always the same. `resultChanged` takes no lock in a project without clients
and without decisions.

**Opened by a manager, one by one:** the result of a closed audit that is not
about one person, the downloads (`Project.clientsMayExport`), and a comment
thread, as a whole, with everything written in it before; not a thread on a gold
task or on the manager's own work. Clients answer in it and cannot start one.

**Changing the role.** Someone who has labeled or reviewed in the organisation
cannot become a client: they know names and gold tasks. For anyone else the
change takes them off projects, teams and batches and revokes their tokens,
and notifications of the earlier role are no longer shown. A client who gets
another role is taken off their projects as a client.

## Notifications

People are told about their work inside the app: a
`Notification` row (person, organisation, kind, project, link, detail,
created, read) is written in the same transaction as the event, through
`notify` in `app/models/notifications.server.ts`, so a refused or rolled
back change tells nobody, and nobody is told about their own action. The
header shows the unread count for the signed-in organisation, one count on
`(userId, readAt)` per page, and `/notifications` lists them 50 to a page,
unread ones first, with "Show older". Loading the page changes nothing, so a
link from another site or a prefetch cannot mark anything read: once it is
on screen the page posts a mark-as-read (also a "Mark all as read" button),
which covers every unread one up to the newest one shown, so one that came
in after the page loaded stays unread. That post also removes read ones
older than 90 days, so no background job is needed for it. The notices for
changed instructions go to every member of the project, so they are written
after the settings save has committed and do not hold the project row.

| Event                                           | Who is told                                  |
| ----------------------------------------------- | -------------------------------------------- |
| Work sent back or fixed (`recordReview`)        | the annotator                                |
| A dispute opened                                | the organisation's admins and managers       |
| A dispute settled                               | the annotator and the reviewer who decided   |
| A gold rescore changed a score (`applyRescore`) | that annotator, only with gold feedback on   |
| A claim released by a manager (`releaseClaim`)  | the annotator                                |
| Changed instructions (settings save)            | the project's members, once per change       |
| The forecast passes the due date or the budget  | the organisation's admins and managers       |
| A reviewer asked to work on a quality audit     | that reviewer                                |
| A webhook turned off after a day of failures    | who made it, or else admins and managers     |
| An automation that tells someone                | whom it names, never annotators              |
| A proposal of an automation                     | the admins and managers, not who it is about |
| An automation that turned itself off            | who made it, or else admins and managers     |
| A scheduled export that failed twice in a row   | the organisation's admins and managers       |
| A pay line that counts, or a minus carried over | the person whose pay it is                   |
| A pay line that waits for a second admin        | the admins who may approve it                |
| A pay line approved or declined                 | the admin who made it                        |
| A changed amount for the second admin           | the other admins                             |
| A comment                                       | see "Comments on tasks"                      |
| A client accepts a batch or sends it back       | the organisation's admins and managers       |
| A batch is finished, or settled after a return  | the clients of the project                   |
| The first result changed in an accepted batch   | the clients, and the admins and managers     |
| A thread opened to clients, or a comment in it  | the clients of the project                   |

A notification holds what its sentence needs (a task number, an outcome,
two scores, who acted), never an answer, feedback, a reason or an amount of
pay. A rescore
says the task was gold, which gold feedback already tells the annotator
after they hand it in; without feedback no notice is written, or it would
mark which tasks were gold. A dispute goes to the managers and not to every
reviewer who could settle it; reviewers see the count on the Disputes tab.
Which of them go out by mail, and with what words, is under "Mail".

## Mail

Off unless `SMTP_URL`, `MAIL_FROM` and `PUBLIC_URL` are all right
(`mailSettings` in `lib/mail.server.ts`, read when needed). Without `SMTP_URL`
no page mentions mail, the two pages of it answer 404 and `notify` does what it
did before. With `SMTP_URL` and one of the others missing it is off too, and
People tells the admins why. What the mails say is `domain/mail.ts`, the links
are `models/mail.server.ts`, the notices `models/mail-notices.server.ts`.

- **What a mail holds.** A mailbox is outside of everything this app controls.
  A mail says that something happened and in which project, and links to it. It
  has no task data, answer, feedback, score, comment, message of an automation,
  no name of who did it and nobody a proposal is about. `NOTICE_MAIL` decides
  this for every kind of notification, with the line the mail has for it, and
  does not compile without an answer for a new kind. `gold.rescored` is `null`:
  it is never mailed, since it says which work was a gold task, and the account
  page does not mention it. The tests put a marked text into every field a
  notification can carry and look for it in the mail.
- **Headers.** Subjects are the constants of `MAIL_SUBJECTS` and are checked
  once more before sending. The recipient is one address that passes
  `isMailAddress` (ASCII, no name, no comment, no second address, no line
  break), given to the client as an object, so it is never parsed. Names people
  typed (organisation, project) are only in the body, on one line, cut at 80
  characters and without `://`, so an organisation cannot be named like a link.
  Mails are plain text.
- **The client** is `nodemailer`, which has no dependencies of its own. SMTP
  with STARTTLS, sign-in and encodings is not something to write again. TLS is
  required unless `SMTP_ALLOW_PLAIN=true`, and certificates are checked. What the
  client reports can hold an address or text of the server, so the job keeps
  words of our own and the code.
- **Links** (`MailToken`). 32 random bytes, of which the database has the
  SHA-256. The job that sends the mail makes the token: a payload with one in it
  would leave it in the `Job` table. A link works once, until `expiresAt` (seven
  days for an invitation, an hour for a forgotten password) and only while
  `User.sessionVersion` is the number it was made under. That number goes up with
  every password change, with signing out everywhere and when a person is
  removed, so all of these end the links that are out without knowing about
  them. Asking for another link does not end the first, or whoever asks in your
  name could keep you out.
- **Using one.** Opening the page changes nothing, because mail scanners open
  links. The post writes the password on the condition that the session version is
  still the one it read, so of two posts one wins. It signs nobody in: it ends
  the session of that browser and leads to the sign-in page, which asks for the
  password and then for the second step. The page is not cached and sends no
  `Referer`, and `docker/server.mjs` keeps the token out of the access log.
- **The same answer for every email.** `/forgot-password` looks nothing up: it
  counts, writes a `mail-reset` job with the address and answers. Only the job
  finds out whether there is an account. The loop is not woken for it, so what
  it does next cannot be measured on the answer. The job removes its own row,
  since it holds an address somebody typed.
- **Limits.** `forgot`: five requests per email and client address per fifteen
  minutes, like the sign-in, and `forgot-address`: thirty per client address
  over all emails. Both answer 429. `forgot-email`: three mails per email per
  hour from anywhere; past that the answer stays the usual one and no mail goes
  out, and the links of the three are still good. `invite`: five invitations per
  email per hour.
- **Invitations.** A new account gets a random password nobody has seen, and
  `User.invitePending` until a password is set, by the link or by an admin. The
  account and the job are written in one transaction. Someone who has an account
  gets a mail that says so, without a link that sets a password: an admin of one
  organisation has no business with it. `inviteStates` reads how an invitation
  stands from its newest job and token. Nobody who has not taken up their
  invitation gets notices, since the address may be wrong.
- **Notices.** `notify` writes a `MailNotice` next to each notification its
  person wants by mail, in the same transaction and without a lock. "At once" adds a
  job for two minutes later, which takes everything of that person that waits:
  a burst is one mail. "Once a day" waits for `mail-org-day`, which makes a job
  per person at `Organization.mailHour`. A job first writes its id on the rows it
  takes, in one update, so two at once never mail the same notice, and removes
  them once the mail is out. What was read in the app meanwhile, or is not
  wanted by mail any more, is left out. A process that stops between the two
  sends the mail again, with the same Message-ID.
- **The hour** is one per organisation and in UTC, like every date in the app.
  `mail-day` queues the day's jobs when the day begins, so a change counts from
  the next day.
- **Failures.** Ten tries over about three hours (six over a quarter of an hour
  for a forgotten password); an address the server refuses for good is not tried
  again. `mail-day` removes notices that waited three days, and links and jobs
  a week after their end.
- **Not here**: unsubscribing without signing in, handling of bounces, checking
  that an address belongs to the person, and a mail when someone's password was
  changed.

## Audit trail

`Activity` is the audit trail. An entry has the organisation, the project if
it is about one, the actor and their name, an action from `ACTIVITY_ACTIONS`
in `app/domain/activity.ts` and a small `detail`. `describeActivity` there
turns an entry into the sentence both pages show, and covers every action.

- **What is recorded**: projects created, copied, launched, paused or
  archived; settings saves with what changed; a confirmation of the
  instructions that is no longer asked for; batches imported, deleted,
  reprioritised, paused, resumed and given to other people; teams made,
  renamed, filled and deleted; tags; people added to or removed from a
  project and qualification resets; gold tasks made, edited, retired, brought
  back and rescored; practice tasks added, edited, taken out and brought back,
  and whether practice is paid; tasks moved to another batch (how many, from where, which
  numbers) and shared views of the task table; review decisions (whose work, which task, the decision
  and the QA score); settled disputes; people added to the organisation, role
  changes, passwords an admin set, people removed, own password changes,
  sessions ended (signing out everywhere, or an admin ending them);
  sign-ins and lockouts; edits of the categories for what was wrong; quality
  audits made and closed, and reviewers asked
  to work on one or taken off it; and the downloads of labels, the quality
  table, the pay report, the results by model and the results of a quality audit;
  the columns that name the models; project templates
  saved, imported, renamed, removed and downloaded; versions of the dataset
  made, renamed, deleted and downloaded; model runs uploaded, renamed and
  deleted; scheduled exports made, changed, switched, started and removed, each
  file they wrote and each one somebody downloaded. Tasks settled in adjudication or sent there by hand are
  recorded too (item 11), and so are comments a manager removed; and
  automations made, changed, switched and removed, what each of them did, and
  what managers decided about their proposals; and what a manager did with a
  sign of careless work, with the reason when it was put aside; and clients
  added and removed, what they may download and did download, their decisions,
  the tasks settled after one, and threads and audits opened to them. Pay lines
  made and decided on are in it with their amount, and so is a change of the
  amount from which a second admin is needed; the reason stays with the line,
  which is kept as long. The organisation made at `/setup` is its first entry.
  An automation has no account:
  its entries have no `actorId` and name it in `actorName`. Neither has a scheduled
  export.
- **A settings save** keeps `detail.changes`, a map from field name to
  `[before, after]` (`settingsChanges`). `instructions` holds the two lengths,
  not the text; `detail.instructionsVersion` names the version that has it. `schema` holds the two schemas, as item 2 wrote it, and is
  diffed again when the entry is read.
- **No secrets and no answers.** A password event says who and whose. A
  review entry has no feedback and no corrected answer, a dispute entry no
  reasons, a gold edit names the task and the reason but not the answers (the
  gold task's history has them). Review and dispute rows hold the rest.
- **Same transaction.** `logActivity(tx, ...)` takes the transaction that
  makes the change, so the change and its entry commit together or not at
  all. Changes that turn out to change nothing (adding someone who is already
  on the project, the same role again) write nothing. A download is recorded
  before the file is sent.
- **Append-only.** There is no code that updates or deletes an entry, and
  triggers refuse it in the database, whatever sends it: `UPDATE`, `DELETE`
  and `TRUNCATE` (also through `TRUNCATE ... CASCADE`). The only changes let
  through are the ones a foreign key cascade makes, which the trigger tells
  by running nested (`pg_trigger_depth() > 1`): clearing `actorId` or
  `projectId` when the account or the project is deleted (`SET NULL`; the
  entry keeps `actorName`), and removing the entries of an organisation that
  is deleted. The same clearing sent directly is refused. A save that changes
  nothing writes no entry. Someone with the database owner's rights can still
  drop the triggers; this protects against the app, not against the database
  administrator. The integration tests switch the `TRUNCATE` guard off for
  their reset only.
- **Sign-ins.** A lockout is recorded once per lock (the first refused
  attempt), and only for an email that has an account, in the organisation it
  signs in to. An unknown email records nothing, so the sign-in form cannot
  be used to write to the trail.
- **Who reads it.** `/audit` and its CSV are for admins (`viewAudit`), and the
  project tab for the managers of the project. Every read names the
  organisation, so no entry of another one comes back.
- **How long**: for ever, until size is a problem.

## Versions of a dataset

A version keeps the results of a project's finished tasks as they are at one
moment (`models/dataset-versions.server.ts`; the rules of the split and of
comparing are in `domain/dataset-versions.ts`).

- **One moment.** The job `dataset-version` reads everything in one
  transaction with one snapshot (repeatable read), the schema included, through
  `exportTasks`, so what an export takes and how an answer is decided is said
  once. Work that is committed meanwhile is not seen. The writes are
  transactions of their own beside it, 500 tasks each, which gives the
  progress. A version is `READY` with its last write; every attempt before that
  starts over with a new snapshot. `takenAt` is the moment of the snapshot, not
  of the button.
- **What is kept.** `DatasetItem` is a small row per task and version.
  `DatasetResult` holds the rest (consensus, agreement, annotations, batch name,
  suggestion), with an id that is a hash of the task and the content, so
  versions between which nothing happened to a task share one row.
  `DatasetAnswer` holds each distinct answer of the project once, keyed by its
  hash. Annotators are kept by id; pseudonyms and addresses are made at the
  download.
- **Never changed.** Triggers refuse every update of the three, and of a ready
  version all but its name, note and deletion. An import never changes the data
  of a task, so the data and the external id are read from the task.
- **Gaps.** A deleted task takes its results along (`ON DELETE CASCADE`) and
  leaves its items with an empty `resultId` (`SET NULL`, the one change the
  trigger lets through): number, id and part, nothing it said. The answers only
  it had go with the next sweep.
- **The sweep** (`dataset-sweep`, after a deletion and once a day) removes the
  contents of deleted versions, results without a version and answers without a
  result. It and the writing of a page exclude each other with an advisory lock
  per project, or an answer could go just when a page points at it.
- **Locks**: the job's row, the advisory lock, the version's row, then answers
  and results in key order. Tasks are locked `FOR KEY SHARE`, which neither a
  claim nor a submission waits for; only deleting a task does.
- **Files** go through `versionTasks` into the writers of `domain/export.ts`,
  with the version's schema, project name and date. The rows are counted before
  the first byte; if the version is deleted while it is read, the download
  breaks off and does not end like a whole one.
- **The split** is `splitPoint`, a hash of the external id or else the task id.
  The shares belong to the project: the first version sets them and later ones
  copy them, under the lock that also gives the number. With other shares tasks
  would move between parts, so they are only free again once no version is left.
- **Comparing** joins the items of two versions by task in the database and
  leaves out those that point at the same result. "Changed" is about the label
  as the label formats take it (`finalLabel`); other differences are listed
  apart.
- **Deleting** keeps the row with its number, name and who did it, so a number
  never means two things. The maker and admins may (`mayDeleteVersion`);
  making and renaming is for `manageProjects`, reading for `exportLabels`.
- **Measured** with 40,180 finished tasks with two answers each, on a machine
  that was busy with much else: making a version took about 40 s in the
  background, a download as JSON Lines 7 s (28 MB, against 14 s for the live
  export), the counts of a comparison 0.2 s, and any page of it 0.15 s. Four
  versions, one of them after half of the labels changed, took 85 MB.

## Exports on a schedule

What users see of it is in
[importing and exporting](import-export.md#exports-on-a-schedule).
`domain/scheduled-exports.ts` has the times, names and sentences,
`models/scheduled-exports.server.ts` the exports and what starts one,
`models/export-files.server.ts` the writing, handing out and removing.

- **In whose name.** The project's. An export has the name of who made it and no
  relation to them, so it runs on when they leave. What it may write is what the
  right `exportLabels` gives, the same code as a download (`exportTasks` and the
  writers of `domain/export.ts`), and the audit trail names the export.
- **The clock.** `nextAt` is the next time, and an `export-time` job is due then.
  It counts the following time from now and not from the time that was due, so
  days without a server give one file. The job does nothing when `nextAt` is
  another time by then, so changing, switching off and on leave old jobs without
  effect. `export-day` adds a job that got lost, once a day.
- **Starting** (`startRun`) writes an `ExportRun` with its key in the storage. A
  second try has the same key, so it replaces a file and never adds one. An event
  (`eventKey`: a time, a form, a run of an automation) starts one run. While one
  waits nothing else is started, since it will read all there is; while one is at
  work the next one waits for it.
- **Writing.** One repeatable-read transaction reads everything, and
  `FileStorage.prepare` brings it to the storage piece by piece: a hidden file next
  to the target in a folder, a multipart upload in a bucket with one part in
  memory. A second, short transaction holds the job row, the export and the run,
  writes down what was sent and calls `place()` last, which renames the file or
  puts the parts together. An attempt whose job was taken over does not get that
  far. A process that stops between `place()` and the commit leaves a file that
  the next try replaces.
- **What is new.** `RESULT_MARK` is a hash, made by the database, of all an export
  says about a result. `ExportSent` keeps the mark the files have told. The next
  file has the tasks whose mark is another one, and the second file those of
  `ExportSent` that are not among the finished tasks of the filter any more.
  Times would not do: a transaction that commits late carries an earlier time, and
  a deletion has none. `taskChanged` would not do either, since it is not called
  for a deletion, a task that moves out of the filter, or an answer that changes
  while the consensus stays. A new thing in the export that belongs to a result
  has to go into the mark, and then every task is new once. The ids and marks of
  what is new are held in memory, some 200 bytes a task.
- **Measured** with 40,180 finished tasks with two answers each, on a machine that
  was busy with much else: the first file with everything took 29 s (28 MB), one
  after 1,025 results had changed 6 s, finding that nothing had 5 s.
- **Errors.** The storage throws `StorageProblem`s and system errors;
  `storageProblem` turns them into sentences without paths, hosts or keys, and
  anything else is logged and shown as "something went wrong". Only that text is
  kept, on the run and on the job.
- **The end of a file.** `export-day` removes files after `keepDays`, those of
  failed runs, and those of removed exports, whose rows go with them. The object
  goes first and the row says so after it. Lines without a file go after a year.
- **Copies.** "Duplicate project" and templates take no exports along: whether
  data leaves by itself is decided per project.

## JSON API

- **One table.** `ENDPOINTS` in `app/domain/api-endpoints.ts` has every call
  with its method, path, scope, parameters and bodies; the zod schemas of the
  bodies are in `domain/api-schemas.ts`. `apiRoute(ENDPOINTS.x, handler)` in
  `app/lib/api.server.ts` makes a loader or an action of an entry: it allows
  only the entry's method, asks for its scope (the one place that is done),
  checks the parameters and the body, and types what the handler gets and
  answers. A write passes `may` as well, which asks for the role before the
  body is read and before an earlier answer is given out. What a handler
  throws becomes JSON with its status (a redirect becomes 401).
- **The description is made from it.** `domain/openapi.ts` makes the OpenAPI
  document (`/api/v1/openapi.json`) and `docs/api-calls.md` from the same
  table and schemas. `npm run docs:api` writes the page, and a test fails when
  it is old. Tests call the API through `tests/integration/api-client.ts`,
  which compares every answer with what the description says about it, with
  no unknown fields allowed; another test asks that every success of every
  call was seen, and that `routes.ts` and the table have the same addresses.
- **Scopes** (`domain/api-scopes.ts`) stand beside each other. `READ` and
  `IMPORT` are what tokens could do before; every call added since then needs
  `MANAGE`, the reads among them too, so no old token can do more than it
  could. Only the versions of the dataset and how far one batch is take
  `READ`, which could download those labels, and count them, before.
  `ApiToken.readOnly` is still written, for going back a version, and
  nothing reads it.
- `requireApiUser` in `app/lib/auth.server.ts` is the only code that reads a
  token, and it only says who it is. It hashes the token, refuses a revoked
  or expired one or one whose person left the organisation, applies the
  per-token limit (`apiLimiter`) and returns the same `CurrentUser` that
  `requireUser` returns, with the role read from the membership on every
  request. It never reads the session.
- Closed by default: on an `/api/` path `requireUser` answers JSON 401 and
  `getCurrentUser` finds nobody, so an API route that forgets `apiRoute`
  cannot be reached with a session cookie.
- The API does not have checks of its own. The import page and the API both
  call `importFile` (`app/models/import.server.ts`), the download route and
  the API both call `labelExport`, the task page and the task lookup both
  call `requireTaskViewer`, the settings page and the API both call
  `createProject`, `updateProject` and `setProjectStatus`, and gold answers go
  through `editGoldIn` from both. `changeBatch`, `setGoldAnswers` and
  `handInSuggestions` put what the pages do one by one into one transaction.
- **Two people, one form.** `settingsVersion` (`project-settings.server.ts`)
  is a hash over the settings a form or a PATCH writes. The API gives it out
  as the `ETag`, the settings page has it in a hidden field, and
  `updateProject` compares it with what is stored after it has locked the
  project row. So of two saves that went out from the same settings, one is
  refused and says so. It is a hash and not a counter, so whatever else writes
  a setting counts too, and what is not on the form (the checks, the
  categories) does not get in the way. The page takes a second press as "save
  mine anyway".
- **Idempotency keys** are in `ApiAnswer`, per token, with a hash of the
  request and the answer it got. A model function that changes something takes
  an `ApiCall` and calls `keep` with its result as the last thing in its
  transaction, so change, audit entry and stored answer are there together or
  not at all. The key is unique: of two requests at once the slower one is
  undone and answers with what the faster one did. Answers older than 30 days
  go when the token writes again. An import keeps its key on the batch.
- **The audit trail** says which token it was: `logActivity` takes `token` and
  puts its id and name in the entry, also in entries of the pages' own kinds.
- **What a write by API may not give away.** A regular task becomes gold only
  while nobody was ever given it (any assignment counts), while it does not
  lack a suggestion that others in its batch have, and while the batch keeps
  other open tasks. Suggestions go only to tasks nobody was given and not to a
  batch with a held-out share; gold tasks take them like any other, their list
  does not mark them, and a batch does not hand out tasks with some gold still
  without (see "Suggested answers").
- `ApiToken` keeps the SHA-256 of a token (`tokenHash`, unique) and its first
  characters, never the token. `lastUsedAt` is written at most once a minute.
- An upload with `Idempotency-Key` stores the key and the SHA-256 of the body
  on the batch (`Batch.idempotencyKey`, unique per project, and
  `idempotencyHash`). A repeat with the same body gets the first batch, one
  with another body 422. `createBatch` looks for the key inside its
  transaction too, and a second upload that loses the race on the unique key
  answers like a repeat.
- **The Python client** (`python/`, [python](python.md)) sends every write
  again when it gets no answer, whichever call it is, so a new write has to
  take an `Idempotency-Key`. One of its tests asks the description for that,
  and for every address and parameter the client uses. Importing, waiting and
  exporting need `import` and `read` only: `GET .../batches/:batchId` is open
  to `READ` for that, and says no more than an export of the batch.

## Backups

`docker/backup.sh` runs in the `backup` service of `docker-compose.yml`, in
the same `postgres:17-alpine` image as the database so that `pg_dump` matches
the server. It is a shell loop, not cron. How to use it is in the README
under "Backup and restore"; these are the rules the script keeps, because
breaking one of them loses backups:

- The time in a dump's file name is the only time that counts, for its age
  and for the order of pruning. Modification times are never read.
- The age of the newest dump is read from the names once, at the start.
  After that the loop only remembers when it last made one.
- A dump dated in the future, or with a date that does not exist, is left
  out: it does not say how old the newest dump is, it is never pruned and it
  does not count towards `BACKUP_KEEP`. Sorted by name such dumps would pass
  for the newest ones and push the real dumps out. Every start and every dump
  logs a warning that names them. If every dump is dated in the future the
  loop waits a full interval before its first dump. The date is checked by
  writing it back as a name: busybox `date` in the postgres image turns
  `2026-02-31` into 3 March instead of refusing it, so a dump whose date does
  not come back as the same name counts as one with a date that does not
  exist.
- After every attempt, whether it worked or not, the loop pauses before the
  next one, and it waits in steps of a minute with a look at the clock after
  each, so a suspended machine still gets its daily dump.
- `pg_dump` writes to a hidden `.partial` file that is renamed when it is
  complete. A failed or interrupted dump never counts as a backup, and
  pruning never removes the dump that was just written.
- A restore loads the dump into a new database. The swap is one
  transaction: the database in use is renamed aside and the copy takes its
  name. The old one is dropped only after that has committed. So a database
  with the name exists at every moment, which matters because the app
  creates a missing one, empty, when it starts (`prisma migrate deploy`), and
  the loop would then dump that while the real data sat under another name.
  A swap that is refused names the clients that are still connected.

- After each attempt `record` writes a `BackupRun` row with `psql`: start and
  end, whether it worked, the file and its size, the interval, and for a
  failure the first `pg_dump: error:` line (or the first line), kept to
  printable ASCII and 500 characters so a cut cannot split a character. The
  values go in as psql variables, so a message with quotes cannot break the
  statement. The same call keeps only the newest 500 rows, since a database
  that is down gets an attempt a minute. A failed insert is a line in the log
  that says whether the table is missing or what psql said, and never fails
  the dump. `BACKUP_STATUS=off` writes nothing.
- The app only reads the table. `backupStatus` in
  `app/models/attention.server.ts` takes the newest row and the newest good
  one by `id`, the order they were written in, not by `finishedAt`, which
  comes from the backup container's clock: one row from a clock that ran
  ahead would otherwise hide every failure after it. A good dump dated after
  now counts as made now. Then `backupAttention` in `app/domain/backups.ts` turns them into "The
  last dump failed" and "No dump for N hours" (newest good dump older than
  1.5 times the interval of the newest row), or "No dump has worked yet".
  No rows, no items. Only admins see them, on the dashboard's needs-attention
  list, because a dump holds every organisation. `/healthz` does not carry
  backup state: a late dump is not a reason to take the app out of a load
  balancer.
- A row is in the next dump, not its own, so a restored database lists the
  runs up to the dump before the restored one, and the dashboard says so.
  The script keeps the newest 500 rows.

- Pictures the app keeps in a folder are copied after the dump, never before:
  later ones are copied too much, earlier ones would be missing. The list of a
  dump is written once all of its pictures are copied, and a copy is only
  removed when every dump has a list and none names it. A copy that fails makes
  the row of the dump a failure, so that admins hear of it, but does not count
  as a failed dump for the loop: a new dump a minute later would push out an old
  one each time.

`docker/check-backup-loop.sh` checks the loop, the pruning and the restore
with stand-ins for the database tools, a pretend set of databases and dump
files with made-up dates. `docker/check-backup.sh` runs it and then works on
a real server: it makes dumps, checks that a damaged dump and a restore
while something is connected leave a database with other data alone, then
replaces that database with the newest dump and compares the row counts,
where only the application's tables count as data (Prisma's migrations table
always has rows). `BackupRun` is left out of that comparison, because the
source has the row of the newest dump and the dump does not: the check wants
exactly one row fewer in the copy, and a row with file and size for each of
its three dumps. The loop check covers a failed dump's row, a missing table
and `BACKUP_STATUS=off`. CI runs it after the tests, once the demo data is in.

## Pay

Projects pay either per accepted task or per hour of active time. Active time
is measured in the browser (visible tab, recent input) and capped on the server
at the time since the claim. It is saved with the draft, so a reload does not
start the count again. Time spent revising work that was sent back is added
to it, within the bounds below, and is kept with the revision draft in the
same way.

- **The rate is frozen at submission.** `submitAssignment` copies the
  project's `rateCents` and `payMode` onto the assignment in the same write
  that stores the answer, and reads them in that transaction while holding
  the project row, so a rate change that commits at the same moment is either
  waited for or seen. Payouts, the earnings page and the payout CSV read
  that copy and never the project, so changing a project's rate changes
  nothing that is already submitted. A revision after a send-back keeps the
  rate of the first submission. A check constraint
  (`Assignment_submitted_has_rate`) refuses a submitted row without the
  copy, so code that writes submissions directly, such as a seed or a test,
  has to set both columns.
- **A claim a manager releases is paid on hourly projects.** The annotator
  did nothing wrong, so `releaseClaim` credits the time the draft saves
  recorded (`draftSeconds`) through the same `lockWorkClock` and
  `creditTime` path as a submission, capped like a first submission. A
  claim past its time limit has run out even when no expiry has marked it
  yet: the release marks it expired and credits nothing, as the expiry
  would, so which of the two runs first never changes the pay. The released
  row gets the
  credited seconds, the project's rate and pay mode and a `payableAt` of the
  release, so it falls into the period of that day. Payouts and earnings
  read it as time without a task (`PaidWork.released`). The check
  `Assignment_accepted_has_payable_date` allows a payable date on a released
  row only with an hourly rate on it. On a per-task project a release pays
  nothing, since pay there is per accepted task. The annotator's own release
  credits nothing, as before.
- **Work counts on the day it became payable**, and that day is stored:
  `Assignment.payableAt`. The write that accepts the work sets it
  (`payableSince` in `app/domain/payouts.ts` is the rule): the review for work
  a reviewer approved or fixed, the submission for work that needed no review
  (review off, gold tasks, and work the review sample did not draw), and the
  overturn for a send-back that a dispute overturned. Work submitted in March
  and approved in April belongs to April. A check constraint
  (`Assignment_accepted_has_payable_date`) refuses accepted work without the
  date and any other work with one, so no write can accept work and leave it
  out of every period. Work that is waiting for review or was sent back has
  no date: the payouts page counts it as pending by its submission date, and
  the earnings page lists all of it whatever the range.
- **The cutover.** Before the date was stored, the reports counted accepted
  work on the day it was submitted. The migration gives every piece of work
  that is already accepted its submission date, so every period of every past
  report is what it was, and nothing that was paid from an old report is owed
  again. Only work accepted after the upgrade follows the rule above.
- **Revising has no deadline, so its time is bounded by hand**
  (`revisionSeconds` in `app/domain/active-time.ts`, used by the resubmission
  and by the revision draft): never more than the time since the review,
  never more than the project's time limit for one revision, which is what a
  first claim gets, and never more than three time limits for an assignment
  in total, however often it is sent back. Every project has a time limit
  (1 to 480 minutes), so there is always a bound.
- **A person's time is credited once.** Those bounds are per assignment, and
  wall-clock time is one resource per person: three submissions sent back
  together and handed in twenty minutes later hold twenty minutes of work
  between them, and a revision made while a claim is held is not also time
  on the claim. So the stretches of a person's time that have been credited
  are stored (`CreditedInterval`, by organisation and user). `creditTime` in
  `app/domain/active-time.ts` is the one place time is credited, for first
  submissions and revisions alike: a piece of work is credited from its own
  window, its start (the claim, or the review that sent it back) to now,
  minus the stretches already credited, within its own cap. It takes the
  earliest free time of the window, which later-started work could not use,
  so a claim from 09:00 handed in at 09:30 still gets its 25 minutes after a
  revision of 09:10 to 09:15 was handed in first. What it takes is stored,
  and no two credits overlap.
- The submit and resubmit transactions lock the person's membership row
  first, so two submissions of one person are credited one after the other.
  The stretches are written back merged. A credit reaches back as far as the
  longest claim can live (`CREDIT_WINDOW_MS`, which is `MAX_CLAIM_MS`: a time
  limit of at most 480 minutes and three extensions, 32 hours), so no claim
  is cut off; a revision, which has no deadline, is credited only within that
  far back. A first submission is credited at most two time limits
  (`FIRST_SUBMISSION_LIMITS`), however many extensions it got: extensions
  give the time to finish, and the credit stays where it was with one
  extension, so the total of three limits per assignment still holds. Stretches that end before
  that are removed, so the table holds a few rows per person.
- The clock is per organisation and not per project, so the same minutes
  cannot be paid on two projects. A person in two organisations has two
  clocks, and that is intended: the organisations do not see each other's
  work, and each pays for its own. The stretches are kept by organisation
  and user and not on the membership, so removing someone and adding them
  again does not forget what was credited. The revision draft only keeps a
  count; the resubmission credits it.
- **Money is whole cents everywhere.** Amounts are computed per block of
  work, which is one person, project, pay mode and rate, by `amountCents`.
  An hourly block is rounded once, to the nearest cent with half a cent
  going up, in `divideRounded`, which is the only place anything is rounded
  and works on integers. A project whose rate changed shows as two blocks,
  on the pages and in the CSV, and because each block is rounded by itself a
  total can differ by a cent from one computed another way.
- **Who sees what.** `/payouts` is for managers and shows the organisation.
  `/earnings` shows a person their own blocks, computed by the same code as
  their line on `/payouts`. Gold tasks are paid like other tasks, the
  qualification test is not. The earnings page separates what is payable
  for the period from what is waiting for review and what was sent back, and
  marks payable work as paid once a closed run holds it.

## Pay runs

An admin closes a period on `/payouts` as paid (`closePayRun` in
`app/models/pay-runs.server.ts`). That copies the payout report of the
period, for every project, into a `PayRun` and its `PayRunLine`s, with the
names, rates and amounts as they are at that moment, and sets
`Assignment.payRunId` on every piece of work in it. The CSV of a closed run
is read from its lines, so it is the same file forever, whatever is renamed
or deleted later. `/earnings` shows each block as paid, with the day the run
was closed, or as not paid yet. A closing is in the audit trail
(`payrun.closed`), and so is each download of a run's CSV.

- **Only a period that is over.** Work becomes payable at the moment it is
  accepted, so a period whose last day has not ended in UTC could still
  gain work after the close; such a close is refused (`closeRefusal` in
  `app/domain/pay-runs.ts`), and so is one in the first five minutes after
  the period ends (`CLOSE_GRACE_MS`): that is longer than any transaction may
  run (30 seconds), so work accepted by a transaction that began just before
  midnight has been written, or given up, before the close looks. Two runs
  never share a day.
- **No work in two runs.** The close marks exactly the payable rows of the
  period that have no run (`payRunId IS NULL`), after locking them, and
  computes the lines from those rows, so the lines and the marks agree.
- **A closed run never changes.** Triggers refuse `UPDATE`, `DELETE` and
  `TRUNCATE` on `PayRun` and `PayRunLine`, except the cascade of deleting
  the whole organisation, which the lines of a run hold up unless it is a
  demo (see "The public demo"). Work a run paid keeps its run, payable date,
  active time, rate, pay mode and status (`Assignment_paid_is_final`); a
  gold rescore or an overturned correction that leaves it accepted is still
  allowed. A run is never reopened. Mistakes and bonuses are pay lines (see
  "Pay lines"), which are paid with the next run.
- **It pays reviews, practice and pay lines too.** The close reads and marks
  the `ReviewPay`, `PracticePay` and `PayLine` rows of the period in the same
  way as the work. Reviews become `PayRunLine`s of the kind `REVIEW`, practice
  of the kind `PRACTICE`; pay lines are in the run
  as they are, since they never change. `PayRun.totalCents` is what is paid:
  each person's total, or nothing where it is below zero.
- **Late credit goes to the next run.** Nothing may become payable inside a
  closed period. When a write gives work a payable date on a day a run
  covers (a resubmission of work taken back keeps the date of its first
  submission, for one), a trigger moves the date to the moment of the write
  (`Assignment_payable_not_in_closed_run`), which no run covers yet, so the
  work is paid with the next run. Revising time is added only to work that
  is not payable yet (sent back), so a closed run never misses time it paid
  for, and time added later is paid with the work in the run that pays it.
- **Lock order.** Closing takes the organisation's pay run lock (a
  transaction advisory lock on `pay-run:<orgId>`) exclusively, then the
  assignment rows of the period in id order with `FOR NO KEY UPDATE` (so the
  foreign-key checks of reviews, disputes, spot checks and rescores on those
  rows do not wait), then the pay for reviews and the pay lines of the period,
  each in id order, and no task row or work clock. Every write that sets a
  payable date takes the same lock shared, in the trigger above, so a close
  and such a write run one after the other: either the write sees the run
  and moves the date, or the close sees the written date and pays it.
- **The one exception to "pay run lock first".** The trigger takes the
  shared lock after its transaction already holds its task and assignment
  rows, so it is the one place where the pay run lock comes after rows. It
  cannot close a circle today: the close only waits for rows that are
  already payable in the period and have no run, and no write sets a new
  payable date on such a row. The writes that set one start from a row that
  is not payable (a submission, a review decision, an overturned send-back,
  a resubmission, a manager's release); taking work back clears the date,
  which takes no lock; an overturned correction keeps its date. A future
  write that moves the payable date of work that is already payable has to
  take the pay run lock before its rows. The pay for a review is a new row in
  the transaction of the decision and takes the lock in the same place.

## Pay lines

A bonus or a correction is a `PayLine`: a person, an amount in whole cents
with its sign, a reason, a day, and a project if it is about one. Admins make
them on `/payouts/lines` (`app/models/pay-lines.server.ts`, the rules in
`app/domain/pay-lines.ts`); project managers read them there. The person sees
the line with its reason on `/earnings`.

- **Never changed.** A line that is wrong is put right by another one; "Put
  right" fills in the form with the opposite. Triggers refuse any other
  `UPDATE`, and every `DELETE` and `TRUNCATE`, except the cascade of deleting
  the organisation. The one thing written later is the second admin's
  decision and the run, each once. A line keeps names and ids without foreign
  keys, so deleting a project or an account takes nothing away from it.
- **Made once.** The form carries a key that is unique in the organisation.
  The same form again gets the line it made; the same key with other values is
  refused with 409.
- **The sign is a choice.** The amount is typed without one and the form asks
  whether it adds or takes off, so a forgotten minus is no bonus.
- **Nobody for themselves.** The maker is never the person the line is for,
  and the second admin is neither of them. Both are `CHECK`s as well.
- **A second admin** is needed for a line over
  `Organization.payLineLimitCents`, either way: $100 to begin with, 0 for
  every line, empty for none. The line waits and counts for nothing until
  another admin approves it; its person hears of it only then. Its maker can
  withdraw it.
- **An organisation with one admin** makes lines up to the amount alone. Over
  it nobody could approve, so the line is refused and the page says what to
  do: make somebody else an admin, or raise the amount. One admin can do
  either, so this is no lock against an admin who means harm. It makes them
  leave a trace: both are in the audit trail, and a changed amount is told to
  the other admins. Several small lines are not added up.
- **Lines and a close at the same moment.** A line can be dated up to 92 days
  back. Making and approving one takes the pay run lock shared, and a trigger
  moves a day inside a closed run to the moment of the write. So the close
  sees the line and pays it, or the line sees the run and counts from now.
- **Below zero.** Nobody's total is taken off what others get, and nobody is
  asked to pay. A close whose total for a person is below zero pays them
  nothing and makes a line of the kind `CARRY` over the rest, dated the first
  moment after the run (or now, when that day is closed too). The closed
  period shows it as carried over and comes to nothing, the next one starts
  with it, and the earnings page explains it. It goes on until later pay
  covers it. For somebody who left, an admin can write it off with a line that
  adds as much.
- **Gaps.** A line or a carried amount in days that no run covers would be
  missed when periods are closed with a gap. `/payouts` says so when there is
  one before the period it shows.
- **Projects.** A line that names a project is in the cost of it on the
  Progress page and counts against its budget. One that names none is in no
  project's cost, and that page says so.
- **The CSV** has the columns it always had while there is only work, so the
  file of an older run stays the same. As soon as a row is something else, all
  rows get `type`, `day` and `reason` behind the others.

### Pay for practice

Practice is unpaid unless a manager switches `Project.practicePaid` on, on the
page of the practice tasks. Then the first try at each task is paid, right or
wrong. `answerPractice` writes a `PracticePay` row in the transaction of the
answer, with the pay mode and the rate of that moment, and a unique key on
task and person keeps it to one.

- **What is not paid**: trying again, what was answered while the switch was
  off, a project that is not active, and people who manage projects, since
  they set the rate and know the answers.
- **By the hour** the active time of the page is credited through the clock
  of the person (`CreditedInterval`), so no minute is paid twice. There is no
  claim that says since when they worked, so the page gets the moment it was
  opened, signed for this person and task (`practice-opened.server.ts`), and
  sends it back. The credit goes back to that moment at most, and is never
  more than one time limit. Somebody without any credited time is paid nothing
  and the answer is stored all the same.
- **In the reports** it is a part of its own beside reviews and pay lines: on
  `/payouts`, `/earnings`, in the CSV (`practice` in the column `type`), in
  the cost of the project, and in a pay run as lines of the kind `PRACTICE`.
  The number of tasks and the amount for work stay what they were. The triggers
  are those of review pay: it never changes, and never lands in a closed run.

### Pay for reviews

`Project.reviewRateCents` pays reviewers for each decision. It is empty, and
off, unless a manager sets it. `payForDecision` in
`app/models/review-pay.server.ts` writes a `ReviewPay` row in the transaction
of the decision, with the rate of that moment, which never changes after.

- **What is paid**: every decision in the review queue (approved, fixed, sent
  back, returned to the stage before), in every stage. A decision that a
  dispute overturns stays paid: the reading was done, and pay that hangs on
  the outcome would make a reviewer argue for their own.
- **What is not**: spot checks, quality audits, adjudication and settling
  disputes. A reviewer picks spot checks and disputes themselves, so a rate
  would pay for picking many; a manager asks for the others and can add a pay
  line for them.
- **Who is not paid**: admins and project managers, since they set the rate.
- **Not by the hour.** Pay by time needs a time that is measured and the rule
  that no minute is paid twice (`CreditedInterval`). The review page measures
  no active time, and a hold is renewed while the page is open, so the only
  time there is would be how long a tab was open. Until the page measures work
  as the labeling page does, there is a rate per decision only.
- **A table of its own**, and not columns on `Review`: what loads a review to
  show it to an annotator cannot carry its pay along by accident.

## Changing the schema once work exists

A project's schema can be edited at any time, but an edit must not orphan or
corrupt work that is already stored. `updateProject` compares the posted
schema with the saved one (`diffSchema` in `app/domain/schema-diff.ts`) and
with what the project's tasks and answers use (`schemaUsage` in
`app/models/projects.server.ts`), in one transaction that holds the project
row. A breaking edit is refused with a 400 and nothing from that post is
saved. The rule lives in the model, so it holds for any form post, not only
for the settings page. The page gets the same counts from its loader and
shows what an edit would do while the manager types.

"Stored answers" are the seven places an answer is kept that has to fit the project's schema: submissions
(`Assignment.answer`), reviewer corrections (`Review.correctedAnswer`), gold
answers (`Task.goldAnswer`), the expected answers a gold task had before it
was edited (`GoldRevision.previousAnswer`, which its history still shows),
consensus answers (`Task.consensus`), the answer a dispute was about
(`Dispute.answer`, counted only once the submission has been revised and says
something else) and qualification attempts (`QualificationAttempt.answers`).
No answer is counted twice. A correction that a dispute overturned still
counts: the review row is kept and shown. The error names the places, for
example "2 stored answers use it (1 submission, 1 gold answer)", so the
manager knows where to look. An attempt keeps the posted map of answers as it
came, and only the entries of the project's test questions were validated, so
only those count. The answer a review keeps for comparing (`Review.answer`) is
history and does not count. The answers copied into a quality audit are not counted
either: an audit keeps the schema it was drawn with and shows them with that,
so an audit never stands in the way of an edit.

| Edit                                               | Outcome                                                   |
| -------------------------------------------------- | --------------------------------------------------------- |
| Another kind                                       | Refused once the project has a task or a stored answer    |
| A field name such as `textField` or `imageField`   | Refused once the project has a task                       |
| Add or reorder labels, entity types, box labels    | Saved                                                     |
| Remove or rename a label, entity type or box label | Refused while a stored answer uses the name               |
| `multiple` off                                     | Refused while a stored answer has more than one label     |
| `allowTie` off                                     | Refused while a stored answer is a tie                    |
| Add a rubric dimension                             | Refused while a stored answer with scores has none for it |
| Remove a rubric dimension                          | Saved, with a warning when stored answers have its scores |
| Anything else                                      | Saved                                                     |

For the attributes of a label, by their key (`attributeChanges`). The label
itself follows the table above, and the attributes of a new label are saved:

| Edit                                               | Outcome                                                   |
| -------------------------------------------------- | --------------------------------------------------------- |
| Remove one, change its key or its type             | Refused while a stored answer has a value for it          |
| Remove or rename a choice                          | Refused while a stored answer uses it                     |
| Add a required one, or make one required           | Refused while a full answer has such an object without it |
| Its name, the order, a new choice, an optional one | Saved                                                     |

A full answer is a submission, a correction, an answer in a dispute or one of a
qualification attempt. Gold
answers, suggestions and results may leave a required attribute open, so they
do not stand in the way.

For labels in a tree, by the id of each label:

| Edit                                     | Outcome                                                              |
| ---------------------------------------- | -------------------------------------------------------------------- |
| Rename a label                           | Saved: answers hold its id                                           |
| Move a label                             | Saved, with a warning when stored answers have it or one under it    |
| Remove a label, or change its id         | Refused while a stored answer uses it                                |
| Put labels under one that had none       | Refused while a stored answer uses it, unless answers may stop there |
| `stopAtBranch` off                       | Refused while a stored answer stops at a branch                      |
| Add or reorder labels, `stopAtBranch` on | Saved                                                                |
| Make a list a tree, or a tree a list     | As above, with the names of the list as ids, and a warning           |

The warnings are about numbers that were worked out before: gold scores and the
agreement of finished tasks stay what they were, while the quality page works
out kappa with the tree as it is now.

For a custom form, by the id of each component:

| Edit                                                          | Outcome                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Remove a question, change its id or its type                  | Refused while a stored answer has a value for it (short and long text may swap) |
| Remove a choice or change its value, lower the highest rating | Refused while a stored answer uses it                                           |
| Add an optional question                                      | Saved                                                                           |
| Add a required question, or make one required                 | Refused while a full answer has no value for it                                 |
| The same for a question with a condition                      | Saved, with a warning: whoever was not asked rightly has none                   |
| Add or change a condition, on the question or its section     | Refused while a stored answer has a value for the question                      |
| Show another field in place of one                            | Refused once the project has a task, unless the form showed that field before   |
| Add a field                                                   | Saved, with a warning once the project has a task                               |
| Show a field as a picture that was not one                    | Refused once the project has a task: nobody checked the addresses               |
| Labels, hints, order, limits, the main question               | Saved                                                                           |

For a conversation:

| Edit                                       | Outcome                                                     |
| ------------------------------------------ | ----------------------------------------------------------- |
| Another `turnsField`                       | Refused once the project has a task                         |
| Add a rating, or ask where it went wrong   | Refused while a full answer has nothing for it              |
| Remove a rating, or stop asking for a part | Saved, with a warning when stored answers have it           |
| Remove or rename a tag                     | Refused while a stored answer uses it                       |
| Lower the highest rating                   | Refused while a stored answer has a higher one              |
| Any other change of the highest rating     | Saved, with a warning: stored ratings were given on the old |
| Add a tag, allow rewrites, names, order    | Saved                                                       |

"Full" answers are submissions, corrections, disputed answers and
qualification answers. Gold answers and the consensus of a form may leave
questions open. Each `SchemaChange` of a form names its `component`.
`schemaUsage` counts, per question of the saved schema, the answers with a
value (`inputs`) and per choice or rating the answers that gave it (`options`);
texts and numbers are not listed, as they can all be different. A conversation
uses the same two for its parts (`turn:<key>`, `overall:<key>`, `wrongTurn`,
`rewrite`) and for every rating that was given (`rating:<n>`).

About the other kinds:

- The field names are `textField`, `promptField`, `responseAField`,
  `responseBField` and `imageField`. The imported rows only have the field
  they were imported with.
- A removed rubric dimension leaves its scores on the stored answers. The CSV
  export and new consensus answers leave them out; the JSONL export still
  shows them. The dimension can be added back as long as every answer with
  scores still has one for it.
- "Anything else" is `multiple` or `allowTie` turned on, `minRationaleLength`,
  `minBoxSize`, colours, the label and description of a rubric dimension and
  the order of the dimensions.
- Tasks and answers are separate checks. A draft with imported tasks and no
  answers can still be broken by a field rename, so that is refused too.
- Names are compared exactly, the way answers are validated. A rename, also
  one that only changes case, is a removal plus an addition. There is no
  "rename everywhere" action.
- Nobody can force a refused edit, admins included. The way out for a real
  redesign is **Duplicate project**, which copies the setup into a new draft
  without tasks. The error says so.
- A higher `minRationaleLength` or `minBoxSize` applies from then on. Stored
  answers stay as they are, but a reviewer who fixes an older answer has to
  meet the new minimum.
- A saved schema edit is written to the activity log as
  `detail.changes.schema = [before, after]`. The list of changes is not
  stored: the activity tab runs the diff on the pair again to word the entry.
- The check is not atomic with the code that stores answers. The usage
  count sees what was committed when its statement started. An answer that
  is committed between that snapshot and the commit of the save is not
  counted, and neither is one whose request read the old schema before the
  save committed and stores its answer after it. So the open window is as
  long as the usage statement and the save take together, plus the time a
  submit, review, import or test request needs between reading the project
  and writing. The usage statement unnests every stored answer of the
  project, which is about two seconds at 200,000 tasks. Closing the window
  needs every place that stores an answer to hold the project row while it
  validates and writes.
- The save holds the project row with `FOR NO KEY UPDATE`, the lock an
  `UPDATE` takes anyway. Two saves of one project run one after the other,
  and claims, imports and activity entries, which only point at the row, do
  not wait for a save.

## The task builder

`app/components/builder/` edits the schema on the project form, for new
projects and in the settings. The edits are pure code in
`app/domain/task-builder.ts`; the components only call them.

- **One state.** The schema text is the state, with its history from
  `domain/history.ts` (`use-task-builder.ts`). The JSON tab edits the text.
  The builder reads it as a draft (`readDraft`), changes the draft and writes
  it back, so there are never two versions to bring together, and undo goes
  over edits of both. Text that is no JSON, or that names a kind or a
  component there is not, keeps the builder shut and stays as it is.
- **A draft is a schema without its rules.** An empty label or a page without
  a question is a step on the way. `draftProblems` runs the real schema and
  gives each message its path, so it is shown on the component it is about.
  Properties the builder does not know are kept.
- **References follow.** Changing an id or a stored value changes the
  conditions and the main question that point at it. They change when the
  typing is done (Enter or leaving the box): half a word could be the id of
  another component. An id is made from its question and follows it until
  stored answers use the schema. Removing an input or a choice takes the
  conditions on it away and says so. Moving something above what it waits for
  keeps the condition and reports it, because a move passes through such
  orders.
- **A tree of labels** is edited as text (`label-tree-editor.tsx`, read by
  `domain/label-tree-text.ts`). Lines that cannot be read never reach the
  draft, and the project is not saved while they stand there. Every label is
  shown with its id in brackets, which is how a rename is told from a removal
  plus an addition; without the id a label is known by its place. A new label
  never takes an id the text before it had for another one, so stored answers
  do not change their meaning unnoticed. A list that becomes a tree keeps its
  names as ids.
- **Outside the `<form>`.** The preview is full of boxes that must not be
  posted and an Enter that must not save the project, and a form cannot hold
  another one. So the builder stands before the project's `<form>`, which
  posts the text from a hidden `schema` field. The name and the description
  above it belong to the form through their `form` attribute. The server
  checks the post as it always did and knows nothing of the builder.
- **The preview** is `LabelingInterface` with the draft, on an example or one
  of `previewTasks`. What is tried lives in the component: no draft is saved,
  nothing is posted, and choices an interface keeps for the next task are not
  kept (`RememberChoices`). A form shows every component that is right and
  leaves the others out; the kinds with a fixed page show the last version
  without mistakes. It renders deferred, after the typing.
- **Edits that work forbids** are the changes of `diffSchema` above, the same
  the server refuses. `SchemaChange.component` and `field` say where they
  belong, and a label or question that answers use can be put back from the
  message.

## Project templates

A template is the setup of a project without its people and its work. The ones
of an organisation are rows of `ProjectTemplate`; the ones that come with the
app are data in `domain/builtin-templates.ts`.

- **One list.** `PROJECT_PARTS` in `domain/project-setup.ts` says for every
  column of `Project`, and for every table that points at it, what happens
  when another project is made from it: `setup`, `pay`, `people`, `schema`
  (worked out again), `sorting` (client and labels, for a duplicate only),
  `label` (the copy has its own) or `own` (stays).
  "Duplicate project", the templates and the template files all read it.
- **Adding a project setting.** A new column or relation of `Project` does not
  compile until it is in that list, and a unit test compares the list with
  the Prisma schema. If the answer is `setup`, TypeScript asks for an entry in
  `SETTINGS`: its usual value, how it is read from an untrusted file, and
  whether the project form has a field for it (`inForm`) or it goes along
  with the form (`carried`, for settings that are saved by a form of their
  own). A setting in the form also needs its line in
  `components/templates/form-defaults.ts`, a carried one its write in
  `createProject`, and a table a function in `COPY_TABLE`. A test posts the
  form of a picked template as it was filled in and fails for a setting that
  got lost on the way.
- **Picking fills the form.** `/projects/new?template=` is a GET. The form is
  posted and checked as if it had been typed. Settings without a field in it
  (rule checks, the suggestion rule, the categories for what was wrong, the
  settings of the language model check and of its suggestions)
  are listed under "Also in the template", posted with the form and read as
  strictly as their own forms do. One that no longer fits the schema or the
  time limit in the form is left out, and the message after saving names it.
  The language model check always arrives switched off, as in a duplicate.
- **Saving** reads the project as it is stored, not what is typed on the page.
  A rule that does not run in the project (it names a label that is gone) is
  left out and named, so that every saved template can be exported and
  imported again.
- **Pay** is in columns of its own next to `setup`. A template of the
  organisation fills in the rate it was saved with, and the page asks to check
  it. `writeTemplateFile` writes the `setup` parts and nothing else, so a file
  cannot hold a rate.
- **Files** are JSON with `format` and `version`. An uploaded one is untrusted:
  2 MB at most, every setting held against the rules of its form and against
  its type, text the database cannot store refused, and unknown keys named at
  any depth and refused, since zod would drop them in silence. All problems
  are listed at once. `readSetup` reads stored templates too, where a missing
  or outdated setting gets its usual value instead. The version only goes up
  when a file would mean something else to an older version; a new setting
  does not need that.
- **Instructions from elsewhere** go through `renderMarkdown` like all others:
  HTML in them is shown as text and links are checked. Pictures would make
  every annotator's browser call another site, so the message after an import
  names the sites they come from.
- Names are unique in an organisation by an index, so two people saving at
  once cannot both win. An organisation has at most 200 templates.

## Adding a labeling kind

Everything kind-specific goes through a `switch (schema.kind)`, so TypeScript
points at every place that needs a new branch once the kind is added to the
schema union:

1. `app/domain/task-schema.ts`: the zod schema, `requiredFields`, a template,
   and in `content-hash.ts` which fields make two tasks the same.
2. `app/domain/answers.ts`: the answer type and its validator, and
   `app/domain/drafts.ts`: how an unfinished answer is read back.
3. `app/domain/consensus.ts`, `gold.ts`, `agreement.ts`: how answers merge,
   how they are scored against gold, and whether they are categorical
   (`categoricalValue`, and in `categoricalField` where in the answer that is).
4. `app/domain/export.ts` and `template.ts`: export columns and example rows.
   A format of its own for the kind is one more row in `EXPORT_FORMATS`; the
   download route and the export page read that table.
5. `app/domain/schema-diff.ts`: which edits of the new schema are safe. If its
   answers name labels in a new place, `schemaUsage` in
   `app/models/projects.server.ts` has to count them.
6. `app/components/labeling/`: the interface, wired up in `index.tsx` and
   built from the parts in `panes.tsx`.
7. `app/domain/task-builder.ts` and `app/components/builder/kind-editor.tsx`:
   its shape in `draftShape`, its controls, and an example row for the
   preview. `app/domain/answer-diff.ts`: how two answers differ, in words,
   and what to mark in the task.
8. `app/domain/hotkeys.ts`: its keys in `INTERFACE_KEYS`, and how many label
   keys it needs.
9. `app/domain/llm-suggest.ts`: how a language model answers it, or why it
   does not (`suggesterFor`).
10. A `TaskKind` enum value and a migration, and its name in `KIND_NAMES`
    (`app/lib/format.ts`), which is keyed by that enum.
11. `tests/browser/kinds.ts`: how it is labeled and revised by hand, for the
    browser test that takes a task of each kind to the export.

12. `app/domain/work-signs.ts`: which signs of careless work make sense for it:
    what counts as one answer, what has to be read, and when two wrong answers
    are the same. The table at the top of the file says so for every kind.

TypeScript finds the places above. It does not find these, which compare
the kind with `===` or ask for one field and have to be checked by hand:

- `mainField`, `isImageKind` and `imageFields` in
  `app/domain/task-schema.ts`: which field stands for a task in lists, the
  preview and the batch search, and which fields the import checks as image
  addresses (`parseImport`).
- `pictureFields` in `app/domain/task-picture.ts` is a `switch` and is found, but
  has to name the same fields as `imageFields`.
- `TaskContext` hides `width` and `height` only for box tasks, which read
  them themselves.
- `SPLIT_MEANS` in `app/domain/work-layout.ts`: what source and answer are
  for the kind. Left out, the split layout is not split for it.
- An image kind reports a picture that did not load (`onImageFailed`).
  The interface takes no labels then, and the work, revise and review
  pages hand nothing in: Skip, or on review Send back, is the way on.
- `LabelingInterface` and `KindEditor` are switches over every kind, but a
  missing case there returns nothing and still compiles.
- What a kind asks of a row besides having its fields (`readRowData` in
  `import.ts`), and where a search looks for its text (`searchedText` in
  `app/models/task-query.server.ts`, `textCondition` on the batch page).
- `anchorChoices`, `parseAnchor` and `marksName` in `comments.ts`: what of it
  a comment can point at.
- `ALL_KINDS` and `TEXT_KINDS` in `checks.ts` and `MARKED` in
  `error-categories.ts` are lists: a kind that is not in them silently gets no
  rule checks or no error categories.
- `tests/integration/helpers.ts` creates projects with the app's own
  `KIND_TO_ENUM`, and `tests/dom/fixtures.ts` has one project of each kind
  that the page tests go through.

`categoricalValue` in `app/domain/agreement.ts` names every kind and has no
default, so a new kind does not compile until it is decided whether it gets
kappa. The quality page asks `isCategorical`, which is derived from
`categoricalValue` and is not a second list.

## Labels in a tree

`labels` of the two classification kinds is a list of names or a tree of
`{id, name, children}`. A list is read, stored, scored and exported as it was
before there were trees. `app/domain/label-tree.ts` has everything that is
asked about either: which labels can be an answer (`answerLabels`), what one is
called (`labelText`), what somebody meant (`findLabel`), what two answers share
(`sharedPart`) and the search.

- **Ids, not names.** Two branches can both have "Other". Answers, drafts,
  the content hash, webhooks and the API carry ids; people read paths. Code
  that shows a label goes through `labelText`, which gives the name back for a
  list, so nothing has to ask which of the two it has.
- **The deepest label only.** An answer never holds a branch next to something
  in it (`settleLabels`). Filters, checks and scores add the branches
  themselves: a filter or a check on "Shoes" is met by every shoe.
- **Half right** is one function, `sharedPart`, for gold scores, consensus,
  agreement and kappa. [Quality](quality.md) has the formula. Chance for the
  weighted kappa is counted per label instead of per pair of answers, or a
  project with thousands of different answers would take seconds.
- **The page** (`tree-choices.tsx`) shows one level, or what the search found,
  as one list with one tab stop. The arrows walk it, right opens a branch and
  left goes back up. Enter in the search takes the first result and never hands
  the task in. When the answer changes from outside, as with a suggestion, the
  level it is on opens. What was picked stands above with its path, since the
  list may show another branch. A live region says each step.
- **A language model** gets the tree as indented lines with the ids. One that
  suggests answers with ids; one that checks is shown the paths of the answer.

## Custom forms

The `form` kind has its schema in `app/domain/form-schema.ts`, what an answer
may be in `form-answer.ts` and its interface in
`app/components/labeling/form.tsx`. Merging and scoring are in `consensus.ts`
and `gold.ts` with the other kinds; [quality](quality.md) says how they count.

- **What is shown** is decided in one place, `shownIds`, in one pass, since a
  condition only names an earlier question. A hidden question has no value, so
  what waits for it is hidden too. Validation, drafts, consensus, gold scores
  and the interface all ask it.
- **Nothing entered yet** is a missing key, never a value: not `false`, 0, an
  empty text or an empty list. Yes/no is therefore two radio buttons and not a
  checkbox, whose empty state could mean both. An optional question that was
  answered can be cleared, which removes the key. An optional multiple choice
  with nothing ticked is the same as one that was not answered.
- **Hidden values.** The interface only passes on the values of questions that
  are shown and keeps the others to itself, so changing an answer and changing
  it back loses nothing. The server drops hidden values as well, whatever was
  posted. In a gold answer or a prediction they are an error, because nobody
  would ever see them.
- **Unfinished numbers.** What is typed into a number box and is not a number
  stays in the draft as text. It is shown again after a reload, and a submit
  refuses it. Dropping it would hand in an empty optional question in silence.
- **Keys.** The label keys answer the question that has focus, or the first
  open one, and move on to the next. Focus stays where it is before a text or
  number box, where the next digit would be typed, on a multiple choice, and on
  a rating up to 10, so that "10" does not rate two questions.
- **Pictures.** A picture that did not load locks the form like the other image
  kinds. One that an answer brought up does not: the answer can be changed. The
  page hands nothing in either way.
- **Texts.** Row fields shown as Markdown go through the sanitiser of the
  instructions, and pictures in them become links (`renderRowMarkdown`).
  Headings are moved below those of the page.

## Conversations

The `conversation` kind has its schema in `app/domain/conversation-schema.ts`,
reading turns and checking answers in `conversation.ts` and its interface in
`app/components/labeling/conversation.tsx`. [Import and
export](import-export.md) has the formats, [quality](quality.md) the numbers.

- **One reader.** `readTurns` is the only code that knows what a turn may look
  like. The import refuses what it refuses, and everything later reads the
  stored field with it again, so a row is never judged by other rules.
- **Turn numbers** count all turns from 1. They are what the page shows, what
  answers store and what comments point at. They hold because the row of a task
  is never changed after its import.
- **Nothing said yet** is a missing key, as in a form. `wrongTurn: null` is an
  answer, and so is an empty list of tags; a submission gets one for every
  turn, a draft does not.
- **One place to rate.** The ratings of the turn one is at stand in a panel that
  stays where it is, and the conversation scrolls in an area of its own to
  meet it: only that area is moved, never the page. In the split layout it is
  the left side. The order in the page is conversation, turn, whole, for
  screen readers as well, and a live region says which turn it is now.
- **Keys.** `j` and `k` go over the answers of the assistant, also where the
  answer is only looked at. Digits rate, letters set tags, and after the last
  rating of a turn nothing moves on by itself: a digit too many must not rate
  the next turn or the whole. `interfaceKeys` drops the keys of what the
  project does not ask.
- **Long chats.** A turn is a memoised component whose props keep their
  identity (`withTurn` leaves the other entries alone), so rating one of 200
  turns does not render the Markdown of the others.
- **Untrusted text.** Only what the assistant says is Markdown, through
  `renderRowMarkdown`; it can be shown as it was written. Everything else is
  plain text, with code fences set as code. A long system prompt or tool
  output is folded, and what a turn holds besides its text is shown as JSON.

## The public demo

`PUBLIC_DEMO=true` makes an installation a demo for strangers. How to run one,
what is off and the limits are in [public-demo](public-demo.md).

- **A matter of the installation.** `publicDemo()` is the only switch. With it
  on, `getCurrentUser` knows nobody outside an organisation with a
  `DemoOrganization` row that a visitor has started and that has not ended.
  With it off it knows nobody inside one: in what an earlier demo left behind
  nothing would be off. So the two never mix, whatever is in the database.
  `startPublicDemo` stops the server before that when there is an organisation
  without such a row, and it is asked again before one is made or handed out.
- **One list.** `DEMO_OFF` (`app/domain/public-demo.ts`) names what is off, and
  `offInDemo` and `refuseInDemo` (`app/lib/public-demo.server.ts`) are the only
  place that decides it. They are asked where a thing happens and not in its
  route, so a second way to it is closed too: `mailSettings`, `llmProvider`,
  `fileStorage` and `sendWebhook` answer as if nothing was set up, and the
  model functions behind webhooks, tokens, people, passwords, two-step sign-in
  and sessions answer 403. A new entry does not compile in
  `tests/integration/public-demo.test.ts` until there is a try at it. Something
  new that reaches out of the app, lets somebody in or grows without a limit
  needs an entry.
- **Pictures.** An import takes paths of this site only. The other ways to a
  picture (the instructions, a text column that a schema edit turns into a
  picture) are closed by the `Content-Security-Policy` header that
  `entry.server.tsx` sends with every page of a demo.
- **Making one.** `seedOrganisation` in `prisma/seed.ts` fills an organisation
  for `npm run db:seed` and for the demo; the demo gives its people addresses at
  `<slug>.example` and a password hash that no password fits. The row of
  `DemoOrganization` is written with the organisation and gets `readyAt` when
  the data is in. `demo-tend` keeps `DEMO_READY` of them ready.
- **Handing one out.** `startDemo` takes a ready row in one statement, under an
  advisory lock that lets starts happen one after the other, so nobody shares
  an organisation and the highest number holds. When none is ready the visitor
  is asked to try again in a minute; a request never makes one.
- **The bar** posts a role to `/try`. The organisation comes from the session
  and the person from the role (`DEMO_PEOPLE`), so there is no id to change. The
  admin is not offered.
- **What is posted** is counted in `requireUser` (`limitDemoPost`): per minute,
  for the life of the demo, and by size. `docker/server.mjs` refuses a body that
  does not say how long it is, or is longer than the largest import.
- **Removing one.** `demo-tend` runs at the end of each demo, after "End the
  demo" and after every start, and `demo-day` once a day should one be lost. It
  removes what has ended, what was ready for more than a day (its dates count
  from the day it was made) and what was left half made. `removeDemo` deletes
  in one transaction: the jobs that name something of the organisation in their
  payload, the counters of its limits, the lines of its pay runs, the
  organisation with all that cascades, and its people. The row of
  `DemoOrganization` is locked first, and without one nothing is deleted.
- **The triggers.** The audit trail, pay lines and pay runs already let go of
  their rows when the whole organisation is deleted. The lines of a closed run
  did not, since the function asked them for a column only the run has. That
  still holds for every ordinary organisation, now with a message in words.
  Only the lines of a run in an organisation with a `DemoOrganization` row can
  be deleted, and a trigger gives that row to an organisation only while it has
  no people, projects or runs, so none that is in use can become one.

## Conventions

- Domain code in `app/domain` is pure and has unit tests; it never imports
  Prisma.
- Data access lives in `app/models/*.server.ts`. Route modules call models and
  never build Prisma queries for other areas themselves.
- Every loader and action starts with `requireUser`/`requireRole` and, for
  project pages, `requireProject(current, id, capability)`, which also hides
  other organisations' projects.
- Dates are stored in UTC and shown in UTC. In raw SQL a date goes through
  `utc()` from `app/lib/db.server.ts`: a bare `${date}` is converted to the
  database session's time zone, which is wrong unless that is UTC.
- A write that ends a claim or decides a submission states the status it
  expects in its `where` and checks how many rows it changed. A form posted
  twice, or two people acting at once, then cannot undo each other.
