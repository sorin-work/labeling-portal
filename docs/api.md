# JSON API

A small API for scripts: list projects, push a batch of tasks, fetch the
labels and look a task up. It lives under `/api/v1/` and answers JSON. Pages
and the API are kept apart: the API takes a token and never the session
cookie, and pages take the cookie and never a token.

## Tokens

Make a token on **Your account** (`/account`). Give it a name, say whether it
may write (import batches) and when it expires (30, 90 or 365 days, or
never). The token is shown once, right after it is made. The portal keeps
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

- A read-only token can call every `GET` route and nothing else.
- Each token may make 120 requests a minute, counted for all app processes
  together. More answer
  429 with `Retry-After`.
- The list on the account page says when a token was last used, to the
  minute.

## Errors

Errors are JSON, `{ "error": "..." }`, never a redirect or a page:

| Status | When                                                                     |
| ------ | ------------------------------------------------------------------------ |
| 400    | A parameter is missing or wrong, or the file has problems (see below)    |
| 401    | No token, or one that is unknown, revoked or expired, or a cookie only   |
| 403    | A read-only token on a write, or your role may not do this               |
| 404    | No such project in your organisation (another organisation's is 404 too) |
| 405    | The wrong method: reads are `GET`, the upload is `POST`                  |
| 409    | The project's schema changed while the file was read; send it again      |
| 409    | The version of the dataset is not ready yet                              |
| 410    | The version of the dataset was deleted                                   |
| 413    | The file is larger than 5 MB                                             |
| 422    | The `Idempotency-Key` was used for another file                          |
| 429    | Too many requests with this token                                        |

## Routes

### `GET /api/v1/projects`

The projects you can see, as on the projects page: `id`, `name`,
`description`, `kind`, `status`, `overlap`, `createdAt`.

### `GET /api/v1/projects/:id`

One project with its `schema`, and `progress` with the numbers of its
overview: `tasks`, `complete`, `adjudication`, `gold`, `pendingReview`,
`activeClaims`, `skipped`.

### `POST /api/v1/projects/:id/batches`

Imports a file as a new batch. Needs a token that may write and the project
manager or admin role. The body is the file itself, in any format the import
page takes ([import-export](import-export.md)), with the same limits (5 MB,
5,000 rows) and the same rule: the whole file or nothing.

- `?name=` names the batch. `?filename=` helps tell the format, like the name
  of an uploaded file; otherwise `Content-Type` does (`text/csv`,
  `text/tab-separated-values`, `application/x-ndjson`, `application/json`).
- `?qualification=1` imports qualification questions.
- `?team=` and `?tag=` say who the batch is for, by the name of a team and by a
  tag of the project's members. Each can be given more than once, and being in
  any of them is enough. Without them the batch is for everyone. A team that
  does not exist answers 400 and imports nothing. A repeat with the same
  `Idempotency-Key` does not change who the batch is for.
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

### `GET /api/v1/projects/:id/export`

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

### `GET /api/v1/projects/:id/versions`

The versions of the dataset, the newest first, without deleted ones: `number`,
`name`, `note`, `state` (`MAKING`, `READY` or `FAILED`), `filter` (in words, or
`null` for every finished task), `tasks`, `missing` (how many of them were
deleted since), `shares` (`train`, `validation`, `test` in percent), `takenAt`
(the moment it shows), `createdAt`, `createdBy`. `tasks` and `takenAt` are
`null` until it is ready. Managers and admins, like the next two.

### `GET /api/v1/projects/:id/versions/:number`

One of them, with the `schema` of that day, `parts` (`part`, `percent`,
`tasks`) and `missing` as a list of `id`, `position` and `part`.

### `GET /api/v1/projects/:id/versions/:number/export`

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

### `GET /api/v1/projects/:id/tasks?externalId=` or `?id=`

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

Scopes beyond read-only.
