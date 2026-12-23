# JSON API

An API for scripts. They can make and change projects, push batches of tasks
and steer them, set gold answers, hand in suggestions from a model of yours,
read how people do, look tasks up and fetch the labels. It lives under
`/api/v1/` and answers JSON. Pages and the API are kept apart: the API takes
a token and never the session cookie, and pages take the cookie and never a
token. Labeling and reviewing are not in it: answers come from people.

This page is the guide. Every call with its parameters and all it can answer
is in [api-calls](api-calls.md), and as an OpenAPI 3.1 description at
`/api/v1/openapi.json`, which needs no token. Both are made from what the
routes check requests with, so they say what the server does. For Python and
for a shell there is [a client](python.md) with the retries built in. Others
can be generated from the description:

```
npx openapi-typescript https://labels.example.test/api/v1/openapi.json -o labels.ts
```

## Tokens

Make a token on **Your account** (`/account`). Give it a name, tick what it
may do and say when it expires (30, 90 or 365 days, or never). The token is shown once, right after it is made. The portal keeps
only its SHA-256 and its first characters (`lp_` and eight more), which the
list shows so you can tell tokens apart. Revoke a token there when it is no
longer needed or may have leaked. Making and revoking a token is recorded in
the audit trail, without the token.

A token acts as you, with the role you have in the organisation at the time
of each request, and sees what you see on the pages: the same checks decide.
When you leave the organisation, your tokens stop working.

Clients have no part in the API: they cannot make a token, and becoming a
client revokes the tokens someone had. A request in the name of a client gets
403 on every route.

Send it in the `Authorization` header:

```
curl -H "Authorization: Bearer $LP_TOKEN" https://labels.example.test/api/v1/projects
```

What a token may do is a set of scopes. Each call needs exactly one of them,
and none contains another: a script that imports and then reads needs both.

| Scope    | Opens                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------- |
| `read`   | Projects and their progress, the label export, the task lookup. Ticked for a new token              |
| `import` | Importing a batch                                                                                   |
| `manage` | Projects, their settings and numbers, batches, gold answers, suggestions, people with their numbers |

- A scope opens nothing that your role does not. `import` and `manage` are of
  use to project managers and admins only.
- `manage` can change what people are paid. Give it to scripts you would let
  use the settings page.
- Tokens from before there were scopes can do what they could: read, or read
  and import. The scopes of a token cannot be changed; make a new one.
- Each token may make 120 requests a minute, counted for all app processes
  together. More answer
  429 with `Retry-After`.
- The list on the account page says when a token was last used, to the
  minute.

## Errors

Errors are JSON, `{ "error": "..." }`, never a redirect or a page. When a body
has problems, `errors` lists the first 20 as `{ "path", "message" }`, with
paths such as `answers.3.answer`. Bodies are checked strictly: a key the call
does not know is an error, so a typing mistake does not pass as a change.

