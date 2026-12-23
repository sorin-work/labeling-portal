# labeling-portal

A work portal for data-labeling teams. Project managers set up projects with
instructions and a task schema, import tasks, and watch quality and pay;
annotators claim tasks from a queue and label them; reviewers approve, send back
or fix the work.

- **Organisations and roles**: admin, project manager, reviewer, annotator and
  client, with every project scoped to its organisation
- **Projects**: Markdown instructions with live preview, a task schema,
  annotators per task (overlap), time limit, review of everything, of a
  sampled share or of nothing, pay rate. The schema can still be edited once
  work exists: edits that would break stored answers are refused, and the
  form says why before the save
- **Versions of the instructions**: every change is kept, with who, when and a
  line on what changed, and any two versions can be compared line by line. A
  manager can ask annotators to confirm a change; they get no new task before
  they have, while tasks they hold and work that was sent back go on. Every
  submission keeps the version it was made under, reviewers see when that is an
  older one, and the export can carry it
- **Visual task builder**: put the page annotators work on together without
  JSON. For custom forms a palette, a page and the properties of each part,
  by drag and drop, buttons or keys; for the other kinds lists of labels,
  entity types with colours, their attributes, rubric dimensions and what to
  ask about a conversation. A tree of labels is written as indented lines or
  comes from a CSV. A preview beside it can be tried out on an example or on a
  task of the project, with undo and redo and the JSON one tab away
- **Project templates**: save a project's setup (task page, instructions,
  settings, checks, review stages and rate) and start the next one from it. Ten come with
  the app, from chat response rating to objects in street scenes, each with
  instructions and an example to try. Picking one fills the form of a new
  project and creates nothing yet. Templates go to another organisation as a
  JSON file, which never holds rates, people, dates or budgets and is checked
  like the form when it comes in
- **Seven labeling interfaces**: text and image classification (single or
  multi-label), named-entity span highlighting, pairwise response comparison
  with a rubric (A vs B preference, 1-5 scores per dimension for both sides,
  written rationale), bounding boxes on images, rated conversations and custom
  forms
- **Labels in a tree** for text and image classification: up to 2,000 labels in
  8 levels. Annotators see one level at a time, the keys 1 to 9 pick what is on
  the screen, and a search finds a label on any level. A project can let an
  answer stop at a branch. The right branch with the wrong label counts in
  part in agreement and gold scores, with the exact match next to it, and the
  export has the whole path
- **Rated conversations**: chats with a model, with system prompts, tool calls
  and code. Every answer of the assistant gets ratings and tags and can be
  rewritten; the chat as a whole gets the turn where it went wrong and ratings
  of its own. Each part can be left out. Consensus and agreement are worked
  out turn by turn
- **Custom forms**: a page put together from texts, Markdown, code and
  pictures of the task and from questions (single and multiple choice, rating,
  yes/no, text, number), in sections of one or two columns. A question can
  wait for an earlier answer. Forms go through the queue, review, consensus,
  gold scores and export like every other kind
- **Keyboard shortcuts** for every action: a key for each label (1 to 9, 0,
  then letters), a rubric that can be typed, keys for skipping, reviewing and
  fixing, and a list of them behind `?` on every labeling page
- **Layouts for the labeling page**: standard (instructions beside the task),
  focus (only the task, `e` shows the instructions), split (source left, answer
  right) and wide. A project has a default and can lock it; annotators choose
  their own per labeling kind, with text size and spacing, and it follows
  their account. Switching keeps the answer, its undo history and the zoom
- **Attributes on boxes and entities**: a label can ask for more about each of
  its objects, with yes/no, one of several or a short text: half hidden, seen
  from the front, the number on the plate. They are asked beside the object,
  right after drawing when an answer is required, and all of it works from the
  keyboard. Consensus takes the most given value, and agreement and gold count
  them apart from the places. COCO, Pascal VOC, JSON Lines and CSV carry them
- **Undo and redo** for entity spans and boxes (Ctrl+Z, Ctrl+Shift+Z)
- **Box editing**: move and resize boxes by dragging or with the arrow keys,
  zoom and pan the image, undo and redo. Reviewers and managers get the same
  zoomable picture without the editing
- **Search and a command menu**: Ctrl+K (Cmd+K on a Mac) or the button in the
  header opens one field on every page. It goes to pages, projects, batches,
  templates and people, to a task by its number or id and to a submission by
  the reference an annotator quotes, and offers what can be done here, such as
  "Next task" or "Pause this project". Everybody finds only what they may open
- **Accessible**: every labeling action works from the keyboard, entity spans
  included; radio groups are real radio groups; focus moves to the next task
  and changes are said aloud for screen readers; text meets 4.5:1 contrast.
  axe runs over the main pages in the tests
- **Light and dark**, or as the system has it: everybody chooses for
  themselves, on the account page or in the search. Pictures in tasks look the
  same in both
- **Import** CSV, TSV, JSON Lines or a JSON array into batches. A file goes
  in completely or not at all, with the lines that failed listed; example
  files and gold answers in a `_gold` column. Rows that are in the project
  already, or in the file twice, are noticed, and you choose: leave them out,
  take them in or stop
- **Moving over**: finished work from Label Studio, COCO, YOLO, CoNLL or a
  data set from Hugging Face. The page makes the schema from the file, shows
  what comes over and lists what does not, line by line. The answers count as
  results and for nobody's pay or scores ([docs/moving-over.md](docs/moving-over.md))
- **Private pictures**: with a folder or an S3-compatible bucket set up, an
  import can bring its pictures in a zip. Only people who may see a task get
  its picture, at an address that runs out after minutes, and the pictures go
  with their batch ([docs/files.md](docs/files.md))
