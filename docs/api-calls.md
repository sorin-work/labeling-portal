<!-- Made from app/domain/api-endpoints.ts. Do not edit: run `npm run docs:api`. -->

# Calls of the JSON API

Every call with its scope, its parameters and what it can answer. How they are meant to be used is in [api](api.md). The same as an OpenAPI 3.1 description, with the bodies, is served at `/api/v1/openapi.json`.

| Call                                                              | Scope  | What it does                        |
| ----------------------------------------------------------------- | ------ | ----------------------------------- |
| `GET /api/v1/projects`                                            | read   | List projects                       |
| `GET /api/v1/projects/numbers`                                    | manage | Numbers of all projects             |
| `POST /api/v1/projects`                                           | manage | Make a project                      |
| `GET /api/v1/projects/{projectId}`                                | read   | Read a project                      |
| `GET /api/v1/projects/{projectId}/settings`                       | manage | Read the settings of a project      |
| `PATCH /api/v1/projects/{projectId}/settings`                     | manage | Change the settings of a project    |
| `PUT /api/v1/projects/{projectId}/status`                         | manage | Launch, pause or archive a project  |
| `GET /api/v1/projects/{projectId}/people`                         | manage | List people with their numbers      |
| `GET /api/v1/projects/{projectId}/batches`                        | manage | List batches                        |
| `POST /api/v1/projects/{projectId}/batches`                       | import | Import a batch of tasks             |
| `GET /api/v1/projects/{projectId}/batches/{batchId}`              | read   | Read how far a batch is             |
| `PATCH /api/v1/projects/{projectId}/batches/{batchId}`            | manage | Pause, resume or prioritise a batch |
| `GET /api/v1/projects/{projectId}/batches/{batchId}/unsuggested`  | manage | List tasks without a suggestion     |
| `POST /api/v1/projects/{projectId}/batches/{batchId}/suggestions` | manage | Hand in suggested answers           |
| `POST /api/v1/projects/{projectId}/gold`                          | manage | Set gold answers                    |
| `GET /api/v1/projects/{projectId}/export`                         | read   | Download the labels                 |
| `GET /api/v1/projects/{projectId}/versions`                       | read   | List the versions of the dataset    |
| `GET /api/v1/projects/{projectId}/versions/{number}`              | read   | Read a version of the dataset       |
| `GET /api/v1/projects/{projectId}/versions/{number}/export`       | read   | Download a version of the dataset   |
| `GET /api/v1/projects/{projectId}/tasks`                          | read   | Look a task up                      |

## List projects

`GET /api/v1/projects`

The projects you can see, as on the projects page.

| Status | When                                                             |
| ------ | ---------------------------------------------------------------- |
| 200    | The projects                                                     |
| 401    | No token, or one that is unknown, revoked or expired.            |
| 403    | The token does not have the scope, or your role may not do this. |
| 429    | Too many requests with this token.                               |

## Numbers of all projects

`GET /api/v1/projects/numbers`

The page over all projects in one call: progress, pace, forecast, agreement, gold accuracy, reviews that wait, cost and what needs attention. Archived projects are not in it. Recorded in the audit trail like the download of that page. For project managers and admins.

| Status | When                                                             |
| ------ | ---------------------------------------------------------------- |
| 200    | The numbers                                                      |
| 401    | No token, or one that is unknown, revoked or expired.            |
| 403    | The token does not have the scope, or your role may not do this. |
| 429    | Too many requests with this token.                               |

## Make a project

`POST /api/v1/projects`

Makes a project as a draft. What you leave out is as on an empty “New project” form. For project managers and admins.

| Parameter         | In     | What it says                                                                                                      |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `Idempotency-Key` | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                             |
| ------ | ---------------------------------------------------------------- |
| 201    | The project                                                      |
| 200    | A repeat: what the first request made                            |
| 400    | A parameter or the body is missing or wrong.                     |
| 401    | No token, or one that is unknown, revoked or expired.            |
| 403    | The token does not have the scope, or your role may not do this. |
| 413    | The body is larger than 5 MB.                                    |
| 422    | The Idempotency-Key was used for another request.                |
| 429    | Too many requests with this token.                               |

## Read a project

`GET /api/v1/projects/{projectId}`

One project with its schema and the numbers of its overview.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The project                                                        |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## Read the settings of a project

`GET /api/v1/projects/{projectId}/settings`

The settings with an ETag that stands for exactly these. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The settings                                                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## Change the settings of a project

`PATCH /api/v1/projects/{projectId}/settings`

Changes what the body holds and leaves the rest. If-Match has to carry the ETag of the settings you read. When somebody changed them since, on the page or through the API, nothing is changed. For project managers and admins.