| Status | When                                                                     |
| ------ | ------------------------------------------------------------------------ |
| 400    | A parameter is missing or wrong, or the body or file has problems        |
| 401    | No token, or one that is unknown, revoked or expired, or a cookie only   |
| 403    | The token does not have the scope, or your role may not do this          |
| 404    | No such project in your organisation (another organisation's is 404 too) |
| 405    | The wrong method; `Allow` names the right ones                           |
| 409    | It cannot be done as things stand; the message says why                  |
| 410    | The version of the dataset was deleted                                   |
| 412    | The settings changed since you read them (`If-Match`)                    |
| 413    | The body or file is larger than 5 MB                                     |
| 422    | The `Idempotency-Key` was used for another request                       |
| 428    | `If-Match` is missing on a change of settings                            |
| 429    | Too many requests with this token                                        |

Every answer has an `X-Request-Id`. When something breaks on the server (500),
give that number to whoever runs it: it is in the log.

## Sending a write again

When a connection breaks, a script cannot know whether its write arrived. Give
every write an `Idempotency-Key` (1 to 200 characters) and send the same
request again with the same key: it is done once, and the second answer is the
first one with `"repeated": true` and status 200.

- The key belongs to the token and is kept for 30 days. (The key of an import
  belongs to the project and is kept for good, see below.)
- Another body, path or `If-Match` with a used key answers 422 and changes
  nothing.
- A refused request leaves its key free: put it right and use the key again.
- Your role is asked again before an earlier answer is given out.

Every write is recorded in the audit trail with your name and the name of the
token.

## Routes

The calls below that are not marked otherwise need `manage` and the project
manager or admin role.

### `GET /api/v1/projects` (`read`)

The projects you can see, as on the projects page: `id`, `name`,
`description`, `kind`, `status`, `overlap`, `createdAt`.

### `GET /api/v1/projects/:id` (`read`)

One project with its `schema`, and `progress` with the numbers of its
overview: `tasks`, `complete`, `adjudication`, `gold`, `pendingReview`,
`activeClaims`, `skipped`.

### `GET /api/v1/projects/numbers`

The page over all projects in one call, without the archived ones. For each
project: `id`, `name`, `status`, `client`, `labels`, `tasks`, `complete`,
`answersLast7Days`, `answersByWeek`, `forecast`, `dueDate`, `due`,
`agreement`, `gold`, `waitingForReview`, `money` and `attention`. They are the
numbers of the project's own pages. Reading it is recorded in the audit trail,
like the download on the page.

### `POST /api/v1/projects`

Makes a project as a draft. `name` and `schema` are needed; everything else is
as on an empty "New project" form when it is left out. The schema is what the
settings page shows under "JSON", and the limits are those of the form. The
answer has `project`, `settings` and the `ETag` of the settings.

```
curl -X POST \
  -H "Authorization: Bearer $LP_TOKEN" \
  -H "Idempotency-Key: project-sentiment-march" \
  -d '{
    "name": "Sentiment, March",
    "schema": {
      "kind": "text_classification",
      "textField": "text",
      "labels": ["positive", "negative"],
      "multiple": false
    },
    "overlap": 2,
    "rateCents": 12
  }' \
  https://labels.example.test/api/v1/projects
```

### `GET` and `PATCH /api/v1/projects/:id/settings`

`GET` answers what the settings form holds, with an `ETag` that stands for
exactly these settings. `PATCH` changes the ones you send and leaves the
others. It needs the `ETag` in `If-Match`:

```
curl -X PATCH \
  -H "Authorization: Bearer $LP_TOKEN" \
  -H 'If-Match: "5d1c…"' \
  -d '{ "overlap": 3 }' \
  "https://labels.example.test/api/v1/projects/$PROJECT/settings"
```

- When somebody changed the settings since you read them, on the page or
  through the API, you get 412 and nothing is changed: read them again, look
  whether your change still makes sense, and send it with the new `ETag`. The
  settings page does the same for a change a script made while it was open.
- A schema edit goes through the check of the settings page. One that would
  break stored answers is refused with 409, and nothing of the request is
  saved. What an edit leaves behind is in `warnings`.
- `changed` names the settings that are different now. The answer has the new
  `ETag`.
- With new `instructions`, `instructionsNote` says what changed and
  `instructionsConfirm: true` makes people confirm the text before their next
  task. The members are notified as from the page.

### `PUT /api/v1/projects/:id/status`

`{ "status": "ACTIVE" }` launches a project, `PAUSED` pauses it and `ARCHIVED`
archives it, with the rules of the buttons on the settings page: only an
active project can be paused. `changed` is false when it was so already.

### `GET /api/v1/projects/:id/people`

The members, and everyone else who has work in the project: `userId`, `name`,
`role` (null for someone who left the organisation), `member`, `tags`,
`qualifiedAt`, and `numbers` with their row of the quality page, or null
without any work. Email addresses are not in it. Reading it is recorded in the
audit trail, like the download on the quality page. The words are explained in
[quality](quality.md).

### `GET /api/v1/projects/:id/batches`

The batches, as their list has them: `id`, `name`, `priority`, `pausedAt`,
`format`, `createdAt`, and how many `tasks` there are, are `complete`, wait
for `adjudication`, are `gold` or are `qualification` questions. `format` is
`JSONL`, `CSV`, `TSV` or `JSON`, or `TASKS` for a batch made from tasks of
other batches.

### `GET /api/v1/projects/:id/batches/:batchId` (`read`)

How far one batch is: `id`, `name`, `tasks`, `complete` and `adjudication`. It
is done when `complete` is as many as `tasks`. Gold tasks and qualification
questions are not counted. A script that imports, waits and exports needs
`import` and `read` and not `manage`.

### `PATCH /api/v1/projects/:id/batches/:batchId`

`{ "paused": true }`, `{ "priority": 10 }` (-100 to 100, higher first) or
both. It counts from the next task anyone asks for; tasks people are working
on can be finished.

### `POST /api/v1/projects/:id/gold`

Sets the expected answer of up to 200 tasks, all of them or none:

```json
{
  "reason": "Checked by two experts",
  "answers": [
    { "externalId": "rev-006", "answer": "positive" },
    { "id": "cmx2", "answer": { "labels": ["negative"] } }
  ]
}
```

A task is named by `id`, or by `externalId` when only one task of the project
has it. An answer is a full one, or short as in a `_gold` column
([import-export](import-export.md)). The `reason` goes into the history of
every task. `outcome` says for each what happened:

- `edited`: a gold task or qualification question got another expected answer,
  as on its page. Scores that were given stay as they are.
  `answersToRescore` says how many answers there are; "Rescore" on the page of
  the task works them out again.
- `made`: a regular task became a gold task.
- `unchanged`: that was the expected answer already.

A task becomes gold only while nothing would give it away, and is refused with
409 otherwise: when anybody was ever given it, also if they skipped it or let
it run out; when other tasks of its batch have a suggested answer and it has
none; and when no other open task would be left in its batch. For a task that
is complete, "Use as gold" on its page makes a copy.

### `GET /api/v1/projects/:id/batches/:batchId/unsuggested`

The tasks of a batch a suggestion can still be given for: open, without one,
and never given to anybody. `id`, `externalId` and `data`, at most `limit`
(100, up to 500), and `next`, the `after` of the next request, or null. Gold
tasks are among them and are not marked. A model that answers them without
knowing suggests as it would for any other task; do not leave out or correct
the ones you know to be gold.

### `POST /api/v1/projects/:id/batches/:batchId/suggestions`

Hands in suggested answers from a model that runs elsewhere, up to 1,000 in a
request: `{ "suggestions": [{ "id": "cmx2", "answer": "positive" }] }`, with
tasks and answers written as for gold. They are what a `_prediction` column in
an import file would have been: annotators see a suggestion marked as one, and
nothing is filled in.

- One answer that does not fit the schema refuses them all.
- A task somebody was given already is passed over and listed in `skipped`,
  since a suggestion never changes under a person. One that nobody saw is
  replaced.
- Some suggestions with none on the gold tasks would show which are gold.
  While the batch hands out tasks, a request that leaves a gold task without
  one is refused with 409. Either send all of `unsuggested` in one request, or
  pause the batch, send them in parts and resume it once `goldWithout`, the
  number of gold tasks still without one, is 0.
- A batch the portal's own language model has suggested for is refused: a
  share of it has no suggestion on purpose, to compare with. So is one whose
  gold tasks were given out without a suggestion, and a qualification batch.

```
API=https://labels.example.test/api/v1/projects/$PROJECT/batches/$BATCH
curl -X PATCH -H "Authorization: Bearer $LP_TOKEN" -d '{ "paused": true }' "$API"
curl -H "Authorization: Bearer $LP_TOKEN" "$API/unsuggested?limit=500" | your-model > suggestions.json
curl -X POST -H "Authorization: Bearer $LP_TOKEN" --data-binary @suggestions.json "$API/suggestions"
curl -X PATCH -H "Authorization: Bearer $LP_TOKEN" -d '{ "paused": false }' "$API"
```

### `POST /api/v1/projects/:id/batches` (`import`)

Imports a file as a new batch, for project managers and admins. The body is the file itself, in any format the import
page takes ([import-export](import-export.md)), with the same limits (5 MB,
5,000 rows) and the same rule: the whole file or nothing.
Where the installation [keeps pictures](files.md), rows can name files the project
has already. New ones can only be sent on the import page.

- `?name=` names the batch. `?filename=` helps tell the format, like the name
  of an uploaded file; otherwise `Content-Type` does (`text/csv`,
  `text/tab-separated-values`, `application/x-ndjson`, `application/json`).
- `?qualification=1` imports qualification questions.
- `?team=` and `?tag=` say who the batch is for, by the name of a team and by a
  tag of the project's members. Each can be given more than once, and being in
  any of them is enough. Without them the batch is for everyone. A team that
  does not exist answers 400 and imports nothing. A repeat with the same
  `Idempotency-Key` does not change who the batch is for.
- `?duplicates=` says what to do with rows that are in the project already or
  in the file more than once
  ([what counts as the same](import-export.md#rows-that-are-there-already)):
  `import` takes them in, which is also what happens without the parameter;
  `skip` leaves them out; `stop` imports nothing if there are any and answers 409.
- `Idempotency-Key: <1 to 200 characters>`: send the same upload again with
  the same key and you get the batch the first one made, with
  `"repeated": true`, and nothing is imported twice. The key belongs to the
  project, for good, and is kept with the SHA-256 of the body: a different
  file with a used key answers 422 and imports nothing. Use a new key for a
  new file.

```
curl -X POST \
  -H "Authorization: Bearer $LP_TOKEN" \
  -H "Content-Type: application/x-ndjson" \
  -H "Idempotency-Key: tasks-2026-03-01" \
  --data-binary @tasks.jsonl \
  "https://labels.example.test/api/v1/projects/$PROJECT/batches?name=March%201"
```

201 with `{ "batch": { "id", "name", "format", "tasks", "createdAt" },
"repeated": false }`, or 200 with `"repeated": true`. A file with problems
answers 400 with `errors` (the first 20 as `{ line, message }`), `more` (how
many beyond those), `unit` (`line`, or `item` for a JSON array) and
`validRows`.

Both answers, and the 409 of `duplicates=stop`, also have `duplicates`:

```json
{
  "rows": 100,
  "inProject": 4,
  "inFile": 1,
  "leftOut": 5,
  "complete": true,
  "unit": "line",
  "examples": [
    {
      "line": 7,
      "preview": "Arrived late",
      "task": { "id": "cmx2", "position": 31, "batch": "May" }
    },
    { "line": 9, "preview": "Works well", "sameAsLine": 3 }
  ]
}
```

- `rows` is every row of the file. `inProject` are those that are in the
  project already, `inFile` those that repeat an earlier row of the file and
  are not in the project. A row is in one of the two at most.
- `leftOut` is 0 unless `skip` was asked for. `batch.tasks` is `rows` less
  `leftOut`.
- `complete` is false while tasks from before are still being prepared, so
  there can be more than the counts say.
- `examples` has up to five rows of each sort. It is empty when an
  `Idempotency-Key` is repeated; the counts are those of the first time.
- With `skip`, a file whose every row is there already answers 200 with
  `"batch": null`: there was nothing to do.
- `duplicates` is null for qualification questions, which are not compared, and
  for a repeat of an upload from before there were counts.

### `GET /api/v1/projects/:id/export` (`read`)

The same file as the download on the export page, with the same parameters:
`format` (`jsonl`, `csv`, `coco`, `conll`, `yolo`, `voc`), `scope`
(`complete` or `all`), `batch`, `annotators=email` and `versions=yes`. Managers
and admins.
Every download is recorded in the audit trail; a `HEAD` request gets the
headers only and is not recorded.

```
curl -H "Authorization: Bearer $LP_TOKEN" -o labels.jsonl \
  "https://labels.example.test/api/v1/projects/$PROJECT/export?format=jsonl"
```

### `GET /api/v1/projects/:id/versions` (`read`)

The versions of the dataset, the newest first, without deleted ones: `number`,
`name`, `note`, `state` (`MAKING`, `READY` or `FAILED`), `filter` (in words, or
`null` for every finished task), `tasks`, `missing` (how many of them were
deleted since), `shares` (`train`, `validation`, `test` in percent), `takenAt`
(the moment it shows), `createdAt`, `createdBy`. `tasks` and `takenAt` are
`null` until it is ready. Managers and admins, like the next two.

### `GET /api/v1/projects/:id/versions/:number` (`read`)

One of them, with the `schema` of that day, `parts` (`part`, `percent`,
`tasks`) and `missing` as a list of `id`, `position` and `part`.

### `GET /api/v1/projects/:id/versions/:number/export` (`read`)

The version as a file, with the parameters of the download on its page:
`format`, `part` (`train`, `validation`, `test`), `annotators=email`,
`versions=yes` and `split=yes` ([import-export](import-export.md#versions-of-the-dataset)).
`X-Missing-Tasks` says how many tasks were deleted since and are not in it.
409 while the version is not ready, 410 when it was deleted. Every download is
recorded, except a `HEAD` request.

```
curl -H "Authorization: Bearer $LP_TOKEN" -o train.jsonl \
  "https://labels.example.test/api/v1/projects/$PROJECT/versions/3/export?part=train"
```

### `GET /api/v1/projects/:id/tasks?externalId=` or `?id=` (`read`)

The tasks with that external id (ids are unique within one file, so there
can be more than one), or the one with that id: `id`, `externalId`, `position`, `status`, `consensus`,
`agreement`, `completedAt`, `batchId`. Managers and reviewers, as on the task
page. 404 when there is none.

## Webhooks

Instead of asking again and again, a script can be told. An admin or project
manager adds a webhook under "Settings", then "Open the webhooks": an https
address and the events it is told about. The portal then sends a `POST` with
a JSON body to it. A webhook belongs to one project, and a project has at
most ten. Copying a project does not copy them.

### Events

| Event             | When                                                                   |
| ----------------- | ---------------------------------------------------------------------- |
| `task.completed`  | A task is complete, or the answer of a complete task changed           |
| `task.reopened`   | A task that was complete is open again: the answer sent before is void |
| `batch.completed` | The last open task of a batch is complete, or was moved elsewhere      |
| `automation`      | An automation of the project says so; it names the webhook itself      |
| `test`            | Someone pressed "Send a test"                                          |

```json
{
  "id": "115e9301-1236-4a3b-8b63-e176b85a39cb",
  "event": "task.completed",
  "occurredAt": "2026-12-22T18:49:31.121Z",
  "project": { "id": "cmx1", "name": "Product review sentiment" },
  "task": {
    "id": "cmx2",
    "externalId": "rev-006",
    "batchId": "cmx3",
    "consensus": { "labels": ["positive"] },
    "consensusSource": "majority",
    "agreement": 1,
    "answers": 2,
    "completedAt": "2026-12-22T18:49:31.121Z",
    "corrected": false
  },
  "links": { "task": "https://labels.example.test/api/v1/projects/cmx1/tasks?id=cmx2" }
}
```

- `consensus`, `agreement` and `completedAt` are what the task lookup returns.
  `consensusSource` is `majority` (merged from the accepted answers),
  `adjudicated` (a reviewer settled it) or null when the answers were split
  and there is no consensus. `answers` is the number of accepted answers.
- `corrected` is true when the task was complete before and its answer changed,
  for example after a dispute. The newest message about a task counts.
- `task.reopened` has a `task` with `id`, `externalId` and `batchId` only. It
  happens when "Annotators per task" was raised and another answer comes in.
  `task.completed` follows when the task is complete again, and so does
  `batch.completed` for its batch.
- `batch.completed` has `batch` (`id`, `name`, `tasks`, `completedAt`) and
  `links.export`. It is sent again when a batch that was done gets open tasks
  and they are completed.
- `automation` has `automation` (`id`, `name`), `trigger` (`batch.completed`,
  `task.adjudication`, `submission.sent_back`, `queue.low` or `time`), `batch`
  or `task` when it is about one, and `numbers`, such as `tasksLeft`. A name is
  what a manager typed. It needs no tick on the webhook.
- No message says who labeled or reviewed a task. Gold tasks and qualification
  questions send nothing and are not in `tasks`, so that number can be smaller
  than the number of rows imported.
- Links are full addresses when the server has `PUBLIC_URL`, and paths
  otherwise. Following them takes an API token.
- New fields and events can be added. Ignore what you do not know.

### Checking the signature

Anyone can send a request to your address, so check that it is ours. The
headers are:

| Header               | Holds                                            |
| -------------------- | ------------------------------------------------ |
| `Labeling-Event`     | The event, as in the body                        |
| `Labeling-Event-Id`  | The `id` of the body, the same at every attempt  |
| `Labeling-Signature` | `t=<seconds since 1970>,v1=<HMAC-SHA256 in hex>` |

The HMAC is over the time, a dot and the body exactly as it arrived, under the
whole secret with its `whsec_`. The secret is shown once, when the webhook or a
new secret is made. In Node:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

// body: the raw text of the request, before any JSON parsing
function isOurs(header, body, secret) {
  const [, time, given] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '') ?? [];
  if (!time || Math.abs(Date.now() / 1000 - Number(time)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
```

Refusing a time more than five minutes off keeps a recorded request from being
played back later. Each attempt is signed with its own time.

### Attempts

- Answer with a 2xx status within ten seconds. Do slow work afterwards. The
  body of your answer is not read. A redirect is not followed and counts as a
  failure.
- After a failure the message is tried again after 30 seconds, then after
  twice as long each time, up to an hour, for a day. While an address fails,
  its other messages wait as well.
- A message can arrive twice (your answer got lost) and messages can arrive
  out of order. Remember the `id`s you have handled, and keep the message with
  the latest `occurredAt` per task.
- When no request has arrived for a day, the webhook is turned off and the
  person who made it is notified. What was waiting is marked "Not sent", and
  nothing is recorded while a webhook is off: catch up with the export. "Send
  again" on the webhook's page sends one message once more, with the same `id`.
- That page lists every attempt with its status and time. Finished ones are
  removed after 30 days.

### Addresses

The address must be https and lead to a public IP address. The name is looked
up for every request, and the request goes to the address that was checked. If
the receiver is inside your own network, whoever runs the server lists its host
in `WEBHOOK_INTERNAL_HOSTS`; such a host may use plain http.

## Not here yet

Working gold scores out again, retiring gold tasks and making gold copies;
answer checks, suggestion rules, error categories, review stages, spending
limits, webhooks and automations. They are on the pages of a project.
