# Routes and permissions

All pages are server-rendered React Router routes. Pages that change data post
a form back to the same URL (the route's `action`). Scripts use the JSON API
under `/api/v1/` with a token instead, described in [api](api.md); pages take
no token and the API takes no cookie. The draft autosave of the labeling
pages and their comment panel, described at the end, `/layout-choice`, `/theme` and `/search` are the other routes that
answer JSON. The table
lists who can open each page. "Signed in" means the people who do the work:
a client is refused (403, or 404 for a project) everywhere but on the pages
that name clients.

| Path                                | What                                     | Who                                          |
| ----------------------------------- | ---------------------------------------- | -------------------------------------------- |
| `/login`, `/logout`                 | Sign in and out                          | everyone                                     |
| `/login/two-step`                   | The code after the password              | a sign-in that has passed the password       |
| `/setup`                            | The first organisation; 404 once it is   | whoever has the code from the server's log   |
| `/forgot-password`                  | Ask for a link; 404 without mail         | everyone                                     |
| `/set-password?token=`              | Set a password; 404 without mail         | whoever has a link from a mail               |
| `/try`                              | Start a demo; 404 without `PUBLIC_DEMO`  | everyone                                     |
| `/`                                 | Dashboard: your projects, stats, claims  | signed in                                    |
| `/projects`                         | Project list                             | signed in (members only see their projects)  |
| `/projects/new`                     | Create a project                         | admin, project manager                       |
| `/projects/move?project=`           | Move work over from another tool         | admin, project manager                       |
| `/projects/numbers[.csv]`           | All projects in one table, or by month   | admin, project manager                       |
| `/templates`                        | Templates: rename, remove, import        | admin, project manager                       |
| `/projects/:id`                     | Overview, instructions, start labeling   | project members, managers                    |
| `/projects/:id/instructions`        | What changed, the text; confirm it       | the same (confirm: annotators, admins)       |
| `/projects/:id/progress`            | Pace, backlog, forecast; cost and budget | reviewers, managers; the money: managers     |
| `/projects/:id/qualification`       | Qualification test                       | annotators on the project                    |
| `/projects/:id/practice`            | The practice round, your own answers     | project members, managers                    |
| `.../practice/:practiceId`          | Answer one, read why, try again          | the same                                     |
| `/projects/:id/work` (POST)         | Claim the next task                      | annotators, admins                           |
| `/work/:assignmentId`               | Label, skip, release; take the last back | the annotator who claimed it                 |
| `/projects/:id/review`              | Review queue, filters, who holds what    | reviewers, managers                          |
| `/projects/:id/review` (POST)       | Reserve the next one; release a hold     | reviewers; releasing: admin, project manager |
| `/review/:assignmentId`             | Compare, reserve, decide, or spot check  | reviewers, managers (not on their own work)  |
| `/projects/:id/disputes`            | Disputes on review decisions             | reviewers, managers                          |
| `/projects/:id/client-returns`      | Tasks the client sent back               | reviewers, managers                          |
| `.../client-returns/:returnId`      | Keep or correct one, and answer          | the same (not on their own work)             |
| `/projects/:id/disputes/:disputeId` | Uphold or overturn a disputed decision   | reviewers, managers (not who decided it)     |
| `/projects/:id/comments`            | Comment threads, open and resolved       | reviewers, managers                          |
| `/projects/:id/adjudication`        | Tasks whose answers agreed too little    | reviewers, managers                          |
| `/projects/:id/quality`             | Annotator stats, kappa, gold accuracy    | reviewers, managers                          |
| `/projects/:id/results`             | Which model won, in a comparison project | admin, project manager                       |
| `/projects/:id/audits`              | Quality audits, not the audit trail      | managers; reviewers see those they work on   |
| `/projects/:id/audits/new`          | Count what matches and draw a sample     | admin, project manager                       |
| `/projects/:id/audits/:auditId`     | Items and progress; results, ask, close  | managers; asked reviewers, without results   |
| `.../audits/:auditId/items/:itemId` | One item, its history and its findings   | the same (not on work they had a hand in)    |
| `/projects/:id/batches[/new\|/:id]` | Import, browse, gold, queue, audience    | admin, project manager                       |
| `.../batches/:id/suggestions`       | A language model's run over the batch    | admin, project manager                       |
| `/projects/:id/tasks`               | Every task: table, board, gallery        | reviewers, managers (actions: managers)      |
| `/projects/:id/tasks/:taskId`       | Submissions, consensus, adjudication     | reviewers, managers                          |
| `/projects/:id/members`             | People, tags, qualification; the clients | admin, project manager                       |
| `/projects/:id/practice-tasks`      | Practice tasks: import, who did, pay     | admin, project manager                       |
| `.../practice-tasks/new`            | Write one by hand                        | admin, project manager                       |
| `.../practice-tasks/:practiceId`    | Its right answer and explanation         | admin, project manager                       |
| `/projects/:id/export`              | Download labels                          | admin, project manager                       |
| `.../export/versions/new`           | Make a version of the dataset            | admin, project manager                       |
| `.../export/versions/:number`       | A version: download, rename, delete      | the same (delete: admins, whoever made it)   |
| `.../export/compare?from=&to=`      | What changed between two versions        | admin, project manager                       |
| `.../quality/runs`                  | Model runs, and which to compare         | admin, project manager                       |
| `.../quality/runs/new`              | Upload the answers of a model            | admin, project manager                       |
| `.../quality/runs/:modelRunId`      | A run: numbers, rename, delete           | admin, project manager                       |
| `.../quality/runs/:id/tasks?of=`    | The tasks behind a number                | admin, project manager                       |
| `.../quality/runs/compare?run=`     | Two to four runs side by side            | admin, project manager                       |
| `.../export/schedules/new`          | Let the project write exports by itself  | admin, project manager                       |
| `.../export/schedules/:id`          | One of them: files, settings, write now  | admin, project manager                       |
| `/projects/:id/activity`            | What managers changed                    | admin, project manager                       |
| `/projects/:id/settings`            | Edit, launch, pause, archive, duplicate  | admin, project manager                       |
| `/projects/:id/llm-check`           | Language model check: rules, use, try it | admin, project manager                       |
| `/projects/:id/llm-suggestions`     | Model suggestions: settings, use         | admin, project manager                       |
| `/projects/:id/webhooks[/:hookId]`  | Webhooks: add, test, follow, turn off    | admin, project manager                       |
| `/projects/:id/automations[/new]`   | Rules, proposals about people, measures  | admin, project manager                       |
| `.../automations/:automationId`     | One rule with its history                | admin, project manager                       |
| `/my-work`                          | Your submissions, feedback, corrections  | annotators                                   |
| `/my-work/:assignmentId`            | Revise or dispute work, see a gold check | the annotator who did the work               |
| `/comments`                         | Threads on your own work                 | signed in                                    |
| `/comments/:threadId`               | One thread; where notifications lead     | whoever may see the thread                   |
| `/earnings`                         | Your own pay for a date range            | whoever can be paid here (not clients)       |
| `/payouts`                          | Pay report; closed runs; close (admin)   | admin, project manager                       |
| `/payouts/lines`                    | Bonuses and corrections; make (admin)    | admin, project manager                       |
| `/people`                           | Members, roles, passwords, invitations   | admin                                        |
| `/teams`                            | Teams a batch can be for, their people   | admin, project manager                       |
| `/audit`                            | The organisation's audit trail           | admin                                        |
| `/server`                           | How the server is doing, what to do      | admin                                        |
| `/account`                          | Password, theme, sessions, teams, mail   | signed in, clients too (without tokens)      |
| `/notifications`                    | Your notifications; POST marks them read | signed in, clients too                       |
| `/files/:sealed`                    | A picture the portal keeps               | the person it was made for, with the task    |
| `/search?q=&at=`                    | What the search in the header shows      | signed in, clients too; each finds their own |
| `/client`                           | The projects of a client                 | clients                                      |
| `/client/projects/:id`              | Progress by batch, download              | clients added to the project                 |
| `.../batches/:batchId`              | Finished tasks; accept or send back      | the same                                     |
| `.../tasks/:taskId`                 | One finished task; mark it as wrong      | the same                                     |
| `.../quality`                       | Audits a manager showed to clients       | the same                                     |
| `.../questions[/:threadId]`         | Threads a manager opened; reply          | the same                                     |

The pages under `/client/projects/:id` answer 404 to everybody who is not a
client on the project, managers included: they have their own. Accepting and
sending back (`intent=accept`, `intent=send-back` with `which=marked` or
`which=all`, and `comment`) post the `round` the page was drawn for and get 409
when somebody decided meanwhile. `intent=mark` with a `note` and
`intent=unmark` on the page of a task are seen by clients only until the batch
is sent back. `/projects/:id/client-returns/:returnId` takes `intent=keep` or
`intent=correct` with the `answer`, both with a `reply` the client reads: 409
when it is settled already, 403 for someone who may not settle it.
`intent=keep-rest` with a `batchId` on the list is for managers. On the members
page `client-add` and `client-remove` take a `userId`, and `client-export`
takes `allowed=yes` or `no`; `client-show` and `client-hide` on the page of an
audit show its result to the clients. How it works is in
[architecture](architecture.md#access-for-clients).

`/forgot-password` answers 200 with `sent` for every email address, 400 for
something that is none and 429 past the limits. `/set-password` answers 410
when the link does not work (any more), and otherwise leads to `/login`; it
never signs anybody in. With mail on, `/people` also takes `intent=add` with
`how=invite` and no password, `intent=invite` with a `userId`, and
`intent=mail-hour` with `hour`; `/account` takes `intent=mail` with a
`mail:<kind>` (`now`, `daily` or `off`) per kind of notification.

`/try` takes `intent=start`, `switch` with a `role` (`PROJECT_MANAGER`,
`ANNOTATOR`, `REVIEWER` or `CLIENT`, within the visitor's own organisation) and
`end`. A start answers 429 past the limit of the client address, and 503 when
as many run as it holds or none is ready. In a demo `/login` leads there, and
what is off answers 403. See [public-demo](public-demo.md).

The project's rule checks are saved on the settings page by a form of their
own (`intent=checks`, the list as JSON in `checks`), which answers 400 with
`checkErrors` when a check is not right. Handing in work on
`/work/:assignmentId` and `/my-work/:assignmentId` answers 422 with `refused`,
the list of findings, when a check stops it; nothing about the work has
changed then. `intent=submit-anyway` with `seenWarnings` (the keys of the
warnings on the page) hands it in over exactly those.

`/projects/:id?from=1&to=3` opens the overview with those two versions of the
instructions compared. `/projects/:id/instructions` takes `intent=confirm` with
the `version` that was on the page, and answers with `error` when a newer one
came meanwhile; `?for=<assignment>` starts the comparison at the version that
piece of the person's own work was made under and leads back to it.
`intent=stop-asking` lifts the confirmation (admins and project managers). The
settings form takes `instructionsNote` and `instructionsConfirm=on`, which count
only when the text changed.

Saving the settings form answers 400 with `errors.schema` when the schema
edit would break stored work, and saves nothing from that post. The rules are
in [architecture](architecture.md#changing-the-schema-once-work-exists).
The loader of the settings page also returns `previewTasks`, up to five rows
of the project for the preview of the task builder. The preview itself posts
nothing.

`/projects/:id/llm-check` takes `intent=save` and `intent=try`. A try runs the
rules in the form over up to ten reviewed submissions and saves none of the
form. It answers 409 while the last try runs, without a key, and when nothing
was reviewed yet. The verdicts themselves are on `/review/:assignmentId` and
the task page, for reviewers and managers and never on their own work; no page
or answer an annotator gets mentions them.

`/projects/:id/batches/:batchId/suggestions` takes `intent=start` with
`tokenLimit` and `tasks`, the number of tasks the page showed, `intent=stop`
with `runId`, and `intent=continue` with `runId` and a `tokenLimit` that counts
from the start of the run. It answers 409 with the reason when a run cannot
start: switched off, no key, a kind with pictures, a run that is going, more
tasks than `tasks`, or gold tasks that were handed out without a suggestion.
`?again=yes` plans a run that also asks again about what an earlier one
suggested and nobody was handed.

`/projects/:id/export/versions/new` takes the filter of the task table in its
address and in the form, with `name`, `note`, `requestKey` and, for the first
version of a project, `train`, `validation` and `test`. It answers 400 when no
finished task matches and 409 when somebody else made the first version
meanwhile with other shares. `/projects/:id/export/versions/:number` takes
`intent=rename`, `delete` and `retry` (409 unless it failed). A deleted version
answers 410 with who deleted it, on every address. The comparison takes
`show=changed`, `added`, `gone` or `details`, and `page`.

`/projects/:id/quality/runs/new` takes `name`, `note`, `target` (`project`,
`batch:<id>` or `version:<id>`), `requestKey` and the `file`; `?batch=` and
`?version=` in the address choose the target. It answers 400 for a file that
cannot be read, 409 for a name that is taken and 413 above 20 MB. A run takes
`intent=rename`, `delete` and `retry` (409 unless it failed). `of` is a slice as
in `domain/model-run-slices.ts`, `["wrong"]` when left out. In the task table
`intent=plan-move` and `move` take `target=new` with `newBatch`, the name of a
batch to make.

`/projects/:id/export/schedules/new` takes the filter of the task table in its
address, and in the form as one field, `filter`, next to `batch`, `name`,
`format`, `content` (`complete`, `new` or `all`), `annotators`, `versions`,
`days` (`every`, `workdays`, `1` to `7`, `month` or `never`), `dayOfMonth`,
`hour`, `keepDays` and `requestKey`. The page of one takes the same with
`intent=save` and the `version` it was opened with (409 when somebody changed it
meanwhile), and `intent=write` with a `requestKey`, `switch` with `on=yes` or
`no`, `start-over` and `remove`. Without a storage for files, making one, writing
and turning on answer 409.

The review stages are saved with `intent=stages`: `stages` (how many),
`base` (the list the form started from, as the loader gave it), and per stage
`key.N`, `name.N`, `who.N` (`reviewers`, `managers` or `people`), `people.N`
(repeated), `share.N` and `sendBack.N` (`annotator` or `previous`). It answers
400 with errors per stage, and 409 with `stages.plan` when the save would move
unfinished work or leave a stage without people: the same form with `agree`
set to the plan's saves it. 409 with `stages.stale` means that someone else
saved first. The review queue takes `?stage=`, a stage's key, and a decision
posts `stage` and `sendBack` as the page showed them.

`/projects/:id/webhooks` takes a POST with `url` and `events` and answers with
`made`, which holds the secret, once. It answers 400 for an address or events
that are not right, 409 at ten webhooks and 503 without `TOTP_KEY`. The page of
one webhook takes `intent=save`, `on`, `off`, `test`, `secret`, `delete`, and
`again` with a `messageId`, which answers 409 when that message is waiting or
has arrived.

`/projects/:id/automations` takes `intent=on` and `off` with an `automationId`,
`accept` and `decline` with a `proposalId`, and `end-hold` with `userId` and
`kind`. A decision that comes second changes nothing and says so. The form of an
automation posts `name`, `enabled` and the rule as JSON in `rule`, and gets 400
with `errors` by place when something in it is not right; the page of one also
takes `intent=remove`. `?example=` on the page for a new one fills in a start.

The settings page takes `intent=model-columns` with `modelA` and `modelB`, the
columns that say which model wrote each side; both empty takes them away. The
results page and its CSV read one condition from `field`, `op` and `value`, as
the task table does.

`/projects/:id/uploads` takes the files of an import, for managers and from a
page of this site: POST `{ name, bytes }` as JSON answers `{ ok, id, address }`,
the browser PUTs the file to `address`, and the import form posts the ids in
`uploads`, separated by spaces. DELETE `{ id }` removes one. With a folder as
storage the address is `/uploads/:id` with a date and a signature, which takes
exactly the announced number of bytes; with a bucket it is the bucket's.
`/files/:sealed` needs `until` and `sig` from the page that showed the task, and
answers 410 once it has run out and 404 for everything else that is wrong.
`/files/:sealed/again` answers `{ address }`, a new one, while the person may
still see the task. See [files](files.md).

The settings page also takes `intent=limits` with `dueDate` (a day, UTC) and
`budget` (an amount), both optional; empty takes the limit away.
`intent=sorting` with `clientName` and `ownLabels` (commas between them) saves
under what the project is listed, or answers 400 with `sortingErrors`.

`/projects/numbers` takes `status` (`current` without it, a status or `all`),
`client`, `label`, `group` (`client` or `label`), `sort` and `dir=desc`; what it
does not know is as if it were not there. `by=month` has the organisation by
month, the last twelve, or all of them with `months=all`. The CSV takes the
same address. A POST with `intent=columns` and a `column` for each one keeps
the choice for the person.

`intent=template` with `name` and `description` saves the project's setup as a
template of the organisation, or answers 400 with `templateErrors`.

`/projects/new?template=` takes the id of a template, or the name of one that
comes with the app (`app-chat-rating`), and fills the form from it. That is a
GET and creates nothing. A template that is gone, or that is another
organisation's, answers 404 with the empty form. The form posts `template`,
`carried` (the settings it has no field for, as JSON) and `carry` (which of
them to take); all three are read like any other input.

`/templates` takes `intent=import` with a `file` of at most 2 MB and an
optional `name`, `intent=change` with `templateId`, `name` and `description`,
and `intent=remove` with `templateId`. A file with a problem answers 400 with
all of its `problems` and stores nothing.

`/projects/:id/progress` loads no amount, and not that there is a budget, for
someone without the `viewPayouts` capability.

`/projects/:id/audits/new` takes the filters `batch`, `annotator`,
`reviewer`, `from` and `to` in the address and counts what matches. An
audit takes `intent=ask` and `take-off` with a `userId`, and `intent=close`,
which needs `partial=yes` while items are open. An item takes `intent=save`. A
save that comes after the close, after somebody else's save or from an old
form gets 409, and one on work the person had a hand in 403. A reviewer who
was not asked gets 403 on the audit.

`/audit` takes `person`, `action`, `project`, `from`, `to` (days in UTC,
both included; no dates means all of them) and `page`. Every read names the
admin's own organisation, so a filter with another organisation's id finds
nothing. `/projects/:id/activity` shows one project's entries in pages to the
managers of the project.

`/earnings` takes no person from the request. Whose earnings it shows comes
from the session, so nobody can open someone else's. It needs the
`viewEarnings` capability and answers 403 without it.

`/payouts/lines` takes POSTs from admins only. `intent=make` takes `userId`,
`direction` (`add` or `take`), `amount` without a sign, `reason`, an optional
`projectId` and `day`, and the `requestKey` of the form. The same form again
makes nothing new, and the same key with other values gets 409.
`intent=approve`, `decline` and `withdraw` take a `lineId` and answer 409 when
the line was decided in the meantime. `intent=limit` takes the `limit` over
which a line needs a second admin; empty is never. `?correct=<lineId>` starts
the form with the opposite of a line.

`/projects/:id/tasks` keeps all of its state in the address: `show` (`board`
or `gallery`, else the table), `q`, `batch`, `status`, `stage` (`open`,
`in_progress`, `in_review`, `sent_back`, `adjudication`, `complete`), `purpose` (`regular`, `gold`, `retired`, `qualification`), `review`,
`annotator` and `label` (each can be repeated), `min` and `max` agreement in
percent, `date` (`changed`, `imported`, `submitted`, `completed`) with `from`
and `to`, `field`/`op`/`value` for fields of the imported row, `sort`, `dir`,
`col` for the columns, `after` or `before` for the page and `view` for the
saved view it came from. A project without pictures has no gallery and shows
the table for it. Its POSTs are `view-create`, `view-update`,
`view-details` and `view-delete` for saved views, for everyone who may open
the page by the rules in [architecture](architecture.md#the-task-table);
`plan-move`, `move`, `plan-gold` and `gold` for managers; and `plan-export`
for those who may export. `move` and `gold` answer 409 with a new plan when it
is not the one that was confirmed.

The task page also takes what a manager does to a gold task as POSTs: change
the expected answer, rescore, retire or bring back, and use a completed task
as gold. Only admins and project managers may send them. Reviewers see on that
page that a task is gold and how each answer scored, not the expected answer.
Admins and project managers can also release a claim listed under "Claims"
(`intent=release-claim` with the `assignmentId`). The confirmation says how
long the claim has run, whether a draft is lost and whether its time is paid.
The annotator's open page then answers "This task is no longer yours" on
submit, and its draft saves get 409 `not_active`.
The search on the batch page also finds a task by the reference an annotator
quotes from the work page, and so does the one on the task table.

## Downloads and probes

These are resource routes that return files or JSON instead of pages.

| Path                                                                     | Returns                                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `GET /healthz`                                                           | `{"status":"ok","database":"ok"}` or 503                                 |
| `GET /metrics`                                                           | Numbers for Prometheus; needs `METRICS_TOKEN`, 404 without the setting   |
| `GET /projects/:id/download?format=&scope=&batch=&annotators=&versions=` | Label export as a stream: `jsonl`, `csv`, `coco`, `yolo`, `voc`, `conll` |
| `GET /projects/:id/example?format=csv\|jsonl`                            | Example import file for the project's schema                             |
| `GET /client/projects/:id/download?format=&batch=`                       | Finished labels for a client, where the project allows it, or 403        |
| `GET /projects/:id/export/files/:fileId?part=`                           | A file a scheduled export wrote (admins, project managers); 410 if gone  |
| `GET /projects/:id/quality.csv`                                          | Annotator quality table                                                  |
| `GET /projects/:id/results.csv?table=models\|pairs`                      | Results by model, with the filter of the page (admins, project managers) |
| `GET /projects/:id/audits/:auditId/results.csv`                          | Quality audit, one row per item (admins, project managers)               |
| `GET /payouts/export?from=&to=`                                          | Pay CSV: a row per person, project, rate; reviews; pay lines             |
| `GET /payouts/runs/:runId/export`                                        | The CSV of a closed pay run, read from its copied lines                  |
| `GET /audit/export?person=&action=&project=&from=&to=`                   | Audit CSV with the filters of `/audit`, oldest first (admins)            |
| `GET /templates/:templateId/export`                                      | A project template as a JSON file, without its rate (managers)           |

Projects from another organisation answer 404, not 403, so their ids cannot
be probed.

## Draft autosave

The work page and the revise page save the answer in progress with `fetch`
while someone is working. These two routes only take a POST and answer with
JSON. Only the annotator the assignment belongs to can use them.

| Path                                | Saves                                         | Allowed while                         |
| ----------------------------------- | --------------------------------------------- | ------------------------------------- |
| `POST /work/:assignmentId/draft`    | The draft and the working time of a claim     | the claim is active and not timed out |
| `POST /my-work/:assignmentId/draft` | The changes in progress to a sent-back answer | the submission is sent back           |

Form fields: `draft`, a JSON object of at most 200 KB, and for a claim
`activeSeconds`. A claim can be saved without `draft`: the stored draft then
stays as it is and only the working time is updated. The draft is not checked
against the task schema, because an unfinished answer is not a valid one yet.

| Status | Body                                           | When                                     |
| ------ | ---------------------------------------------- | ---------------------------------------- |
| 200    | `{"ok":true}` (a claim adds `draftSeconds`)    | saved                                    |
| 400    | `{"ok":false,"error":"malformed"}`             | `draft` is not a JSON object             |
| 413    | `{"ok":false,"error":"too_large"}`             | `draft` is over 200 KB                   |
| 404    | `{"ok":false,"error":"not_found"}`             | no such assignment, or not yours         |
| 409    | `{"ok":false,"error":"not_active"}`, `expired` | submitted, skipped, released or too late |
| 403    | `{"ok":false,"error":"cross_origin"}`          | the request came from another site       |

Without a session the answer is the usual redirect to the sign-in page. The
`Origin` header (or `Referer` without it) has to be this app's own origin, the
same rule React Router applies to page actions.

## Comment threads

The comment panel of the work, revise, review and task pages and of
`/comments/:threadId` talks to one route with `fetch`, so that a comment never
submits or reloads the page it is written on.

`GET /comment-threads` takes one of `assignmentId`, `taskId` or `threadId` and
answers with the threads the signed-in person may see there. A `taskId` is
for reviewers and managers. `POST /comment-threads` takes a form with `intent`:

| `intent`            | Other fields                                                                     | Who                                                            |
| ------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `open`              | `assignmentId` or `taskId`, `body`, `key`, `anchor` (JSON), `letGo=1` to release | the annotator on their work; reviewers on submissions or tasks |
| `reply`             | `threadId`, `body`, `key`                                                        | whoever sees the thread                                        |
| `edit`              | `commentId`, `body`                                                              | the author, for ten minutes                                    |
| `resolve`, `reopen` | `threadId`                                                                       | reviewers, managers; annotators on what they asked             |
| `remove`            | `commentId`                                                                      | admins, project managers                                       |
| `open-to-clients`   | `threadId`                                                                       | admins, project managers, not on their own work                |
| `close-to-clients`  | `threadId`                                                                       | admins, project managers                                       |

`key` is made by the page for each comment, 16 to 64 letters, digits or
hyphens. The same key from the same person again answers with the comment it
made the first time. The answer holds the thread as it is now and `unknown`,
the words after an `@` that named nobody who can see it.

| Status | `error`                                        | When                                                                             |
| ------ | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| 400    | `invalid`, `unknown_intent`                    | an empty or long text, no `key`, an `anchor` that does not exist                 |
| 403    | `forbidden`, `not_author`, `cross_origin`      | not theirs to do, or a request from another site                                 |
| 404    | `not_found`                                    | no such thread, task or submission, or one the person may not see: the same body |
| 409    | `too_late`, `removed`, `full`, `not_submitted` | see the message                                                                  |
| 429    | `limited`, with `Retry-After`                  | more than 30 comments and edits in ten minutes                                   |

## The view of the labeling page

`POST /theme` keeps whether the signed-in person, a client too, wants the pages
light or dark: `theme` is `SYSTEM`, `LIGHT` or `DARK`, anything else is a 400.
Opening the address leads to `/account`.

`POST /layout-choice` keeps how the signed-in person wants the labeling page
to look for one labeling kind. It takes no person and no project: it is
always their own choice. Fields: `kind` (as in the task schema), `layout`
(`STANDARD`, `FOCUS`, `SPLIT`, `WIDE`, or empty to follow the project),
`textSize` (`NORMAL`, `LARGE`, `LARGEST`) and `density` (`COMPACT`,
`COMFORTABLE`, `SPACIOUS`). It answers `{"ok":true}`, or 400 with
`{"ok":false,"error":"..."}` for a value it does not know, and has the same
rule about the origin as the draft autosave.