| Parameter           | In     | What it says                                                                                                      |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `If-Match` (needed) | header | The ETag of the settings this change goes out from.                                                               |
| `Idempotency-Key`   | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                                                 |
| ------ | ------------------------------------------------------------------------------------ |
| 200    | The settings as they are now                                                         |
| 400    | A parameter or the body is missing or wrong.                                         |
| 401    | No token, or one that is unknown, revoked or expired.                                |
| 403    | The token does not have the scope, or your role may not do this.                     |
| 404    | No such project in your organisation, or nothing by that id in it.                   |
| 409    | The new schema does not fit work that is stored. The message says what and how much. |
| 412    | The settings were changed since you read them.                                       |
| 413    | The body is larger than 5 MB.                                                        |
| 422    | The Idempotency-Key was used for another request.                                    |
| 428    | If-Match is missing.                                                                 |
| 429    | Too many requests with this token.                                                   |

## Launch, pause or archive a project

`PUT /api/v1/projects/{projectId}/status`

For project managers and admins.

| Parameter         | In     | What it says                                                                                                      |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `Idempotency-Key` | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The status                                                         |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 409    | A project with its status cannot go to that one.                   |
| 413    | The body is larger than 5 MB.                                      |
| 422    | The Idempotency-Key was used for another request.                  |
| 429    | Too many requests with this token.                                 |

## List people with their numbers

`GET /api/v1/projects/{projectId}/people`

Everybody who is on the project or worked on it, with their numbers from the quality page. Recorded in the audit trail like the download of that table. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The people                                                         |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## List batches

`GET /api/v1/projects/{projectId}/batches`

The batches of a project, the newest first, with where they stand. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The batches                                                        |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## Import a batch of tasks

`POST /api/v1/projects/{projectId}/batches`

The body is the file itself, in any format the import page takes, with the same limits: 5 MB and 5,000 rows. The whole file is imported or nothing. For project managers and admins.

| Parameter         | In     | What it says                                                                                                                                                            |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | query  | The name of the batch.                                                                                                                                                  |
| `filename`        | query  | Helps tell the format, before Content-Type.                                                                                                                             |
| `qualification`   | query  | 1 imports qualification questions.                                                                                                                                      |
| `team`            | query  | A team the batch is for, by its name.                                                                                                                                   |
| `tag`             | query  | A tag of project members the batch is for.                                                                                                                              |
| `duplicates`      | query  | Rows that are in the project already or in the file more than once: import takes them in, as without this; skip leaves them out; stop imports nothing if there are any. |
| `Idempotency-Key` | header | The same file sent again with the same key, in the same project, answers with the batch the first one made.                                                             |

| Status | When                                                                                                                           |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 201    | The batch                                                                                                                      |
| 200    | A repeat: what the first request made                                                                                          |
| 400    | A parameter or the body is missing or wrong.                                                                                   |
| 401    | No token, or one that is unknown, revoked or expired.                                                                          |
| 403    | The token does not have the scope, or your role may not do this.                                                               |
| 404    | No such project in your organisation, or nothing by that id in it.                                                             |
| 409    | The schema of the project changed while the file was read, so send it again; or there are duplicates and `duplicates` is stop. |
| 413    | The body is larger than 5 MB.                                                                                                  |
| 422    | The Idempotency-Key was used for another request.                                                                              |
| 429    | Too many requests with this token.                                                                                             |

## Read how far a batch is

`GET /api/v1/projects/{projectId}/batches/{batchId}`

Its tasks and how many of them are complete, for a script that waits for the last one. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The batch                                                          |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## Pause, resume or prioritise a batch

`PATCH /api/v1/projects/{projectId}/batches/{batchId}`

Counts from the next task anyone asks for. Tasks that are being worked on can be finished. For project managers and admins.

| Parameter         | In     | What it says                                                                                                      |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `Idempotency-Key` | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The batch                                                          |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 413    | The body is larger than 5 MB.                                      |
| 422    | The Idempotency-Key was used for another request.                  |
| 429    | Too many requests with this token.                                 |

## List tasks without a suggestion

`GET /api/v1/projects/{projectId}/batches/{batchId}/unsuggested`

The tasks of a batch that have no suggested answer and that nobody was given yet, with their data, for a model of yours to answer. Gold tasks are among them and are not marked. For project managers and admins.

| Parameter | In    | What it says                         |
| --------- | ----- | ------------------------------------ |
| `after`   | query | `next` of the answer before.         |
| `limit`   | query | How many at most; 100 when left out. |

| Status | When                                                                  |
| ------ | --------------------------------------------------------------------- |
| 200    | The tasks                                                             |
| 400    | A parameter or the body is missing or wrong.                          |
| 401    | No token, or one that is unknown, revoked or expired.                 |
| 403    | The token does not have the scope, or your role may not do this.      |
| 404    | No such project in your organisation, or nothing by that id in it.    |
| 409    | The batch takes no suggestions through the API. The message says why. |
| 429    | Too many requests with this token.                                    |