- **Task queue**: claim the next task, time limits with automatic release of
  abandoned claims, up to three extensions per claim, skip with a reason,
  release.
  Managers give batches a priority or pause them, can shuffle the order for
  each annotator, can space gold tasks out ("about one in every N"), can set
  a daily task limit per person and can release a claim someone walked away
  from
- **Teams and tags**: a batch is for everyone on the project, or only for
  certain teams, people with a tag ("french", "medical") or people by name.
  Managers see which batches the people they are for cannot finish, and why.
  Work that was started is finished and paid, whoever the batch is for by then
- **Suggested answers**: a `_prediction` column in an import, or a project
  rule (keyword or phrase lists) that runs after the import, suggests an
  answer. Annotators see it as a suggestion and take it or not; it never
  counts as an answer
- **Suggestions from a language model**, off by default: Claude reads the
  tasks of a batch and suggests an answer for each. A manager sees the number
  of tasks, the tokens and the price beforehand and sets a limit at which the
  run stops. A share of the tasks gets no suggestion on purpose, and the
  quality page compares the two groups. See
  [Language model](#language-model)
- **Checks before a submission**: simple rules a manager sets without writing
  JSON (working time, length of a text, words that must not be used, repeated
  text, the same text as last time, a label that needs something else, the
  number of entities or boxes). Each blocks the submission or warns; work
  handed in over a warning shows it to the reviewer, and the quality page
  counts how often each check fired and was ignored
- **Drafts**: the answer in progress and its working time are saved to the
  server while an annotator works, so a reload or a closed tab loses nothing.
  For two minutes after "Submit and next" the annotator can take the last
  task back and revise it, while no reviewer has looked at it
- **Review**: approve, send back with feedback, or fix the answer; QA scores
  1-5; annotators revise sent-back work and see corrections. "Start reviewing"
  reserves a submission for one reviewer, for 15 minutes and for as long as
  they keep working on it, so two reviewers never work on the same one. The
  reviewer can let go of it sooner, and a manager can release it
- **A view for reviewing**: the task with the answer, what is known about it
  beside it (earlier rounds with their feedback, time spent, how the
  annotator's other work went, the instructions), and a decision bar that
  stays in sight. Revised work opens with what changed since it was sent
  back; it can also be compared with the suggestion or with another accepted
  answer, which stays closed until the reviewer opens it. The queue is a strip
  on the same page, with filters for annotator, batch and why the work was
  picked
- **Categories for what was wrong**: when a reviewer sends work back, fixes it
  or finds something in a spot check, they can pick from a short list, with
  keys. Each project has its own list, and a setting to require a category.
  Annotators see them with the feedback and added up on "My work"; the
  quality page counts them by annotator and by week. Quality audits use the
  same list
- **Review sampling**: review a share of the work instead of all of it. New
  annotators and annotators with low gold accuracy are always reviewed.
  Reviewers can spot check work that was accepted unseen: a score, a verdict
  and feedback, counted apart and changing nothing about the work
- **Review stages**: up to three reviews in order, each with a name, the people
  who do it, the share of the work it looks at, and where it sends work back:
  to the annotator or to the stage before. Nobody reviews the same work twice,
  and it is accepted and payable when it leaves the last stage. Changing the
  stages shows first what happens to the work that is in them
- **Language model check**, off by default: a manager writes rules in plain
  words, and Claude holds each submission (or a share of them) against them.
  Reviewers see a verdict and a reason per rule. A verdict never approves,
  sends back or changes pay; at most it lists work accepted unseen for a spot
  check. With a daily limit, token totals, and "Try it" on reviewed work. See
  [Language model](#language-model)
- **Disputes**: an annotator can contest a send-back or a correction within a
  time limit set on the project. Someone other than the reviewer upholds or
  overturns the decision, and an overturned decision is undone everywhere it
  counted
- **Comments on tasks**: an annotator who is stuck asks right next to the
  task, about the whole of it, a field, an entity or a box, and keeps the task
  or lets it go. Reviewers and managers answer there, comment on submissions
  or talk among themselves; `@name` tells someone. Annotators only see threads
  on their own work, and open threads are listed on the project's Comments tab
- **Low agreement**: with an agreement threshold set on the project, a task
  whose answers agree less gets extra annotators (up to three), then goes to
  an adjudication list where a reviewer who did not label it picks or gives
  the final answer, with a reason. Off by default
- **Quality**: per-annotator reviewed share, approval rate, QA score, gold
  accuracy, speed and throughput; Cohen's and Fleiss' kappa; consensus answers
  per task
- **Results by model**: a project that compares two answers can name the
  columns of its import file that say which model wrote each side. Those are
  hidden from everyone who judges, and a page for managers shows wins, losses
  and ties for each pair, mean scores and an order with a range for each
  place, for all tasks or a part of them, with a CSV
- **Progress, forecast and cost**: answers per day, what is left by stage, how
  long work waits for review, the median time per task, and a range of dates
  for the end from the pace of the last two weeks, or the reason why there is
  none. Managers also see the cost so far, which is what the pay report says,
  and an estimate of the total. An optional due date and budget per project
  send the managers one notification when the forecast passes them
- **All projects in one table** for managers: how far each is, answers in the
  last seven days, a small line for eight weeks, the end, agreement, gold
  accuracy, reviews that wait, cost against budget and what needs attention.
  It sorts, filters and adds up by client or by labels of your own, and
  remembers which columns you want. The same page has the organisation by
  month: tasks, answers, hours, cost and people. Both download as CSV, and the
  API has the table in one call
- **Table of all tasks** in a project with columns to choose, filters that
  combine (batch, status, review, annotator, label, agreement, dates, gold,
  text and the fields of the imported row), sorting and views that can be
  saved and shared. Managers move the ticked tasks, or everything the filters
  find, to another batch, use them as gold or export them, after seeing how
  many that is. The same tasks can be shown as a **board** with a column per
  stage (open, in progress, in review, sent back, adjudication, complete),
  with the number of tasks, the longest wait and the tasks that wait longest,
  or, for projects with pictures, as a **gallery** with the boxes of the
  result drawn in
- **Gold tasks** scored automatically and a **qualification test** before an
  annotator may work on a project. Managers can correct a gold answer (with a
  history of who changed it and why), rescore the stored answers against it
  after seeing what that changes, retire a gold task, and turn completed
  tasks into gold. After submitting, annotators see how they did
- **Practice tasks**: examples with a right answer and an explanation, from a
  file, from a finished task or written by hand. After each answer people see
  what was right, what was not and why, and can try again. Managers see who
  practised and what most people get wrong at first, under which version of the
  instructions. Practice is in no quality number, never gold, and unpaid unless
  the project pays the first try
- **Quality audits**: a manager draws a random sample of accepted work, by
  batch, annotator, reviewer or date, and people who had no hand in it say
  what is right and what is wrong, with a category and a severity. The result
  is an error rate with its likely range, by annotator, reviewer and
  category, and a CSV. An audit changes nothing about the work or its pay
- **Access for clients**: the customer a project is done for gets pages of
  their own, for the projects a manager adds them to. They follow the
  progress, look at finished tasks, accept a batch or send it back with a
  comment, read the audits and answer the questions a manager opens to them,
  and download the results where the project allows it. Everyone else is
  "Annotator 1" or "Reviewer 1" to them, and nothing says which tasks are
  gold, how long work took or what it is paid. Tasks a client sends back go to
  the reviewers and change nobody's pay
- **Time tracking** of active time per task and a **payouts** report (per task
  or hourly) with CSV download. Each submission keeps the rate its project
  had when it was made, and work counts in the period it became payable
- **Pay runs**: an admin closes a period that is over as paid. The report is
  copied into a run whose CSV never changes, the work in it is marked so it
  is never paid twice, and the earnings page shows what was paid
- **Bonuses and corrections**: an admin adds to somebody's pay or takes off,
  with a reason the person reads. A line is never changed, only put right by
  another one; nobody makes one for themselves; over an amount you set it
  needs a second admin. A total below zero carries over into the next period
- **Pay for reviews**: a project can pay reviewers for each decision, at the
  rate of that moment. Off unless you set it
- **Earnings** page where everyone sees their own money: what is payable for
  a period and what is still waiting for review or was sent back
- **Export** of finished labels as JSON Lines or CSV (both can be imported
  again), COCO, YOLO or Pascal VOC for boxes and CoNLL tags for entities,
  with pseudonyms in place of annotator addresses
- **Versions of the dataset**: keep the results of the finished tasks as they
  are at one moment, under a number, and download them in any format later.
  Nothing done afterwards changes a version. Each task has a fixed part,
  train, validation or test, in every version of its project, and two versions
  can be compared task by task with the answers side by side
- **Model runs**: upload what a model answered to labeled tasks and see how
  often it is right, with a range, precision, recall and F1 per label and what
  it takes for what. Each number leads to its tasks, and from there to a batch.
  Up to four runs stand side by side on the tasks all of them answered. Only
  managers see them; they never reach the people who label or review
- **Exports on a schedule**: a project writes its labels to the folder or bucket
  of the server by itself, daily, weekly, monthly or when an automation says
  so: everything, or only what is new since the last file, with a second file
  that names tasks that were opened again or deleted
- **Notifications** inside the app: send-backs and corrections,
  disputes opened and settled, a changed gold score where gold feedback is
  on, a claim a manager released, changed instructions, a forecast past the
  due date or the budget, and comments that answer or name someone, with an
  unread count in the header
- **Mail** through your own SMTP server, if you set one: an invitation whose
  link sets the first password, a link for a forgotten password, and
  notifications at once or once a day, chosen per kind on the account page. A
  mail says that something happened and links to it, never what a task, an
  answer or a comment says. Without a server nothing changes and nothing
  mentions mail. See [Mail](#mail)
- **Audit trail**: every change managers, reviewers and admins make to
  projects, pay, schema, members, people, gold tasks, reviews and disputes,
  plus sign-ins, lockouts and downloads, on a project's activity tab and on
  `/audit` for admins with filters, pages and a CSV download. Entries are
  never changed or removed, and hold no passwords or answers
- **JSON API** under `/api/v1/` with tokens made on the account page, each
  with the scopes it was given (read, import, manage): make and change
  projects, upload, pause and prioritise batches, set gold answers, hand in
  suggestions, people with their numbers, label export, versions of the
  dataset and task lookup. Writes take an `Idempotency-Key`, and an OpenAPI
  description is served at `/api/v1/openapi.json`. See [docs/api.md](docs/api.md)
- **Python client and command** in `python/`: import rows, files or data
  frames, wait for a batch, read results as rows or data frames and download
  exports, from Python 3.10 on or with `labeling import`, `status` and
  `export`. A broken upload is tried again and never imported twice. See
  [docs/python.md](docs/python.md)
- **Webhooks** per project: a signed request to an address of yours when a
  task is complete, is opened again or a batch is done, tried again for a day
  when it does not arrive, with every attempt on a page. Public addresses only
- **Automations** per project, each a sentence: "When a batch is done, then
  tell the managers". They start with a finished batch, a task in
  adjudication, a submission sent back, a gold accuracy under a value, a queue
  that is nearly empty or a time of day, and tell people, call a webhook, write
  a scheduled export, pause a batch or change its priority. What is about a person (review all of their
  work, give them no new tasks) is only proposed: a manager sees the numbers
  and decides
- **Signs of careless work**: a daily job compares what each person hands in
  with what others say to the same or neighbouring tasks, and tells managers
  what is far off: one answer nearly all the time or in a long row, long texts
  handed in faster than they can be read, two people with the same wrong
  answers. A sign is no proof and does nothing by itself; a manager looks at
  the tasks, has further work reviewed, or puts it aside with a reason
- **Two-step sign-in** with an authenticator app (six-digit codes) and ten
  one-time recovery codes, set up on the account page. An admin can require
  it for admins and project managers (their API tokens too), and reset
  someone's second step on People; whoever lost their phone should change
  their password before asking for that
- **Sign out everywhere** on the account page, and **End sessions** for a
  person on People. A new password, set by an admin or by the person, signs
  out every other browser too. API tokens keep working and are listed with a
  way to revoke them
- **A first start without the demo**: the first page asks for your organisation
  and its admin, and for a code from the server's log. A short list on the
  dashboard then leads to the first people, project and import
- **Public demo**, for whoever wants to show the app: strangers get an
  organisation of their own with the demo data for a day, and change between
  the roles with one click. See [Public demo](#public-demo)
- Needs-attention list for managers, demo data
- **For whoever runs it**: a page for admins says how the server is doing and
  what to do about it (jobs that stand still, mail that does not go out, late
  backups, slow pages), `/metrics` has the numbers for Prometheus, and the log
  is one JSON line per request with an id that is on the error page too. No log
  or number holds a name, an address or a text. See
  [docs/monitoring.md](docs/monitoring.md)

Ideas for what could come next are in [ROADMAP.md](ROADMAP.md).

## Stack

| Part    | Tech                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------- |
| App     | React Router 7 (framework mode, SSR), React 19, TypeScript                                        |
| Data    | PostgreSQL 17, Prisma 6                                                                           |
| Styling | Tailwind CSS 4                                                                                    |
| Tests   | Vitest: unit tests for domain logic, integration tests for loaders and actions against PostgreSQL |
| Tooling | ESLint, Prettier, GitHub Actions, Docker                                                          |

## Quick start with Docker

There are two ways to start. This section is the **demo**, to look around: made-up
people and projects, and a password that everybody knows. To work with your
own data, see [Start for real](#start-for-real).

```bash
docker compose up --build
```

Open http://localhost:4421. On first start the database is migrated and a demo
organisation, _Harbor Data Labs_, is created with thirteen projects. Seven are
there for the labeling kinds, one each, with a few weeks of reviewed work,
gold tasks and a qualification test. The others show one thing each:

- _Support ticket topics_: the middle of a run, for the Progress tab
- _Incident report severity_: two review stages
- _Four assistants compared_: results by model
- _Product categories_: labels in a tree, with half-right answers, and
  practice tasks (so has _Product review sentiment_)
- _Reasons for returns_: a sign of careless work to look at
- _Travel support messages_: a client who accepts batches

Every demo account uses the password `labeling-demo`:

| Email                    | Role            | Try                                                                                              |
| ------------------------ | --------------- | ------------------------------------------------------------------------------------------------ |
| `admin@example.com`      | Admin           | People, payouts, everything below                                                                |
| `pm@example.com`         | Project manager | Import a batch, quality, payouts, export, settle a dispute                                       |
| `reviewer@example.com`   | Reviewer        | Review queue of _Product review sentiment_ (a 50% sample); revised work in every project         |
| `annotator@example.com`  | Annotator       | Label tasks; take the qualification test for the pairwise project                                |
| `annotator2@example.com` | Annotator       | Qualified for the pairwise project, has returned work, and Earnings shows a project at two rates |
| `annotator3@example.com` | Annotator       | Lower gold accuracy and a sign in _Reasons for returns_, both in "needs attention"               |
| `client@example.com`     | Client          | Accept or send back a batch of _Travel support messages_, answer a question, download            |

Change the port with `WEB_PORT=8080 docker compose up`. The app is published
on 127.0.0.1 only; to serve it to others, put a proxy in front and set
`TRUST_PROXY=true`. Data lives in the
`db-data` volume; `docker compose down -v` starts fresh. For daily dumps of
that volume see [Backup and restore](#backup-and-restore).

## Start for real

An empty portal of your own, on this machine:

```bash
echo SEED_DEMO=false >> .env
docker compose up --build -d
docker compose logs app        # look for the line with [setup]
```

Open http://localhost:4421. Every page leads to `/setup`, which asks for the code
from the log, the name of your organisation, and the name, email and password of
its first admin. The code is there so that a stranger who finds the address
before you do gets nothing. Once the organisation is made, the page is gone and
you are signed in; the dashboard lists what to do next.

If you have tried the demo in the same folder, `docker compose down -v` removes
it first, with everything in it. The demo data is only ever added to an empty
database, so leaving `SEED_DEMO` on by mistake adds nothing to a portal in use.

For a server that others reach, with a name, a proxy and a certificate, see
[docs/server.md](docs/server.md). Each version after 1.0.0 is published as an
image for x86 and ARM, `ghcr.io/sorin-work/labeling-portal`, so a server
need not build it.

## Local development

You need Node 22 and PostgreSQL 15+. The dev compose file starts just the
database (with a second `labeling_test` database for the tests):

```bash
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env
npm install
npm run db:deploy
npm run db:seed
npm run dev              # http://localhost:4421
```

Without `npm run db:seed` the portal starts empty, and the terminal shows the code
for `/setup`.

## Configuration

| Variable                 | Default               | Purpose                                                                 |
| ------------------------ | --------------------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`           | (required)            | PostgreSQL connection string                                            |
| `SESSION_SECRET`         | dev-only value        | Signs the session cookie; 16+ characters in production (see below)      |
| `COOKIE_SECURE`          | `true` in production  | Set `false` when serving over plain http                                |
| `SEED_DEMO`              | `false`               | Docker only: put the demo in an empty database; compose sets `true`     |
| `SHOW_DEMO_LOGINS`       | `false`               | List the demo accounts on the sign-in page; compose: as `SEED_DEMO`     |
| `PUBLIC_DEMO`            | `false`               | `true` makes this a demo for strangers, see [Public demo](#public-demo) |
| `INTERNAL_IMAGE_HOSTS`   | (empty)               | Internal hosts that box project images may come from, comma separated   |
| `TEST_DATABASE_URL`      | local `labeling_test` | Database for integration tests (it is truncated between tests)          |
| `E2E_DATABASE_URL`       | local `labeling_e2e`  | Database for the browser tests (it is emptied at every run)             |
| `WEB_PORT`               | `4421`                | Host port for the compose setup                                         |
| `TOTP_KEY`               | dev-only value        | Encrypts two-step and webhook secrets; both need it (16+) in production |
| `TRUST_PROXY`            | `false`               | `true` behind a proxy: `X-Forwarded-For` and `-Proto` are believed      |
| `JOBS_IN_WEB`            | `true`                | `false` leaves the background jobs to the `worker` service              |
| `ANTHROPIC_API_KEY`      | (empty)               | Claude API key for the language model features; empty: nothing is sent  |
| `PUBLIC_URL`             | (empty)               | Where people reach the app, for the links in webhooks and mails         |
| `SMTP_URL`               | (empty)               | Your mail server; empty: no mail (see [Mail](#mail))                    |
| `MAIL_FROM`              | (empty)               | The address mails come from, or `Name <address>`                        |
| `SMTP_ALLOW_PLAIN`       | `false`               | `true` lets mail go to a server that offers no encryption               |
| `WEBHOOK_INTERNAL_HOSTS` | (empty)               | Hosts inside the network that webhooks may reach, comma separated       |
| `FILES_DIR`              | (empty)               | Folder for pictures and scheduled exports; empty: off                   |
| `S3_ENDPOINT`, `S3_...`  | (empty)               | Or a bucket for them, see [docs/files.md](docs/files.md)                |
| `METRICS_TOKEN`          | (empty)               | Opens `/metrics` for Prometheus (16+ characters); empty: off            |
| `METRICS_PORT`           | `9464`                | Where the `worker` service answers `/metrics`                           |
| `LOG_FORMAT`             | `json` in production  | `text` writes the log for people to read                                |

## Product site

`site/` is the page that introduces the portal to people who do not know it: one
page of plain files, apart from the app, with the app's own labeling
interfaces to try. `npm run site:dev` shows it on http://localhost:4422. How
to change and publish it is in [docs/site.md](docs/site.md).

## Public demo

`PUBLIC_DEMO=true` turns an installation into a demo that anyone can try: each
visitor gets an organisation of their own with the demo data for a day, without
an account. It needs a database that holds nothing else, and mail, webhooks,
API tokens, the language model, uploads and large imports are off. How to run
one is in [docs/public-demo.md](docs/public-demo.md).

## Background jobs

Work that runs after a request, today the suggestion rule or the language
model over a batch, the language model check of a submission, the webhooks, the
automations, the mails, making a version of a dataset, comparing a model
run and the exports on a schedule, is a row in
the `Job` table, so a restart does not lose it and several processes can share
it. The app runs the job loop itself. To run it in a process of its own, set `JOBS_IN_WEB=false` and start the `worker`
service, which runs the same image:

```bash
JOBS_IN_WEB=false docker compose --profile worker up -d
```

Both can run at once too: a job is only ever taken by one of them at a time.
A job that fails is tried again later, with a longer wait each time, and
after its last attempt it stays in the table with the error. On a stop the
loop takes no more jobs and lets the one it runs finish.

Whether they are done on time is on the page "How the server is doing", which
admins open from the dashboard, and in the numbers of `/metrics`
([docs/monitoring.md](docs/monitoring.md)).

## Language model

Two features send data to an outside service, the Claude API of Anthropic: the
check of submissions and the suggestions for a batch. Each takes two
decisions: whoever runs the server sets `ANTHROPIC_API_KEY`, for the app and
for the `worker` service, and a manager switches the feature on for a project
under "Settings". The switches are in the audit trail. The key stays in the
environment: it is never stored, logged or shown.

The default model, Claude Opus 5.6, needs an Anthropic account with 30-day
data retention. An account with zero data retention picks Claude Opus 5.5 in
the settings. When the model declines, the service asks the model it
recommends for that case within the same call.

### The check of submissions

"Open the rule check" in the settings. Sent are the task's columns, the answer, the labels, the instructions and the
rules. Not sent are the names, addresses and ids of people, gold answers, and
for image projects the picture and its address. Text inside a task goes out
as it is, so do not switch the check on for data that may not leave.

- The verdict names the model that answered. If every model declined, the
  submission is "not checked".
- Every call costs money. The limit per project and day counts tries and
  repeats too; what is over it is not checked later. Token totals are on the
  settings page. No price is shown.
- A submission without verdicts always says why: still waiting, outside the
  share, over the limit, timed out, declined, cut off, malformed, no key.

### Suggestions for a batch

"Open the model's suggestions" in the settings, then choose a batch. Sent are
the columns of each task, the labels or the form, the instructions and what
the manager adds. Not sent are the id column, answers, which tasks are gold
and their expected answers, and anything about people. Projects with pictures
cannot use it, since neither the picture nor its address is sent.

- Nothing is sent before a manager starts a run. The page shows how many tasks
  go out and a rough number of tokens, with a price from the dated list in
  `app/domain/llm-prices.ts`. Making the estimate sends nothing either.
- The run stops at the token limit the manager sets, at the project's limit of
  requests per day, and after ten tasks in a row without a usable answer. It
  can be stopped and go on later, and a restart does not lose it.
- The batch is paused while the run goes and handed out again when it is done.
- An answer the schema refuses is counted with its reason and not suggested.
- By default 10% of the tasks get no suggestion, drawn at random. Annotators
  are not told. Without that share nobody can say whether people check the
  suggestions or only agree with them.

## Webhooks

A project can tell another system when a task is complete or a batch is done
("Settings", then "Open the webhooks"). The payloads, how to check their
signature and when a request is tried again are in [docs/api.md](docs/api.md#webhooks).
For whoever runs the server:

- Requests go to addresses that managers type, so only public https addresses
  are reached. For a receiver inside your network, list its host without the
  port in `WEBHOOK_INTERNAL_HOSTS`, for example `hooks.internal,10.0.0.5`.
- Secrets are encrypted with `TOTP_KEY`. Without it no webhook can be made in
  production. After a change of the key, each webhook needs a new secret.
- The `worker` service sends them when it runs the jobs, so it needs the same
  `TOTP_KEY`, `PUBLIC_URL` and `WEBHOOK_INTERNAL_HOSTS` as the app. The compose
  file passes them to both.

## Mail

The app sends mail through a server you run or rent. It needs three settings:

```bash
SMTP_URL=smtp://user:password@mail.example.com:587
MAIL_FROM="Labels <labels@example.com>"
PUBLIC_URL=https://labels.example.com
```

- `smtp://` upgrades the connection with STARTTLS (port 587 unless you name
  one), `smtps://` is encrypted from the start (port 465). Characters like `@`
  or `:` in the user name or password are written as `%40` and `%3A`. A server
  that offers no encryption gets nothing, since the links set passwords; for a
  relay on the same machine or a trusted network set `SMTP_ALLOW_PLAIN=true`.
- With a server but without a usable `MAIL_FROM` or `PUBLIC_URL`, mail stays
  off and People tells the admins what is missing.
- **Invitations**: "Add a person" mails a link that works once, for seven days.
  People shows who has not used theirs and can send it again. You can still
  type a password instead.
- **Forgotten passwords**: the sign-in page gets a link to a form that answers
  the same for every email. Its mail has a link that works once, for an hour.
  A new password ends every session, and two-step sign-in is asked for as
  always. After that check the API tokens on the account page: they keep
  working.
- **Notifications**: each person chooses per kind on the account page. "At
  once" is a mail within a few minutes, the daily one goes out at an hour (UTC)
  that an admin sets on People. Someone who chose nothing gets some kinds at
  once, most once a day and corrections not at all, so people start to get mail
  the day you set a server.
- A mail that is not taken is tried again for about three hours. People shows
  admins the last one of their organisation that did not go out.
- The demo people have addresses at `example.com`. Do not set a mail server on
  an install with demo data (`SEED_DEMO`), or their mails bounce.
- The `worker` service sends the mails when it runs the jobs, so it needs the
  same settings as the app. The compose file passes them to both.
- The log of the app holds no addresses, so no token of a link either. If a
  proxy in front logs them, leave out the query of `/set-password` there.

## Backup and restore

The label export leaves out reviews, gold answers, pay data, accounts and
project settings. For a full copy there is a `backup` service that dumps the
whole database with `pg_dump`. It is behind a Compose profile, so it only runs
when asked for:

```bash
docker compose --profile backup up -d
```

To have it start with every `docker compose up`, put `COMPOSE_PROFILES=backup`
in `.env`.

Dumps land in `./backups` as `labeling-<UTC date and time>.dump`. When the
service starts it makes one, unless the newest dump is less than a day old,
so restarting the stack does not add dumps. On a new stack it first waits for
the app to create the tables. After that it makes one dump a day. It looks at
the clock once a minute instead of sleeping for a whole day, so a machine
that was suspended or switched off catches up when it is back.

After each dump only the newest seven are kept. Files with any other name are
left alone: rename a dump to keep it for good. How old a dump is, and which
ones are the oldest, is read from the time in the file name and never from
the file's modification time.

A dump dated in the future is what a wrong clock leaves behind. Such dumps,
and dumps whose name holds a date that does not exist, are left out
everywhere:

- They do not say how old the newest dump is. The newest dump that is not
  dated in the future decides, so next to an older dump a new one is made at
  once. If every dump is dated in the future, the service waits a full day
  before its first dump instead of dumping at once.
- They are never removed automatically and do not count towards the seven.
  The dumps with a sane date get all seven places.
- Every start and every dump logs a warning that names them. Look at them
  and remove or rename them by hand.

| Variable                  | Default     | Purpose                               |
| ------------------------- | ----------- | ------------------------------------- |
| `BACKUP_DIR`              | `./backups` | Folder on the host the dumps go to    |
| `BACKUP_KEEP`             | `7`         | How many dumps to keep                |
| `BACKUP_INTERVAL_SECONDS` | `86400`     | Seconds from one dump to the next one |
| `BACKUP_STATUS`           | `on`        | `off` stops writing the status rows   |

After every dump, whether it worked or not, the service writes a row to the
app's `BackupRun` table, and admins see on the dashboard, under "Needs
attention", when the last dump failed or when there has been no good dump for
one and a half intervals (36 hours by default), with the newest good dump
under it. Before the service has written its first row nothing is said, so a
stack without the backup profile is not warned. A database without the table
yet (an older app, or one still migrating) gets no row and a line in the log;
the dump itself is not affected.

A row is written after its dump, so it is in the next dump and not its own.
After a restore the table ends at the dump before the one that was restored,
and the dashboard says so.

A dump right now, for example before an upgrade:

```bash
docker compose run --rm backup once
```

To restore, stop everything that uses the database, which is the app and the
backup service (and the worker, if you run it), name the dump, and start them
again:

```bash
docker compose --profile backup stop app backup
docker compose run --rm backup restore labeling-20261120T030000Z.dump
docker compose start app        # and backup, if you run it
```

`restore` without a file name lists the dumps. The restore replaces the whole
database, so everything written after the dump is gone. It goes in three
steps:

1. The dump is loaded into a new database, `labeling_restoring`. A damaged
   file stops here and the data in use was never touched.
2. The swap: the database in use is renamed to `labeling_replaced` and the
   restored copy takes its name, both in one transaction. There is no moment
   without a `labeling` database, whatever happens to the machine in the
   middle. PostgreSQL refuses the swap while anything is connected, so an app
   or a dump that is still running leaves the data as it was, and the message
   says who is connected.
3. Only then is `labeling_replaced` dropped.

A restore that was interrupted leaves a complete `labeling` behind, the old
one or the restored one, and possibly a `labeling_restoring` or
`labeling_replaced` next to it. The next restore removes those. The folder
with the dumps can be mounted read-only for a restore.

When the app starts again it applies any migrations that are newer than the
dump, so an older dump restored under a newer app is fine.

After losing the volume, or on another machine, it is the same command: put
the dump in `./backups`, run the `restore` line (it starts the database by
itself), then `docker compose up -d`.

Good to know:

- A dump holds the accounts with their password hashes, every answer and the
  pay data, and it is not encrypted. The files can only be read by their
  owner. On Linux that is the owner of the folder they are in, not root.
  Encrypting them is left to the disk (an encrypted volume or share): a
  passphrase in the service would be one more thing to lose, and a lost
  passphrase is a lost backup.
- `./backups` is in `.gitignore` and `.dockerignore`, so dumps are neither
  committed nor sent to an image build. If `BACKUP_DIR` points at another
  folder inside the checkout, add that one to both files.
- The dumps sit on the same disk as the database unless `BACKUP_DIR` points
  somewhere else. Copying them to another machine is up to you.
- A failed or late dump shows on the admin's dashboard (see above).
  `docker compose logs backup` shows every dump and every failure, and a
  failed dump is tried again a minute later.
- `docker compose down -v` removes the database volume, not the dumps.
- The images of image classification and box projects are not in the
  database. A task only holds their URL, so the files stay wherever that
  points. Pictures the portal keeps itself in a folder (`FILES_DIR`) are copied
  after each dump to `files/` next to the dumps, once each, with a list per
  dump, and a restore puts back what is missing. Those in a bucket are not
  copied. The files of scheduled exports are not copied from either: the next
  one can be written again from the database. More in
  [docs/files.md](docs/files.md#backups).
- `docker-compose.dev.yml` is only a database for local development and has
  no backup service.

## Tests and checks

```bash
npm test                 # unit + integration (needs TEST_DATABASE_URL)
npm run test:unit        # domain logic only, no database
npm run test:dom         # components and pages in jsdom, with axe
npm run test:browser     # builds, then the main path and every page in Chromium
npm run test:python      # builds, then the Python client against the running app
npm run check            # lint, format, typecheck and tests without a browser, like CI
npm run build
```

Integration tests call route loaders and actions directly with real `Request`
objects and a signed session cookie, against a real PostgreSQL database.

DOM tests render the labeling interfaces and the main pages in jsdom (pages
through `createRoutesStub`, inside the real app layout) and fail on any axe
violation. Colour contrast is checked from the stylesheet in a unit test, in
light and in dark, since jsdom has no colours.

Browser tests run Playwright against the production build. They take one task of
each labeling kind from the import through review to the export, drag boxes and
form parts with the pointer, and open every kind of page each role can reach on
a phone and on a desktop: an error in the console, a failed request or sideways
scrolling fails them. `npx playwright install --only-shell chromium` gets the
browser once. They empty their database at every run, so they have one of their
own, `labeling_e2e` or what `E2E_DATABASE_URL` names, and refuse any other. See
[docs/browser-tests.md](docs/browser-tests.md).

The Python client has its own checks and tests, which run against the
production build and need a virtual environment
([docs/python.md](docs/python.md#working-on-it)).

CI runs these two in jobs of their own. It also proves that a backup restores:
it puts the demo data into the test database, dumps it with `docker/backup.sh`,
restores the dump into a scratch database and compares the row count of every
table (`docker/check-backup.sh`). The same script runs the daily loop and the
pruning against made-up clocks first (`docker/check-backup-loop.sh`). A third
job builds the image, starts it on an empty database and sets up an
organisation with the code from the log (`docker/check-first-start.sh`, which
needs only Docker and the name of an image).

## Project layout

```
app/
  domain/        schemas, answer validation, consensus, kappa, gold scoring,
                 payouts, CSV/JSONL import, JSONL/CSV/COCO export
  models/        *.server.ts data access (queue, reviews, quality, payouts, ...)
  lib/           sessions, auth, permissions, formatting, pagination
  components/    UI pieces and the labeling interfaces
  routes/        pages and resource routes (see docs/routes.md)
prisma/          schema, migrations, demo seed
docker/          container entrypoint, backup script and its checks
tests/unit/      domain tests
tests/integration/  loader/action tests against PostgreSQL
tests/dom/       components and pages in jsdom, with axe
tests/browser/   the main path and every page in a real browser
tests/python/    starts the app for the tests of the Python client
python/          the Python client and the command `labeling`
docs/            architecture, routes, import/export formats, quality metrics,
                 a server of your own, monitoring, browser tests
```

More detail: [architecture](docs/architecture.md),
[routes and permissions](docs/routes.md),
[import and export formats](docs/import-export.md),
[moving over from another tool](docs/moving-over.md),
[pictures the portal keeps](docs/files.md),
[a server of your own](docs/server.md),
[public demo](docs/public-demo.md),
[watching the server](docs/monitoring.md),
[the Python client](docs/python.md),
[quality metrics](docs/quality.md). What might come next:
[roadmap](ROADMAP.md).

## Troubleshooting

- **Signed out right after signing in on plain http**: production builds use
  secure cookies. Set `COOKIE_SECURE=false` when you serve the app without
  HTTPS (the compose file already does).
- **"SESSION_SECRET must be set"** on start: production refuses the built-in
  development secret. Set `SESSION_SECRET` to 16 or more random characters.
- **"SESSION_SECRET is a published sample value"** on start: production
  refuses values from the repository (anything with `change-me` in it). In
  the compose setup leave `SESSION_SECRET` unset: the container makes a
  random one on its first start and keeps it in the `app-data` volume, so
  sessions survive restarts. Removing that volume signs everyone out once.
- **Integration tests fail with "database does not exist"**: create the test
  database (`createdb labeling_test`) or use `docker-compose.dev.yml`, which
  creates it on first start, and point `TEST_DATABASE_URL` at it.
- **Drafts, comments or uploads answer 403 (`cross_origin`) behind HTTPS**: the
  server takes the request for plain HTTP and so for one from another site.
  Set `TRUST_PROXY=true`, and have the proxy send `X-Forwarded-Proto` and the
  `Host` the browser used. Caddy does both by itself.
- **"Too many attempts" on sign-in**: ten wrong passwords lock that email
  from that client address for fifteen minutes (three while the email is
  being guessed at from many places), and the right password from another
  address still works. The address is the connection's own. Behind a proxy
  set `TRUST_PROXY=true` so that `X-Forwarded-For` is read: otherwise every
  client has the proxy's address, and one attacker can lock the owner out
  for fifteen minutes. To clear an email's count
  before the window ends (the counts are kept as hashes; this trims and
  lower-cases the email as the app does, then hashes it the same way):

  ```bash
  docker compose exec db psql -U labeling labeling -c \
    "DELETE FROM \"RateLimitHit\" WHERE name IN ('login', 'login-email') AND subject = encode(sha256(convert_to(lower(btrim(' Ann@Example.com ')), 'UTF8')), 'hex')"
  ```

- **No mail comes**: look at the Mail card on People. Mails for a forgotten
  password belong to no organisation, so their errors are only in the log of the
  app: lines with `"kind":"mail-reset"` and `"what":"a job gave up"`, with the
  reason. At most three go to one address per
  hour, and the page does not say so when they are used up. To clear that, run the
  command above with `'forgot', 'forgot-email'` as the names.
- **"Something went wrong" with a number**: search the log of the app for that
  number. One line says which route it was, another where in the code it broke:
  `docker compose logs app | grep 7f3a09bc11de`.
- **A task is stuck as claimed**: claims expire after the project's time limit
  and are released the next time anyone asks for work in that project. An
  admin or project manager can release a claim at once from "Claims" on the
  task page.
- **"Draft not saved" next to the working time**: saving has stopped for this
  task, and what is on the screen can no longer be handed in. Either the claim
  ran out of time (submitting takes you back to the project and the task
  returns to the queue), or the task was already submitted, skipped or released
  in another tab (submitting answers "This task is no longer yours"), or you
  were signed out (the next click leads to the sign-in page). "Draft not saved
  yet" is different: one save did not reach the server and is tried again by
  itself.
- **No draft is ever saved, or every upload fails, behind a proxy with https**:
  the app takes these requests for ones from another site. Set
  `TRUST_PROXY=true` and let the proxy send `X-Forwarded-Proto`
  ([docs/server.md](docs/server.md#with-a-proxy-you-have-already)).
- **A submission says another reviewer is on it**: "Start reviewing" reserves
  a submission for 15 minutes and keeps it reserved while that reviewer works
  on it. If they walked away, it frees up by itself 15 minutes later.
- **The demo data did not appear**: the seed only runs when `SEED_DEMO=true`
  and skips itself if there is an organisation already. Remove the volume
  with `docker compose down -v` to start over.
- **No code for `/setup` in the log**: it is written at every start while there
  is no organisation, by the app and not by the `worker` service, so
  `docker compose restart app` brings it back. "The portal is set up already"
  means that there is an organisation: if you did not make it, somebody with
  the code did.

## License

MIT, see [LICENSE](LICENSE).