## Hand in suggested answers

`POST /api/v1/projects/{projectId}/batches/{batchId}/suggestions`

Suggested answers for tasks of a batch, as a _prediction column of an import has them. One that is not valid refuses them all. Tasks that somebody was given are skipped. For project managers and admins.

| Parameter         | In     | What it says                                                                                                      |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `Idempotency-Key` | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 200    | What was written                                                                                                                   |
| 400    | A parameter or the body is missing or wrong.                                                                                       |
| 401    | No token, or one that is unknown, revoked or expired.                                                                              |
| 403    | The token does not have the scope, or your role may not do this.                                                                   |
| 404    | No such project in your organisation, or nothing by that id in it.                                                                 |
| 409    | The batch takes no suggestions now: a language model has worked on it, or gold tasks would stand out. The message says what to do. |
| 413    | The body is larger than 5 MB.                                                                                                      |
| 422    | The Idempotency-Key was used for another request.                                                                                  |
| 429    | Too many requests with this token.                                                                                                 |

## Set gold answers

`POST /api/v1/projects/{projectId}/gold`

Sets the expected answer of tasks. A regular task becomes a gold task by it, if nobody was ever given it. All of them are set or none. Scores that were given are left alone. For project managers and admins.

| Parameter         | In     | What it says                                                                                                      |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `Idempotency-Key` | header | The same request sent again with the same key and token within 30 days gets the first answer and changes nothing. |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | What became of each task                                           |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 409    | A task cannot become gold. `errors` says which and why.            |
| 413    | The body is larger than 5 MB.                                      |
| 422    | The Idempotency-Key was used for another request.                  |
| 429    | Too many requests with this token.                                 |

## Download the labels

`GET /api/v1/projects/{projectId}/export`

The same file as on the export page. Every download is recorded in the audit trail; HEAD gets the headers only and is not. For project managers and admins.

| Parameter    | In    | What it says                                             |
| ------------ | ----- | -------------------------------------------------------- |
| `format`     | query | jsonl, csv, coco, yolo, voc, conll; jsonl when left out. |
| `scope`      | query | all: unfinished tasks too. Else finished ones.           |
| `batch`      | query | Only this batch, by its id.                              |
| `annotators` | query | email: addresses in place of pseudonyms.                 |
| `versions`   | query | yes: under which instructions work was done.             |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The file                                                           |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## List the versions of the dataset

`GET /api/v1/projects/{projectId}/versions`

The versions of the dataset, the newest first, without deleted ones. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The versions                                                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |

## Read a version of the dataset

`GET /api/v1/projects/{projectId}/versions/{number}`

One version with the schema of that day, how many tasks each part has, and which tasks were deleted since. For project managers and admins.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The version                                                        |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 410    | The version was deleted.                                           |
| 429    | Too many requests with this token.                                 |

## Download a version of the dataset

`GET /api/v1/projects/{projectId}/versions/{number}/export`

The same file as on the page of the version, and the same bytes every time. X-Missing-Tasks says how many of its tasks were deleted since. Every download is recorded in the audit trail; HEAD gets the headers only and is not. For project managers and admins.

| Parameter    | In    | What it says                                             |
| ------------ | ----- | -------------------------------------------------------- |
| `format`     | query | jsonl, csv, coco, yolo, voc, conll; jsonl when left out. |
| `part`       | query | train, validation, test; all when left out.              |
| `annotators` | query | email: addresses in place of pseudonyms.                 |
| `versions`   | query | yes: under which instructions work was done.             |
| `split`      | query | yes: the part of each task, in jsonl and csv.            |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The file                                                           |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 409    | The version is not ready yet.                                      |
| 410    | The version was deleted.                                           |
| 429    | Too many requests with this token.                                 |

## Look a task up

`GET /api/v1/projects/{projectId}/tasks`

The tasks with that external id (ids are unique within one file, so there can be more), or the one with that id. 404 when there is none. For project managers, admins and reviewers.

| Parameter    | In    | What it says                                         |
| ------------ | ----- | ---------------------------------------------------- |
| `externalId` | query | The id it was imported with.                         |
| `id`         | query | The id the portal gave it. One of the two is needed. |

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 200    | The tasks                                                          |
| 400    | A parameter or the body is missing or wrong.                       |
| 401    | No token, or one that is unknown, revoked or expired.              |
| 403    | The token does not have the scope, or your role may not do this.   |
| 404    | No such project in your organisation, or nothing by that id in it. |
| 429    | Too many requests with this token.                                 |
