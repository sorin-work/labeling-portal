# Roadmap

Things I might add to labeling-portal. The portal covers the whole loop today
(import, label, review, quality, pay, export), so nothing here is promised or
scheduled. These are ideas, written down with enough detail that I (or anyone
else) can pick one up later without starting from zero. Items may change, move
between groups or be dropped.

What the app does today is in the [README](README.md) and the notes under
[docs/](docs/).

- **Next**: the most useful ones. I would start with these, large or not.
- **Later**: worth doing, but bigger or waiting on a decision.
- **Maybe**: not sure yet that they are worth the extra complexity.
- **Shipped**: built. The notes at the end say what was built, how it differs
  from the design and what is still open.

Sizes are rough: **S** is an evening or two, **M** a few evenings up to a
couple of weekends, **L** several weeks of spare time.

Each item is meant to fit in one pull request and to be covered by the test
suite: `tests/unit` covers the pure code in `app/domain`, `tests/integration`
calls loaders and actions against PostgreSQL, and `tests/browser` takes the
main path through a real browser. So logic worth testing (geometry, key maps,
diffs, scoring) belongs in `app/domain`, not inside a component. Most items add
columns, and each brings its own migration under `prisma/migrations`. File
names below are relative to `app/` unless they start with `prisma/`, `tests/`,
`docs/` or `docker/`.

Items 19 to 32 were written after the first 18 had shipped, and an item that
improves a shipped one starts by naming it and the open point it takes up.
Items 33 to 52 came after a look at what SuperAnnotate (form editor, automated
checks, roles) and AITable (views over one table, forms, automations) offered
and this portal did not. Items 53 to 72 take up open points of what has
shipped since, and what teams that label for others would ask for next. Items
73 to 92 are about people who meet the portal for the first time (setting it
up, trying it, moving over), more kinds of data, and what is done with the
labels afterwards. Items 93 to 122 look at judging models and agents, where
labeling tools have moved since (runs of an agent step by step, rubrics, task
pages made from a description), at larger amounts of data, and at points that
finished items left open.

"Depends on" lists real prerequisites only. Items that merely touch the same
file are not listed there; the bigger overlaps are mentioned in the items.

## Overview

| #   | Item                                                  | Group   | Area          | Size | Depends on |
| --- | ----------------------------------------------------- | ------- | ------------- | ---- | ---------- |
| 1   | Drafts that survive a reload                          | Shipped | labeling      | S    | -          |
| 2   | Safe schema edits once work exists                    | Shipped | projects      | S    | -          |
| 3   | Hotkeys for every action                              | Shipped | labeling      | M    | -          |
| 4   | Review sampling and reviewer reservations             | Shipped | review        | M    | -          |
| 5   | Earnings page and rates frozen at submission          | Shipped | payouts       | M    | -          |
| 6   | More import and export formats                        | Shipped | import/export | M    | -          |
| 7   | Scheduled backups                                     | Shipped | ops           | S    | -          |
| 8   | Accessibility pass                                    | Shipped | ui            | M    | -          |
| 9   | Disputes on review decisions                          | Shipped | review        | M    | -          |
| 10  | Gold tasks: add, fix and rescore                      | Shipped | quality       | M    | -          |
| 11  | Low-agreement tasks: extras and adjudication          | Shipped | quality       | M    | -          |
| 12  | Queue order, batch priority and gold spacing          | Shipped | queue         | M    | -          |
| 13  | Moving, resizing and zooming boxes                    | Shipped | labeling      | M    | -          |
| 14  | Image classification                                  | Shipped | labeling      | M    | -          |
| 15  | Audit trail                                           | Shipped | ops           | M    | -          |
| 16  | API tokens and a JSON API                             | Shipped | api           | L    | -          |
| 17  | Faster on large projects                              | Shipped | performance   | L    | 12         |
| 18  | Pre-labeling hook                                     | Shipped | labeling      | L    | -          |
| 19  | Releasing a claim and a daily task limit              | Shipped | queue         | M    | -          |
| 20  | Signing out everywhere                                | Shipped | security      | S    | -          |
| 21  | Spot checks and letting go of a review hold           | Shipped | review        | M    | -          |
| 22  | Taking back the last submission                       | Shipped | labeling      | M    | -          |
| 23  | Backup status the app can see                         | Shipped | ops           | S    | -          |
| 24  | Notifications inside the app                          | Shipped | ui            | M    | -          |
| 25  | Marking a pay period as paid                          | Shipped | payouts       | M    | -          |
| 26  | Background jobs that survive a restart                | Shipped | ops           | M    | -          |
| 27  | Undo and redo for entity spans                        | Shipped | labeling      | S    | -          |
| 28  | Two-step sign-in                                      | Shipped | security      | M    | 20         |
| 29  | Ranking several responses                             | Next    | labeling      | L    | -          |
| 30  | Webhooks                                              | Shipped | api           | L    | 26         |
| 31  | Rate limits shared between processes                  | Shipped | security      | S    | -          |
| 32  | Keeping the audit trail for a set time                | Maybe   | ops           | M    | 26         |
| 33  | Custom form tasks                                     | Shipped | labeling      | L    | -          |
| 34  | Visual task builder                                   | Shipped | projects      | L    | 33         |
| 35  | Rule checks before a submission                       | Shipped | quality       | M    | -          |
| 36  | LLM checks on submissions                             | Shipped | quality       | L    | -          |
| 37  | A review view of its own                              | Shipped | review        | L    | -          |
| 38  | Audits and an audit view                              | Shipped | quality       | L    | -          |
| 39  | Layouts for the labeling view                         | Shipped | labeling      | M    | -          |
| 40  | A table of all tasks                                  | Shipped | projects      | L    | -          |
| 41  | Board and gallery views of tasks                      | Shipped | projects      | M    | 40         |
| 42  | Comments on tasks                                     | Shipped | labeling      | M    | -          |
| 43  | Categories for what was wrong                         | Shipped | review        | S    | -          |
| 44  | Automations                                           | Shipped | ops           | L    | 30         |
| 45  | Stages a project can define                           | Shipped | review        | L    | 37, 38     |
| 46  | Giving work to people and teams                       | Shipped | queue         | M    | -          |
| 47  | Versions of the instructions, with a confirmation     | Shipped | projects      | M    | -          |
| 48  | Suggestions from a language model                     | Shipped | labeling      | M    | 36         |
| 49  | Project templates                                     | Shipped | projects      | S    | -          |
| 50  | Rating conversations                                  | Shipped | labeling      | L    | -          |
| 51  | Polygons and outlines                                 | Maybe   | labeling      | L    | -          |
| 52  | Progress, forecast and cost                           | Shipped | projects      | M    | -          |
| 53  | Mail for notices, invitations and forgotten passwords | Shipped | ui            | M    | -          |
| 54  | Results by model                                      | Shipped | quality       | M    | -          |
| 55  | Calibration rounds                                    | Next    | quality       | M    | -          |
| 56  | Practice tasks with an explanation                    | Next    | quality       | M    | -          |
| 57  | As many answers as a task needs                       | Later   | queue         | L    | -          |
| 58  | The most useful tasks first                           | Later   | queue         | M    | -          |
| 59  | Finding duplicates on import                          | Shipped | import/export | M    | -          |
| 60  | Versions of a dataset                                 | Shipped | import/export | L    | -          |
| 61  | Files of its own                                      | Shipped | ops           | L    | -          |
| 62  | Marking and transcribing audio                        | Next    | labeling      | L    | 61         |
| 63  | Links between entities                                | Later   | labeling      | L    | -          |
| 64  | Access for clients                                    | Shipped | projects      | L    | -          |
| 65  | Single sign-on                                        | Next    | security      | L    | -          |
| 66  | Signs of careless work                                | Shipped | quality       | M    | -          |
| 67  | Adjustments, bonuses and pay for reviews              | Shipped | payouts       | M    | -          |
| 68  | Search and a command menu                             | Shipped | ui            | M    | -          |
| 69  | Dark mode                                             | Next    | ui            | M    | -          |
| 70  | The interface in other languages                      | Maybe   | ui            | L    | -          |
| 71  | Browser tests for the main path                       | Shipped | ops           | M    | -          |
| 72  | An API that can write                                 | Shipped | api           | L    | -          |
| 73  | A first start without the demo                        | Shipped | ops           | M    | -          |
| 74  | A demo anyone can try                                 | Shipped | ops           | L    | 73         |
| 75  | Labeling video                                        | Later   | labeling      | L    | 61, 71     |
| 76  | Documents with pages                                  | Next    | labeling      | L    | 61         |
| 77  | Labels in a tree                                      | Shipped | labeling      | M    | -          |
| 78  | Attributes on boxes and entities                      | Shipped | labeling      | L    | -          |
| 79  | Comparing a model with the labels                     | Shipped | quality       | L    | 60         |
| 80  | Talking to a model while rating it                    | Next    | labeling      | L    | -          |
| 81  | Finding what the instructions leave open              | Later   | quality       | M    | -          |
| 82  | Who watches the reviewers                             | Later   | quality       | M    | -          |
| 83  | Planning who works when                               | Later   | projects      | M    | -          |
| 84  | Projects people can ask to join                       | Maybe   | projects      | M    | -          |
| 85  | One page over all projects                            | Next    | projects      | M    | -          |
| 86  | Exports on a schedule                                 | Shipped | import/export | M    | 61         |
| 87  | Personal data in what is imported                     | Next    | import/export | M    | -          |
| 88  | A person's own data                                   | Later   | security      | M    | -          |
| 89  | A Python client and a command                         | Shipped | api           | M    | 72         |
| 90  | Numbers for whoever runs it                           | Shipped | ops           | M    | -          |
| 91  | Work that survives a bad connection                   | Maybe   | labeling      | L    | 71         |
| 92  | Moving over from another tool                         | Shipped | import/export | L    | -          |
| 93  | Rating what an agent did                              | Next    | labeling      | L    | -          |
| 94  | Rubrics that come with the task                       | Next    | labeling      | M    | 33         |
| 95  | Math, code and tables in what people read             | Next    | labeling      | M    | -          |
| 96  | Comparing pictures and sound                          | Next    | labeling      | M    | 62         |
| 97  | Describing a task page in words                       | Next    | projects      | M    | 34, 36     |
| 98  | How right the language model check is                 | Next    | quality       | M    | 36         |
| 99  | Large imports                                         | Next    | import/export | L    | 26         |
| 100 | Renaming and merging labels                           | Next    | projects      | L    | -          |
| 101 | Passing a hard task on                                | Next    | queue         | M    | 46         |
| 102 | Splits that keep groups together                      | Next    | import/export | M    | 60         |
| 103 | Labeling many tasks at once                           | Later   | labeling      | M    | 41         |
| 104 | Reading files from a bucket                           | Later   | import/export | L    | 61         |
| 105 | Files through the API and in exports                  | Later   | api           | M    | 61, 72     |
| 106 | Notices in Slack and Teams                            | Later   | ops           | M    | -          |
| 107 | Automations with several steps                        | Later   | ops           | M    | 44         |
| 108 | Fields of one's own on tasks                          | Later   | projects      | M    | 40         |
| 109 | A calendar of what is due                             | Later   | projects      | S    | 52         |
| 110 | Questions that repeat                                 | Later   | labeling      | M    | 33         |
| 111 | Labeling on a phone                                   | Later   | labeling      | M    | -          |
| 112 | What a client is billed                               | Later   | payouts       | M    | 64         |
| 113 | Backups that are tried out                            | Later   | ops           | M    | 7, 23      |
| 114 | Projects that are over                                | Later   | ops           | M    | 60         |
| 115 | Passkeys                                              | Later   | security      | M    | 28         |
| 116 | A sheet that describes the dataset                    | Later   | import/export | S    | 60         |
| 117 | Turned boxes                                          | Later   | labeling      | M    | -          |
| 118 | More like this one                                    | Later   | projects      | L    | 40         |
| 119 | A model as one of the annotators                      | Maybe   | quality       | L    | 48         |
| 120 | An interface of one's own                             | Maybe   | labeling      | L    | -          |
| 121 | Tasks sent in through a form                          | Maybe   | import/export | M    | -          |
| 122 | Roles an organisation defines                         | Maybe   | security      | L    | -          |

## Next

### 29. Ranking several responses

A new labeling kind. Pairwise compares two responses. Comparing model output
often needs three to six at once, and doing that in pairs takes n(n-1)/2
tasks whose answers can contradict each other. A `ranking` kind shows a
prompt and several responses, and the annotator puts them in order, with an
optional rubric per response and a rationale.

- Schema: `promptField`, `responseFields` (2 to 6 field names), `allowTies`,
  optional `dimensions` like pairwise, `minRationaleLength`. The answer is an
  ordered list of groups of field names, so a tie is one group.
- It goes through every step of "Adding a labeling kind" in
  `docs/architecture.md`: validation and drafts, consensus (average rank,
  with ties broken by field order), gold scoring (Kendall's tau distance
  scaled to 0 to 1), agreement (`categoricalValue` has to decide; ranks are
  not categories, so I would add Kendall's W instead of kappa), export (JSON
  Lines with the order, and an option that writes each ranking as preference
  pairs, which is what reward model training reads), `schema-diff.ts` (a
  changed response field breaks once tasks exist) and the key map.
- Tricky: ordering without a mouse. Drag and drop alone fails item 8. Number
  keys pick a response, arrows move it, and the live region says the new
  place.
- Tricky: position bias. Show the responses in an order of their own for each
  annotator, from the same HMAC as the shuffled queue (item 12), and store the
  answer by field name, never by position on the screen.
- Tricky: suggestions (item 18). No rule for this kind, but a `_prediction`
  must pass the same validation.
- Undecided: named fields or one array field per task. Named fields fit the
  CSV import; an array fits JSON Lines. I lean towards named fields.
- Tests: unit tests for validation, consensus, gold scoring and W;
  integration tests for import, submit, review and export; a DOM test with
  axe for the interface.

### 55. Calibration rounds

New instructions are read differently by five people. Today that shows up
weeks later as low agreement. A calibration round gives everyone the same
twenty tasks first and puts the answers side by side.

- Data: `CalibrationRound` (project, tasks, people, state) and answers that
  count for no consensus, gold score or export.
- A page for the meeting: per task the answers next to each other, those with
  the least agreement first, the final answer and a note that can be copied
  into the instructions.
- A round can hold the project back until it is closed.
- Tricky: it is work, so it is paid like any other task, and `payableAt` has
  to be set without a review.
- Tricky: nobody sees the answers of others before handing in their own.
- Tests: integration tests for who sees what and when, for pay, and that a
  round changes no quality number.

### 56. Practice tasks with an explanation

The qualification test says pass or fail. It does not teach. Practice tasks
show the right answer and the reason straight after each answer.

- An explanation next to a gold answer, and a batch marked as practice. A
  person goes through it before the test or whenever they like.
- After an answer: what was right, what was not (`diffAnswers` of item 37 says
  it in words) and the explanation.
- The members page shows who practised, and which practice tasks most people
  get wrong. Those often point at an unclear instruction.
- Tricky: a gold task must not be recognised later because it was a practice
  task first. The two sets stay apart, and turning one into the other is
  refused.
- Undecided: whether practice is paid. I lean towards a setting, off.
- Tests: integration tests that practice counts nowhere, and that no answer is
  sent before the person gave theirs.

### 62. Marking and transcribing audio

A new labeling kind for calls and voice recordings: mark parts, say who speaks
and write down what is said.

- Schema: the field with the address, labels for parts, speakers, and whether
  a text per part is asked for.
- A waveform, playing at another speed, repeating a part, and all of it from
  the keyboard, because people who transcribe do not take their hands off it.
- Consensus: parts by overlap like boxes, texts are not merged. Agreement by
  the share of time with the same label; for texts the word error rate.
- Export as JSON Lines, WebVTT and RTTM.
- Tricky: a waveform needs the whole file. For long recordings it is worked
  out once in a job and kept, which needs item 61.
- Tricky: active time. Listening without touching a key is work, so playing
  has to count.
- Tests: unit tests for overlap, word error rate and the formats; DOM tests for
  the keys.

### 65. Single sign-on

Improves items 20 and 28. Larger customers do not want one more password, and
want access to end when someone leaves.

- OpenID Connect per organisation: issuer, client id and secret (encrypted
  like the secrets of item 28), and the mail domains that are sent there.
- A first sign-in can add the person with a role taken from a group. Admins
  can turn passwords off, with one account kept for emergencies.
- A list of sessions with device and time, which item 20 left open.
- Tricky: joining a sign-in with an account that exists. Never by mail address
  alone unless the domain was proven to belong to the organisation.
- Tricky: the second step. Whoever comes in this way has had theirs there, and
  the rule of item 28 has to know that.
- Undecided: SAML. I would leave it out until someone asks.
- Tests: integration tests with an issuer in the test: wrong audience, old or
  repeated answers, another organisation's domain.

### 69. Dark mode

People label for hours, often in the evening. The app has one bright theme.

- Light, dark or as the system has it, kept on the account next to the layouts
  of item 39 and written by the server, so nothing flashes.
- Colours become names in `app.css` (surface, text, line, accent) in place of
  `slate-200` in every component. That is most of the work and a change of
  its own that alters nothing to look at.
- Tricky: the colours of labels, entities and boxes are chosen for white. Each
  needs a partner for dark, and `domain/contrast.ts` checks both.
- Tricky: pictures stay as they are. A picture that was darkened would be
  labeled differently.
- Tests: the unit test for contrast over both themes; axe on the main pages in
  dark.

### 76. Documents with pages

Invoices, contracts and papers come as PDF. Turning them into text loses where
things were.

- A viewer with pages, zoom and search, made with PDF.js from the app itself
  and never from another address.
- Two ways to answer: mark text like an entity, or draw a box on a page and
  type what it says. Both can fill a field with a name ("total", "due date").
- An answer keeps the page and the place, so it can be drawn again anywhere.
- Consensus by field: the value counts, and the place is reported apart.
- Tricky: scans have no text. Boxes work, marking does not, and the page says
  why. Recognising text stays outside.
- Tricky: a PDF is a program of sorts. Scripts, forms and links in it are off.
- Tests: unit tests for matching values and places; DOM tests for the keys.

### 80. Talking to a model while rating it

Pairwise compares two answers written before. Rating a model in a real
conversation means the annotator writes, two models answer, and the better
answer goes on.

- A project names an endpoint per side, asked by the server. The key is
  encrypted like the secrets of item 28.
- The page shows both answers side by side, asks for a preference with the
  rubric, and goes on from the better one, for as many turns as the schema
  asks for.
- Everything is kept with the answer: the texts, the model behind each side,
  the settings and the time.
- Tricky: which side is which. It is drawn anew each turn and never shown, and
  an answer that names its own model is marked for the reviewer.
- Tricky: waiting is work. The time until an answer comes counts, up to a
  limit.
- Tricky: no consensus, since every conversation is another. Review is the only
  check, and settings that need several answers are refused.
- Tricky: cost, with a limit per day as for item 36.
- Tests: integration tests with a stand-in for slow, broken and refused
  answers, and that a reload loses no turn.

### 85. One page over all projects

A manager with twelve projects opens twelve Progress tabs on Monday.

- One table: progress, pace, end by the forecast, agreement, gold accuracy,
  waiting for review, cost against the budget, and a mark for what needs
  attention.
- By month for the organisation: tasks done, cost, people active. With a CSV.
- Projects can get a client or a label of one's own, and the table groups by
  it.
- Tricky: twelve times the queries of the Progress tab would be slow. The
  numbers of a day that is over are kept in a table by a nightly job.
- Tricky: a number here and on the project's own page must be the same. Both
  come from one function, and a test compares them.
- Tests: integration tests for that, for projects a manager is not on, and the
  measurement of item 17.

### 87. Personal data in what is imported

Support tickets and chats are full of names, numbers and addresses. After an
import every annotator can read them.

- After choosing a file the page says what it seems to hold: "mail addresses in
  312 rows", with a few examples. The manager takes it in, masks it or stops.
- Masked text says what was there (`[mail 1]`), and the same address gets the
  same number within a task, so that a conversation can still be followed.
- Rules for mail addresses, phone numbers, card numbers (with their check
  digit), IBANs and IP addresses, and a list of the manager's own.
- Tricky: names have no pattern. The page says that it does not look for them,
  since "nothing found" must not read like "nothing there".
- Tricky: the original is not kept anywhere, and the page says that before.
- Tests: unit tests for each rule, with numbers that only look like one; that
  no log, job or error holds the original.

### 93. Rating what an agent did

A new labeling kind. A model that books a trip or fixes a bug leaves a list of
steps: what it thought, which tool it called, what came back. The last answer
can be right after a dangerous step, or wrong because of the third of forty.

- Schema: the field with the steps, what is asked per step (right, not needed,
  wrong, harmful, with a note), what is asked about the whole run (did it reach
  the goal, a rating per dimension), and whether the first wrong step has to be
  marked.
- A step has a role, a text, and for a tool call its name, arguments and
  result. Rows come as JSON Lines; the usual shapes of chat messages with tool
  calls are read as they are.
- The page shows the run as a list one can fold: long results are cut with
  "show all", JSON is laid out, and `j` and `k` walk the steps.
- Consensus per step by majority, and for the first wrong step the earliest one
  most people agree on. Agreement counts steps, not runs.
- Export as JSON Lines with the answers next to the steps.
- Tricky: a run can have hundreds of steps and megabytes of tool output. The
  page draws what is in view, and the import has a limit per row that it names.
- Tricky: tool output is text of strangers. It is never rendered as HTML or as
  a link that can be clicked by accident.
- Tests: unit tests for reading each shape and for the first wrong step; DOM
  tests for walking and folding.

### 94. Rubrics that come with the task

A form asks the same questions of every task. Judging answers of a model often
needs questions made for that one task: "names the 1987 treaty, 5 points",
"gives a dose, minus 8".

- A question type for item 33: the criteria come from a field of the row, each
  with a text, points (also below zero) and an optional group. The person
  answers met or not met, with a reason where the schema asks for one.
- The score is worked out from the points, shown after the last criterion and
  never typed in.
- Consensus per criterion, then the score from the result. Gold likewise.
- Export: every criterion with its answer, and the score as a column.
- Tricky: seeing the points changes how strictly people judge. Whether they are
  shown is a setting, and it is off.
- Tricky: a task whose criteria were corrected after an import is another task.
  The content hash of item 59 has to include them.
- Tests: unit tests for the score with criteria below zero, one left out and
  ties; integration tests for import and export.

### 95. Math, code and tables in what people read

Answers of models are full of formulas, code and tables. Chats and forms can
show Markdown; pairwise and text classification show plain text with every
star, and no page shows a formula.

- A setting per field, as forms have one: plain, Markdown with
  formulas and coloured code, or code with line numbers.
- A switch on the page shows the text as it was written, since broken
  formatting can be what is wrong with an answer.
- For two versions of code the differences can be marked.
- Tricky: entities need offsets into the original text. The kind stays plain,
  and the settings page says why.
- Tricky: what is rendered comes from the row. It goes through
  `domain/markdown.ts`, which lets no HTML and no scripts through, and pictures
  in it are not loaded from other sites.
- Tricky: formulas need fonts and a library. They are loaded only where a field
  asks for them.
- Tests: unit tests with texts made to break out; a browser test for formulas;
  the size of the other pages stays the same.

### 96. Comparing pictures and sound

Pairwise and ranking (item 29) compare texts. Teams that make pictures, voices
or short clips compare those.

- A field that is compared says what it holds: text, picture or sound. The
  prompt can be either too.
- Pictures side by side at the same size, zoomed and moved together, and one
  over the other with a key that switches between them.
- Sound with one key per side. Starting one stops the other, both can be
  brought to the same loudness, and handing in waits until both were heard.
- Tricky: a file name or its size can tell which model made it. Addresses go
  through item 61 or are hidden like the columns of item 54.
- Tricky: a picture that does not load must not lose the comparison. The task
  is skipped, as image kinds do it today.
- Tests: unit tests for what has been heard; DOM tests for the keys; a browser
  test for two pictures that move together.

### 97. Describing a task page in words

The task builder (item 34) starts with an empty page or a template. Most people
arrive with a paragraph that says what they want and a file of examples.

- "Describe it": a text and up to five rows go to Claude, and a form schema with
  labels, hints, conditions and rule checks (item 35) comes back as a draft in
  the builder, with the preview on the first row.
- Further sentences change it ("make the reason optional"), and each change can
  be taken back like any other in the builder.
- The same for the first version of the instructions.
- Tricky: the answer is data and not trusted. It goes through the same
  validation as pasted JSON, and what does not fit is said and left out.
- Tricky: rows can hold customer data. The page shows what will be sent, the
  rows can be left out, and nothing is sent before the button is pressed.
- Tricky: a page that looks finished is taken as finished. The draft stays a
  draft until somebody saved it and tried one task.
- Tests: integration tests with a stand-in for good, broken and hostile
  answers. Which prompts work well is measured apart, on a list of
  descriptions.

### 98. How right the language model check is

Improves item 36. A trial on past work says how often the check and the
reviewers agree on the day the rules are written. After that nobody looks.

- A tab on the check's page: per rule how often it was right when it failed
  something, how often reviewers sent back what it passed, and both by week.
- Two versions of a rule run over the same decided submissions and are shown
  side by side, with the ones they disagree on first.
- A rule that is mostly wrong is named to the managers, and can be switched off
  with one step.
- Now and then work the check passed goes to a reviewer all the same.
  Otherwise nobody ever learns what it lets through.
- Tricky: reviewers see the result of the check and may follow it. Decisions
  made before it was opened are counted apart.
- Tricky: trials cost money. The page says about how much before they start,
  and they count against the daily limit.
- Tests: unit tests for the rates with small numbers; integration tests for
  what counts as right after a dispute.

### 99. Large imports

A file may have 5,000 rows and 5 MB (`domain/import.ts`). Half a million rows
take a hundred files or a script.

- A file is sent before the import, as pictures already are, kept until the
  import is done and read by a job row by row. JSON Lines and CSV at first.
- The page shows how far it is and can be closed. The batch gets a mark while
  rows are still coming, and nothing of it is handed out before the end.
- All or nothing stays: a bad row stops the import, removes what was written
  and is named with its line. A setting allows up to so many bad rows, which
  can be downloaded.
- Duplicates (item 59), suggestions, gold rows and personal data (item 87) work
  as for small files, on blocks of rows.
- Tricky: removing 300,000 rows again takes long and holds locks. Rows of an
  unfinished import are not visible anywhere, so removing them can take its
  time.
- Tricky: a restart in the middle goes on after the last block and writes none
  twice.
- Tests: integration tests that stop the job between two blocks; the
  measurement of item 17 with 500,000 tasks.

### 100. Renaming and merging labels

Improves items 2 and 77. Once answers use a label it can no longer be renamed
unless the labels are a tree, and nothing can be merged at all. But "Car" and
"Automobile" next to each other is how most label lists look after a month.

- "Rename everywhere" and "Merge into" on the settings page, for labels,
  entity types and boxes. First the page says what would change: answers,
  results, gold tasks, suggestions, rule checks, automations, saved views and
  drafts.
- A job writes it in blocks while the project is paused for new answers, and
  the page says so to the people who work there.
- Versions of a dataset stay as they are. They have the schema of their day.
- Tricky: agreement and gold scores of the past change with a merge, since two
  people who disagreed now agree. Stored scores are worked out again, or kept
  with the date they are from. Undecided; I lean towards working them out
  again.
- Tricky: pay is never touched, although a score that rises could have raised
  it.
- Tricky: an answer on its way while the job runs, which is also the open point
  of item 2.
- Tests: an integration test that looks for the old name in every JSON column
  afterwards, and one with answers sent during the job.

### 101. Passing a hard task on

Somebody who labels medical notes meets one only a cardiologist can judge.
Today the choices are guessing or skipping, and a skipped task goes to the next
person who cannot do it either.

- "Pass on" next to Skip: to a team or to people with a tag (item 46), with a
  sentence on what is unclear. The work done so far goes along as a draft.
- Those who can take it see it first in their queue, with the sentence.
- The manager sees how many are passed on, by whom, for what and how long they
  wait. Many of one kind point at the instructions.
- Tricky: pay. The first person looked at it, so the time counts where work is
  paid by the hour, and a setting gives a part of the rate where it is paid by
  the task.
- Tricky: a gold task passed on says something about the person and nothing
  about the task. It comes back to nobody, and the person is not told.
- Tricky: a draft with the opinion of the first person pulls the second one. It
  opens only when asked for.
- Tests: integration tests for the queue, for the last person with a tag who
  leaves, and for pay.

### 102. Splits that keep groups together

Improves item 60. Train, validation and test come from a hash of each task. Ten
photos of one patient end up in all three, and a model looks better than it is.

- A project can name a field that holds a group (patient, customer, document).
  All tasks of a group get the same part, by the hash of the group.
- The page of a version shows each label's share per part, and warns when one
  is missing in a part or far off.
- Near duplicates (item 59) across two parts are counted and listed.
- Tricky: a part never changes once a version exists, which is a promise. The
  field can therefore be chosen only before the first version, or with a new
  line of versions that starts at one.
- Tricky: with a few large groups the shares cannot be met. The page shows what
  they came to and does not move tasks to make the numbers nice.
- Tests: unit tests for the shares with groups of very different size;
  integration tests that a version and its exports agree.

## Later

### 57. As many answers as a task needs

Every task gets the same number of answers. Easy ones are settled after two,
hard ones are not after three. Item 11 adds people when they disagree. This
one also stops early, and counts a careful person for more.

- Per project a lowest and a highest number of answers and a certainty to
  reach.
- `domain/certainty.ts`: how likely the leading answer is right, from each
  person's gold accuracy, pulled towards the average while there is little to
  go on (Dawid and Skene in its simple form).
- Only for kinds with one label at first. Spans, boxes and forms keep the
  fixed number.
- Tricky: the forecast and the cost of item 52 count answers still needed,
  which becomes an estimate.
- Tricky: a weight per person is a judgement about people. It is shown to
  managers with how it came about, and never used for pay.
- Tests: unit tests with simulated annotators of known accuracy: fewer
  answers for the same share of right results. Integration tests for the
  claim.

### 58. The most useful tasks first

When a model is trained while people label, some tasks teach it more than
others. The order today is import order or shuffled.

- A `_priority` column in an import, and a call of the API that sets it for
  many tasks, so that a script can order the queue by how unsure its model is.
- The queue takes the highest first inside a batch. No value counts as zero.
- The task table shows the number, sorts and filters by it.
- Tricky: the claim is the busiest statement and reads an index. The number
  goes into that index, and the fixture of item 17 has to stay as fast.
- Tricky: with gold spacing on, gold copies need a priority that does not give
  them away.
- Tests: integration tests for the order together with priorities of batches,
  gold spacing and shuffling; the measurement from item 17 again.

### 63. Links between entities

Entity projects mark who and what. Many also need "works for" or "part of":
a link from one span to another.

- `relations` in the `ner` schema: a name, which types it may start and end
  at, and whether it has a direction. The answer gets a list of links.
- Mark a span, press `r`, pick the other one, pick the name. The same with the
  mouse. Links are drawn as arcs and also listed in words, which is what a
  screen reader reads.
- Consensus takes a link when most people have it between the spans that were
  merged. Gold and agreement count links on their own, or a missed span would
  count twice.
- Export: JSON Lines, and brat's standoff format.
- Tricky: removing a span takes its links along, and undo brings both back.
- Tests: unit tests for merging, scoring and the format; DOM tests for the
  keys and undo.

### 75. Labeling video

A new labeling kind: follow objects through a clip, or mark where something
happens.

- Schema: the field with the address, labels for objects, labels for stretches
  of time, and the number of frames per second that counts.
- A box is set on some frames and moves in a straight line between them. The
  timeline shows a row per object, with the frames that were set by hand.
- Keys for a frame back and forth, play, and set or remove a frame.
- Consensus and gold: overlap frame by frame, with the objects of two people
  paired first over the whole clip.
- Export as JSON Lines and as COCO with one picture per frame.
- Tricky: a browser does not stop exactly on a frame. The answer is kept in
  time and rounded to the frames of the schema.
- Tricky: size. Clips come from item 61 and are asked for in parts.
- Tests: unit tests for the line between frames, pairing and overlap; browser
  tests (item 71) for stopping on a frame.

### 81. Finding what the instructions leave open

People rarely disagree at random. They disagree about the same sentence of the
instructions, or about one that is missing.

- A page that gathers the tasks with the least agreement, the comments, the
  disputes that were overturned and the gold tasks most people get wrong,
  grouped by the pair of labels in question.
- On request Claude reads one group with the instructions and suggests what to
  add, with the tasks it goes by. The manager edits it, and it becomes a new
  version (item 47).
- Later the same page says whether agreement on that pair rose after the
  change.
- Tricky: before and after are different tasks. The page shows a range and says
  "not enough to tell" when that is so.
- Tricky: gold tasks must not be described so that people recognise them.
- Tests: integration tests for the groups and for what is sent; unit tests for
  the comparison.

### 82. Who watches the reviewers

Annotators have gold tasks, scores and audits. Reviewers have a number of
reviews.

- Per reviewer: the share sent back and corrected against that of others on
  the same batches, decisions overturned in a dispute, time per review, and
  what audits found in work they let pass.
- Now and then a second reviewer gets the same work without being told, and
  the two decisions are compared.
- Tricky: reviewers get different work. Numbers are compared within a batch,
  and a small one gets no number.
- Tricky: with review stages (item 45) the later stage already is a second look
  and is counted as one, not asked for twice.
- Tricky: the second look must not hold up pay or change the first decision by
  itself. A difference goes to a manager.
- Tests: integration tests that pay and status stay as they are; unit tests
  for the comparison.

### 83. Planning who works when

The forecast (item 52) goes by the pace of the last two weeks. It cannot know
that three people are away from Monday.

- People say on their account how many hours they have per week, for which
  weekdays, and when they are away. Managers can enter it for them.
- The Progress tab uses it: hours needed by kind of work against the hours
  there are, week by week, and which projects fall short.
- A manager can share out hours between projects. The queue suggests the
  project with the most left of its share, and never forces it.
- Tricky: this is personal. Others see "away", never why, and no reason is
  asked for.
- Tricky: people are paid by the task or the hour worked, not by the hours
  they said. Nothing here touches pay.
- Tests: unit tests for the forecast with people away and around New Year;
  integration tests for who sees what.

### 88. A person's own data

People who label can ask what is stored about them and want it gone when they
leave. Today an admin can only take their access away.

- "Download my data" on the account page: account, work with its times,
  scores, earnings, comments and sign-ins, as a file made by a job.
- "Remove this person" for admins: name and address go everywhere, and
  "Former annotator 7" stays with the work, so that consensus and pay runs
  still add up.
- Tricky: some of it has to be kept, for example what was paid. The page lists
  what stays and why. How long is a setting, since it depends on the country.
- Tricky: names are also in texts: comments that mention someone, the audit
  trail, webhooks already sent, backups. The first two are handled, the others
  are named on the page.
- Tests: an integration test that looks for the name and address in every text
  column of the database afterwards.

### 103. Labeling many tasks at once

In a folder of 5,000 photos long runs show the same thing. Opening each one to
press the same key takes most of the time.

- A page for annotators with up to fifty tasks as tiles (item 41): mark some,
  press the key of a label, go on with the rest. For the two classification
  kinds only.
- Each task is still claimed and handed in on its own, so consensus, gold tasks
  and review stay as they are.
- Tricky: time per task becomes the time on the page divided by the tasks. Pay
  by the hour stays right, and the signs of careless work (item 66) have to
  know about it.
- Tricky: a gold task in the grid must not stand out by when it was added.
- Tricky: a claim of fifty tasks blocks them for others, so it runs out sooner.
- Tests: integration tests for fifty tasks of which some were taken away in
  the meantime; DOM tests for marking with the keyboard.

### 104. Reading files from a bucket

Improves items 61 and 86. Data often lies in a bucket already. Today somebody
downloads it and sends it here again.

- A connection per organisation (address, bucket, keys, encrypted like the
  secrets of item 28), and per project a folder with a rule for what is taken.
- Pictures stay where they are and are shown through signed addresses that run
  out. Rows from a JSON Lines file are read into tasks.
- By hand or once a day: what is new becomes a batch, and nothing that has gone
  from the bucket is deleted here. The page lists it.
- Tricky: a signed address must live longer than the task is open, and the
  bucket has to allow this site. "Try it" checks both and says what to change.
- Tricky: a folder with a million files is listed in pages by a job that can be
  interrupted.
- Tests: integration tests with a small S3 stand-in, as for item 61.

### 105. Files through the API and in exports

Improves items 61 and 72. A script can create tasks and cannot send the
pictures for them, and an export has the names of kept pictures but not the
pictures.

- `POST /api/v1/projects/:id/files`, one file or a zip, with the limits of the
  import page. The Python client (item 89) sends a folder.
- An export can bring the pictures along, as COCO, YOLO and Pascal VOC expect
  them in their folders.
- Tricky: such an export is gigabytes. It is written by a job and fetched when
  it is ready, like the files of item 86.
- Tricky: a file sent and never used is removed after a day. The answer says
  until when it is kept.
- Tests: integration tests for limits, wrong types and a zip with more than
  65,533 files, which item 6 left open.

### 106. Notices in Slack and Teams

Improves items 24 and 53. Many teams live in a chat and read neither the bell
nor the mail.

- An address for incoming messages per project or per organisation, encrypted,
  with a choice of which kinds go there: a batch is done, disputes wait, the
  check finds many faults, the budget is at risk.
- A person can link their own account and get their notices there instead of by
  mail.
- Tricky: a channel has readers who are not on the project. A message has a
  count and a link and never a text, an answer, a name or an amount.
- Tricky: ten messages in a minute are switched off by everyone. What happens
  within some minutes becomes one message.
- Tests: integration tests with a stand-in that is slow, gone and refuses.

### 107. Automations with several steps

Improves item 44. A rule has a trigger, conditions and actions that all happen
at once. "When a batch is done, check a tenth of it, and tell the client only
when that went well" is three rules and somebody who watches.

- Steps one after the other, a wait ("two days", "until the audit is done") and
  an either-or.
- More actions: start an audit, start an export, ask the language model check to
  look at a batch, make a version of the dataset.
- The page of a run shows where it stands, and a manager can stop it.
- Tricky: something changes during a wait. Each step checks again whether what
  it is about still exists and is still so.
- Tricky: a rule can start itself through what it does. A run knows what
  started it, and a chain ends after a few links.
- Undecided: drawing it as a chart. A list that indents says the same and works
  with a keyboard.
- Tests: unit tests for the order of steps; integration tests for a restart in
  the middle of a wait.

### 108. Fields of one's own on tasks

The task table (item 40) shows what the app knows. Teams keep the rest in a
spreadsheet beside it: "ask the lawyer", "for the demo", a priority from sales.

- Up to ten fields per project: text, one of several, date, person, tick box.
  Filled in from the table, in bulk or by an import.
- They filter, sort and group like other columns, are in saved views, and go
  into an export when asked for.
- Tricky: annotators and clients must not see them by accident. Each field says
  who sees it, and it starts with managers only.
- Tricky: they are not task data. They change no content hash, no version and no
  result.
- Tests: integration tests for who sees what in the table, the API and exports.

### 109. A calendar of what is due

Improves item 52. A project has one due date. Batches are what is promised to
clients, and they have none.

- A due date per batch, with the forecast for each of them.
- A month over all projects with what is due, what will probably be late and
  when people are away (item 83, if it is there).
- An address that a calendar app can subscribe to.
- Tricky: batches share the same people. A forecast for each on its own is too
  hopeful, so they are taken in the order the queue hands them out.
- Tricky: a calendar app signs in with nothing but the address. It can be
  replaced, and it shows names of projects and dates only.
- Tests: unit tests for several batches one after the other.

### 110. Questions that repeat

Improves item 33. "List every claim in the text and say for each whether it is
true" needs as many questions as there are claims.

- A section can repeat: people add as many entries as they need, between a
  least and a most, each with the same questions. Entries can be moved.
- An entry can point at a place in a text of the task, so that a reviewer sees
  what it is about.
- Consensus: entries are paired by the place they point at or by their first
  answer. Without either there is none, and settings that need several answers
  are refused.
- Export: a list in JSON Lines, and for CSV a second file with a row per entry.
- Tricky: conditions (`shownIds`) look at earlier questions. Inside an entry
  they look at that entry first.
- Tests: unit tests for pairing and conditions; DOM tests for adding, moving
  and removing with the keyboard, and where the focus goes.

### 111. Labeling on a phone

The pages fit a phone, but they were made for a keyboard. Sorting pictures or
rating short texts is work one can do on a train.

- Large buttons at the bottom within reach of a thumb, a swipe for each of two
  labels, and submitting that needs no scrolling. For classification, ratings
  and short forms.
- Two fingers zoom a picture, which item 13 left open, and a box can be moved
  by a finger.
- The app can be put on the home screen.
- A project says whether it may be done on a phone. Long documents and small
  boxes should not.
- Tricky: a swipe by accident hands something in. The last one can be taken
  back (item 22), and a swipe is never the only way.
- Tricky: a browser puts a page to sleep. Time stops then, and a draft is
  already saved.
- Tests: browser tests with a touch screen of 390 pixels.

### 112. What a client is billed

Clients accept batches (item 64) and the payouts know what people are paid.
What the client owes is worked out by hand.

- A price per accepted task or per hour for a project, seen only by those who
  may see money.
- A statement per month and client: accepted batches, amounts, corrections, as
  a page and a CSV for the accounts. It is no invoice, and the page says so,
  since what one needs differs by country.
- Beside it what the work cost, so a manager sees what is left.
- Tricky: a batch that is sent back after it was accepted. A closed statement
  never changes, and the next one has the correction, as pay runs do it.
- Tricky: a price that changes in the middle. It is kept with the batch when
  the client accepts it.
- Undecided: currencies. One per project, and no conversion.
- Tests: integration tests for corrections and for who sees which amount.

### 113. Backups that are tried out

Improves items 7 and 23. The dumps lie on the same machine and are not
encrypted, and whether one can be read back is found out on the worst day.

- Dumps can also go to a bucket, encrypted with a key that is not in the
  bucket. How long they are kept there is a setting of its own.
- Once a week the newest one is read into an empty database, a few numbers are
  compared with the ones written down when it was made, and the result is on
  the server page (item 90).
- Pictures kept in a folder are backed up with it.
- Tricky: a lost key makes every backup worthless. Setting it up asks for the
  key once more before the first encrypted dump.
- Tricky: the trial needs room and time. It says so when there is not enough
  and never touches the real database.
- Tests: a test that makes a dump, reads it back and compares, and one with a
  damaged file.

### 114. Projects that are over

An archived project keeps every row and every picture for ever.

- "Close for good": a last version of the dataset, an archive file with
  results, schema, instructions and the history of decisions, then the data of
  the tasks and the pictures are removed after a time that can be set.
- What stays: the numbers, pay and the audit trail.
- A list of projects nobody has touched for half a year, with their size.
- Tricky: pay runs point at submissions. Their lines hold what is needed, and
  that has to be checked before anything goes.
- Tricky: it cannot be undone. Two people have to agree, and there are seven
  days to change one's mind.
- Tests: an integration test that looks for the texts of the project everywhere
  afterwards; pay reports before and after are the same.

### 115. Passkeys

Improves item 28. Codes from an app can be typed into a false page. A passkey
cannot.

- Add one or more on the account page, with a name and the day it was last
  used. They count as the second step, and signing in with nothing else is a
  setting.
- New recovery codes can be made without starting over, which item 28 left
  open.
- Tricky: a passkey belongs to one address of the app. When that changes, all
  of them stop working. The page for it says so, and codes stay as a way in.
- Tricky: an admin who resets somebody's second step removes the passkeys too,
  and the person is told by mail.
- Tests: integration tests with keys made in the test: another site, an old
  challenge, a counter that goes back; one browser test with a virtual one.

### 116. A sheet that describes the dataset

Whoever gets a dataset asks the same: where is it from, who labeled it, by
which rules, how good is it. The answers are all here, on eight pages.

- A document with every version (item 60): size, labels and their shares, the
  instructions of the day, how many answers per task, agreement with its range,
  results of audits, known gaps. As Markdown and in the head of the exports
  that have one.
- A manager adds what the app cannot know: where the data comes from, what it
  is for and what it should not be used for.
- Tricky: it is read by people outside. No names, no pay, and small groups of
  annotators are not described.
- Tricky: a number without its range looks more certain than it is.
- Tests: a unit test for the text from a version with every number missing
  once.

### 117. Turned boxes

Boxes stand upright. A ship seen from above or a line of text on a photo lies
at an angle, and an upright box around it is mostly background.

- A setting of the box schema. A handle turns the box, and keys do it by one
  and by fifteen degrees.
- Overlap of two turned boxes in `domain/geometry.ts`, which consensus, gold
  scores and agreement already ask.
- Export for YOLO with angles and as corners in COCO; Pascal VOC and plain YOLO
  get the upright box around it, and the export page says so. Item 92 can then
  take turned boxes from other tools.
- Tricky: 90 degrees and zero are the same box with its sides swapped. There
  has to be one way to write it, or two equal answers differ.
- Tests: unit tests for the overlap against a grid that counts, and for equal
  boxes; DOM tests for the keys.

### 118. More like this one

A manager finds one mislabeled task and wants the other forty. The search
finds words. It does not find what looks or means the same.

- Every task gets a list of numbers that stands for its content, made by a
  service the project names or by a script through the API. "More like this" in
  the task table sorts by distance.
- Groups of similar tasks with the label most have, and the ones that differ
  first. Those are often mistakes.
- A batch can be drawn so that it covers all groups and not five hundred times
  the same thing.
- Tricky: PostgreSQL needs an extension to do this fast. Without it the search
  covers one batch and says so.
- Tricky: texts go to a service outside. It is off until a manager names one,
  and item 87 comes first.
- Tests: integration tests with numbers made in the test; a measurement with
  100,000 tasks.

## Maybe

### 32. Keeping the audit trail for a set time

Improves item 15, whose notes say entries are kept for ever. Every sign-in
and download adds a row, and the trail keeps a person's name after their
account is gone. Some organisations have a rule that such records are kept
for a set time and then removed.

- `auditRetentionDays Int?` on `Organization`, set by admins, empty for ever.
  A daily job (item 26) removes older entries and leaves one entry that says
  how many went and up to which day.
- Tricky: the triggers from item 15 refuse every DELETE, on purpose. A way
  through is a function owned by the database owner that the trigger lets
  pass, for example through a setting that only that function sets. Anyone
  with direct database access could use the same way, so the trail becomes
  weaker than it is today. The docs have to say that plainly.
- Tricky: the project activity tab reads the same table, so a schema's change
  history goes with it.
- Undecided: removing entries or only removing the names in them (the actor
  and the person a change was about). I lean towards offering only the
  second, which keeps the trail whole.
- Tests: integration tests that the job removes only older entries of its own
  organisation, leaves its own entry, and that a plain DELETE is still
  refused.

### 51. Polygons and outlines

Boxes are too rough for some image work. A `polygon` kind marks an outline by
its corners.

- Geometry in `domain/geometry.ts`: area, overlap, crossing sides, fewer
  points. Zoom, pan and undo come from the box editor.
- Consensus and gold score by overlap, like boxes. COCO export has a place for
  outlines.
- Tricky: overlap of two polygons with hollows is real work. Drawing both on
  a grid and counting is simple and close enough.
- Tricky: keyboard use, as for boxes in item 13.
- Tests: unit tests for the geometry; DOM tests for keys.

### 70. The interface in other languages

Annotators often work in their own language and read the buttons in English.

- Texts move to catalogues per language, starting with the pages annotators
  use. Each person chooses, and the first choice comes from the browser.
- Right-to-left text in tasks: `dir="auto"` on everything a row supplies, and
  spans, handles and arrow keys that follow it.
- Instructions can have a version per language, with a note when the main one
  is newer.
- Tricky: many sentences are put together in code (`describeNotification`,
  `describeSpanStep`). Each becomes one sentence with places in it.
- Tricky: pages for managers stay English at first. A page must not mix two
  languages.
- Tests: a unit test that every catalogue has every sentence and the same
  places; DOM tests for spans in Arabic.

### 84. Projects people can ask to join

A manager adds each annotator to each project by hand. People do not know what
else there is.

- A project can be listed for the organisation, with a short text, the kind of
  work, the rate and what is asked for (a tag, a passed test).
- Annotators see the list, take the qualification test and are in, or ask and
  wait for a manager.
- A number of places, after which the project leaves the list.
- Tricky: the rate becomes visible to people who are not on the project. That
  is a setting, and the page says who sees it.
- Undecided: whether anyone here needs it. Teams of ten do not.
- Tests: integration tests for the last place taken twice at once and for what
  a person outside the project sees.

### 91. Work that survives a bad connection

Drafts are saved to the server while people work. On a train they are not, and
"Submit and next" waits for the network.

- The next task is fetched while the current one is open, so it is there at
  once.
- Without a connection the answer stays in the browser and is sent when it is
  back. The page always says which of the two is the case.
- Tricky: a task fetched early is claimed early. Its time starts when it is
  shown, and it goes back when the tab is closed.
- Tricky: an answer that arrives after the claim ran out. It is taken if nobody
  else has the task, and otherwise the person is told and keeps the text.
- Tricky: data of a customer on somebody's laptop. It is removed after sending
  and at sign-out, and a project can forbid it.
- Undecided: whether fetching ahead alone is enough. I would build that first
  and look again.
- Tests: browser tests (item 71) with the network switched off between two
  clicks.

### 119. A model as one of the annotators

Suggestions (item 48) are shown to people, who tend to agree with them. A model
that answers on its own, like the second person on a task, would leave people
only the tasks where the two differ.

- A model takes one of the places of a task. Where it and a person agree the
  task is complete, otherwise a second person is asked.
- It has gold tasks and an accuracy like everyone else, and a page that says
  how often it was the one that was right.
- Tricky: a model and a person make different mistakes, and a model makes the
  same one a thousand times. The share it may settle has a limit, and audits
  draw from what it settled.
- Tricky: whoever buys the labels has to know. Exports and the sheet of item
  116 say which results rest on a model.
- Undecided: whether I want this at all. A dataset that a model labeled is good
  for less than it seems.
- Tests: integration tests for places, for a service that is gone, and that it
  never earns anything.

### 120. An interface of one's own

A few tasks fit none of the kinds: a molecule, a map, a game board.

- A project can bring a page of its own, which runs in a frame without rights:
  no cookies, no storage, no network. It gets the task and gives back an answer
  as JSON by messages, and the app checks that against a JSON schema.
- Saving drafts, timing, review and export stay with the app. Review shows the
  same page read-only.
- Tricky: consensus and gold need a rule for answers nobody knows. Equal or not
  equal is the start, with one field that can be named as the main one.
- Tricky: it is code of a stranger in front of annotators. Only admins add it,
  and the frame gets no names.
- Undecided: whether the task builder with items 94 and 110 covers what people
  would really ask for. I would wait for two real cases.
- Tests: a browser test in which such a page tries everything it must not do.

### 121. Tasks sent in through a form

Examples come from people who have no account: colleagues with odd support
cases, volunteers with photos of plants.

- A public address per project with a short form made from its fields. What
  comes in waits in a batch until a manager takes it in.
- With a text the sender agrees to, and a way to ask for removal later.
- Tricky: anything open to the world is found by machines. Limits per address,
  a size, a day, and an address that can be closed at once.
- Tricky: what comes in may be illegal or somebody else's. Nothing is shown to
  annotators before a manager looked.
- Undecided: whether a form service plus the API does this well enough.
- Tests: integration tests for the limits and for a closed address.

### 122. Roles an organisation defines

There are five roles, and what each may do is written in `lib/permissions.ts`.
Larger teams want "a lead who sees quality and no pay".

- A role is a name and a set of capabilities, starting from one of the five.
- The page of a role says in sentences what it may do, and who has it.
- Tricky: many combinations make no sense, such as reviewing without seeing
  tasks. The capabilities need groups first.
- Tricky: nobody may hand out more than they have themselves, and one admin has
  to be left.
- Tricky: every loader has been tested for five roles. With free roles the
  tests have to go by capability.
- Undecided: whether a sixth fixed role would do.
- Tests: the walk over every loader and action, once per capability.

## Shipped

### 1. Drafts that survive a reload

The work page saves the answer in progress and the working time to the
assignment (`draft`, `draftSeconds`) shortly after each change, when the tab
is hidden or closed and when the page is left, and a reload starts from there.
The page body is keyed by assignment id, so nothing carries over to the next
task. Revising sent-back work keeps a draft in the same column, and the
qualification test keeps its answers in `sessionStorage`. Different from the
design: the save is a plain `fetch` to two resource routes
(`POST /work/:assignmentId/draft`, `POST /my-work/:assignmentId/draft`)
instead of an `intent=draft` branch called through `useFetcher`, because a
fetcher whose request fails puts the error page in place of the task. The two
routes check the origin of the request themselves. A save without a changed
answer carries working time only, so a tab that was only looked at cannot
overwrite the draft. A stored draft is fitted to the task schema when it is
read back, and the page says what was left out. A claim that runs out of time
drops its draft too. Because a reload overtakes the closing page's save, that
page also leaves its unsaved work in `sessionStorage`, filed under the user
and removed on sign-out. The details are in
[docs/architecture.md](docs/architecture.md). Still open: a crash can lose the
last seconds before it; a claim that ran out does not hand its draft to the
next claim of the same task; time spent revising is not counted (item 5); the
reset between tasks has no test until the DOM test setup of item 8.

### 2. Safe schema edits once work exists

`diffSchema` in `domain/schema-diff.ts` lists what an edit changes, and
`updateProject` refuses the save when a change would break stored work: 400
with `errors.schema`, which counts the tasks or answers affected and points to
"Duplicate project". The check and the write share one transaction, with the
counts from `schemaUsage`. The settings form shows the same diff while typing,
and a saved edit is logged as `detail.changes.schema = [before, after]`, which
the activity tab words by running the diff again. Different from the design: a
new rubric dimension is refused only while an answer with scores has none for
it, so a dimension removed by mistake can be put back, and consensus now
averages only the dimensions of the current rubric, so the scores a removed
dimension leaves behind stay out of it. Left out: "rename this label
everywhere" and a forced save for admins. Still open: the check is not atomic
with the code that stores answers. An answer committed after the usage count
took its snapshot, or stored by a request that read the old schema before the
save committed, is not caught. Closing that needs every place that stores an
answer to hold the project row while it validates and writes.

### 3. Hotkeys for every action

`domain/hotkeys.ts` holds the one key map: the keys of the work and review
pages with the mode each is limited to, the keys of every labeling interface,
and the label keys (`1` to `9`, `0`, then the letters without `a`, `e`, `f`,
`n` and `s`, the same on every page). The handlers, the list behind `?` (now
also on the review, revise and qualification pages) and the hints next to
buttons are made from it. Pairwise score rows are real radio groups and typed
digits walk them; entity spans are selected with a click, get another type
with a key and are removed with Delete; `s` opens the skip form; on the review
page `s` goes to the feedback box, `e` starts a fix and Escape cancels it.
`use-hotkeys.ts` stops only for text entry, takes digits as typed and reads
the physical key where a layout needs Shift for them, and lets one press
trigger one action. Different from the design: a digit typed while no score
row has focus goes to the first row without a score, so a rubric can be typed
on a fresh page. On a page with several interfaces (the test) the keys go to
the card that holds the focus or was clicked last, which is marked, and to
none before that, not to "the one used last". Approving by key takes two keys
(`a` arms, Enter approves, anything else calls it off) and waits a moment
after each decision, and Ctrl+Enter in the skip form skips. Not built: "submit
on pick". A slip cannot be taken back once the next task has loaded, so it
waits for a way to reopen the last submission. Fixed on the way: entity and
box tasks can be submitted with nothing marked, and the review page starts
fresh for every submission. Still open: letters follow the typed character,
so they need a Latin layout; the list of shortcuts does not take focus (item
8); a removed span can be put back once, a removed box not at all (item 13).

### 4. Review sampling and reviewer reservations

A project has a "Share to review" (`reviewSamplePercent`, 0 to 100).
`submitAssignment` decides once, with the random function passed in, and
stores the outcome in `Assignment.reviewSample`; work that is not drawn is
accepted at once and can complete its task. New and flagged annotators are
always reviewed, and the quality page shows the reviewed share of each
annotator's work. "Start reviewing" is a POST that reserves the oldest free
submission in one statement with `FOR UPDATE SKIP LOCKED`, holds lapse after
15 minutes unless the review page renews them, which it does while the
reviewer works, and a decision is one conditional write. Different from the
design: the outcome of the draw has its own column, the first-ten rule counts
submissions that went to review (work done while review was off does not use
it up), a submission opened from the list is reserved with a button before
the form appears, and deciding on a submission another reviewer holds is
refused. Still open: pulling an accepted, unsampled submission into review
later as a spot check, and releasing or taking over a hold before it lapses.

### 5. Earnings page and rates frozen at submission

`submitAssignment` copies the project's `rateCents` and `payMode` onto the
assignment in the write that stores the answer, and `payoutReport`, its CSV
and the new `/earnings` page read the copy. `computePayouts` groups by
project, pay mode and rate. The day work became payable is stored in
`Assignment.payableAt` by the write that accepts it, and both reports go by
it. `/earnings` shows a person their own blocks for a range and, whatever the
range, what is waiting for review or was sent back. Revising time is added to
the active time. Different from the design: the payable day is a stored
column and not derived, and work accepted before the upgrade keeps its
submission day, so no past report changes; check constraints refuse a
submitted row without its rate and accepted work without its date; a revision
is credited at most the project's time limit and a task three limits in all,
because revising has no deadline, and a person's time is credited once
across all their work through the stretches of time already credited; and
hourly rounding moved into one integer function. The page says that nothing
is marked as paid, because the portal does not record payments. Still open: the rates of work from before the
migration are the project's rate of that day, which is an approximation, and
marking a period as paid, bonuses, reviewer pay and other currencies remain
out.

### 6. More import and export formats

One table, `EXPORT_FORMATS` in `domain/export.ts`, feeds the download route
and the export page. New in it: CoNLL BIO tags for entity projects (with a
tokenizer in `domain/tokenize.ts`) and YOLO and Pascal VOC for boxes, as a
zip from a writer in `domain/zip.ts`. Exports stream task by task and name
annotators by a pseudonym unless `annotators=email` is asked for. Import
reads JSON arrays, tab-separated and semicolon files, and `Batch.format`
grew `JSON` and `TSV`. Different from the design: a file is imported
completely or not at all, so "skip invalid rows" is gone; the JSON Lines and
CSV exports can be imported again, the consensus coming back as the gold
answer, and the CSV export got `submitted_at`, `answer` and `data` columns
for that; CSV cells that a spreadsheet would run as a formula are guarded;
the upload is cut off at 5 MB while it is read; a batch is refused when the
schema changed under it; and the count of spans that do not line up with
tokens is on the export page, on request, because a stream cannot report it.
The zip is read back in the tests by Python's `zipfile` and a small reader
instead of `fflate`. Still open: a zip holds at most 65,533 tasks (no zip64),
COCO keeps its box list in memory while it streams the images, and the
annotations of single annotators do not come back from a re-import.

### 7. Scheduled backups

A `backup` service in `docker-compose.yml`, behind the `backup` profile, runs
`docker/backup.sh` in the `postgres:17-alpine` image: a `pg_dump` into
`./backups` once a day, keeping the newest seven. It is a shell loop with
`sleep`, not cron. The age of a dump and the order of pruning come from the
time in the file name, never from modification times, and after every attempt
the loop pauses before the next. Different from the design: a dump right away
is `docker compose run --rm backup once`, because without an argument the
service is the daily loop, and that makes a dump at the start only when the
newest one is older than a day. A restore is part of the script
(`backup restore <file>`), loading the dump into a new database and swapping
it with the old one in one transaction, so that a database with the name
exists at every moment. Dumps dated in the future are never pruned and do not
count towards the seven. CI runs `docker/check-backup.sh` after
the tests, with the demo data in: the loop and the pruning against made-up
clocks, then a real dump, a restore into a scratch database and the row
counts. Still open: the dumps are not encrypted and stay on the same disk
unless `BACKUP_DIR` points elsewhere, and nothing warns when a dump fails
apart from the service's log.

### 8. Accessibility pass

Every labeling action now has a keyboard path: entity spans are marked with a
word cursor (arrows, Shift to extend, Enter), and the list under a box image
says each box's label and position and hands focus to it. Classification
labels, the pairwise preference and the review score are real radio groups.
Focus moves to `<main>` after a navigation and to the next task after "Submit
and next", which a live region announces; span and box changes, the time
left and a failed draft save are said too. The list of shortcuts is a modal
dialog that keeps and gives back focus. `text-slate-400` is gone, `aria-sort`
is on the `<th>` and each rationale has its own id. More time can be asked for
three times per claim, each in the last two minutes (a new `extensions`
column); a first submission is still credited at most two time limits. A `dom` test project runs
axe over the four interfaces and the main pages, with one shared helper and
only `color-contrast` switched off; contrast is worked out from the
stylesheet in a unit test instead. Different from the design: the contrast
check is automated rather than by hand, and the countdown speaks at 10, 5
and 1 minutes. Still open: target sizes, reflow and the colours a schema
picks for its entity types are still checked by hand, and there was no
session with a real screen reader.

### 9. Disputes on review decisions

An annotator can dispute a send-back or a correction from
`/my-work/:assignmentId`, once per decision and within
`Project.disputeWindowDays` (14 by default, 0 turns disputes off). Anyone who
can review, except the reviewer who decided and the annotator, settles it on
the new Disputes tab with a note. Overturning is one transaction: the review
keeps its row and gets `overturnedAt`, the submission becomes approved, the
task is refreshed, and every reader named in the design skips the overturned
review. An overturned send-back is dated at the overturn; an overturned fix
keeps its date. Sent-back work cannot be revised while its dispute is open.
Different from the design: the window is a project setting instead of a fixed
14 days, the dispute stores a copy of the answer it was about, the annotator
can withdraw an open dispute, and a dispute is not opened when nobody but the
deciding reviewer could settle it. Since item 5 the pay reports go by the day
work became payable, so an overturned send-back shows in the period of the
overturn and never in the one it was submitted in. Still open: gold scores
and low QA scores on approved work cannot be disputed, and nobody is told
about a new dispute or its outcome except by the tab count and the "My work"
page.

### 10. Gold tasks: add, fix and rescore

On the task page a manager can change a gold answer, rescore, retire a gold
task or bring it back, and copy a completed task into a gold task (also for
several tasks from the batch page). Every change is kept in `GoldRevision`
with who, when and why. Annotators see their score and the expected answer
after submitting unless the project turns gold feedback off, the quality page
lists the gold tasks with the lowest scores, and batch progress counts gold
apart. Different from the design: an edit does not rescore by itself. The
page first says how many scores change, whose accuracy moves and who crosses
the flag, and the manager applies exactly that plan. The copy does not go
into a batch named "Gold" but among the open tasks of a batch that is being
worked on, without the original's id, because annotators see the batch name;
a task and its copies are one item that nobody is handed twice; and the work
page gets no id of the task, only a reference cut from the claim's id. Gold
feedback is on for new projects and off for the ones that existed before. Pay
and past qualification attempts never follow a rescore. Still open: gold spacing is left to item 12 (a copy takes
the position of a random open task), a retired task that someone has claimed
can still be submitted, and the server does different work for a gold
submission than for a regular one, which a patient observer could measure.

### 11. Low-agreement tasks: extras and adjudication

Off by default. With `agreementThreshold` set on a project, a task that has
its accepted answers is compared once with the threshold (in whole
percentages, the agreement each kind already has); under it the task gets an
extra slot, up to `maxExtraAnnotators` (0 to 3, default 1), filled through the
normal queue, and after the last one it goes to `ADJUDICATION`, majority or
not. A reviewer or manager who did not label the task settles it from the task
page with one of the accepted answers, the consensus or an answer of their
own, with a reason; that answer is stored as the consensus with who, when and
why, and later reviews leave it alone. A manager can send a task that waits
for an extra annotator to adjudication at once. The JSONL export says
`majority` or `adjudicated`, the quality page counts both, and the batch
filter, batch list and progress know the new status. Different from the
design: the threshold is a whole percentage and the comparison rounds the
agreement the same way, so two against one meets 67%; the rule only runs on
open tasks, so changing the settings never reopens a completed one; an
adjudication tab is only shown while the threshold is on or tasks wait. Left
as the roadmap leaned: adjudicated answers do not feed back into annotators'
numbers. Still open: a task already waiting for an extra keeps that slot when
the number of extras is lowered.

### 12. Queue order, batch priority and gold spacing

Managers set a priority on a batch and pause or resume it from the batch page,
with activity entries; the batch list shows both. A project can hand out tasks
in import order or shuffled, and can space gold tasks out ("about one gold
task in every N"). The whole choice is one statement, `nextTaskSql`, that
picks and locks the task (`FOR UPDATE SKIP LOCKED`) and is the same for the
same inputs. Different from the design: every hash is an HMAC keyed with a
random secret per project that never leaves the server, so neither the
shuffled order nor gold timing can be worked out from ids; gold spacing is a
draw without memory (each claim is gold with a chance of 1 in N, with a cap
on streaks) instead of counting submissions, never makes the first task of a
session (30 minutes without a submission) gold, and falls back to the other
kind so the queue never runs dry. New indexes on
`Task(batchId, status, position)` and `Task(batchId, status, isGold,
position)` serve import order; shuffled order sorts the open tasks of one
batch at a time. Still open: the daily limit, a manager releasing a claim and manual
assignment, as planned, and the measurements of item 17.

### 13. Moving, resizing and zooming boxes

A selected box can be dragged, resized from eight handles, and moved and
resized with the arrow keys; `n` puts a new one in the middle of the view, so
the box interface works without a pointer. The view zooms (wheel, `+`, `-`,
`f`, buttons) and pans (Space with a drag, or a plain drag in a read-only
view). Zoom and position are kept per assignment for the session and never
reach the draft or the answer, which stay in image pixels. Undo and redo
(`Ctrl+Z`, `Ctrl+Shift+Z`, buttons) cover drawing, moving, resizing,
relabelling and removing. The maths is in `domain/geometry.ts` (hit testing,
`moveBox`, `resizeBox`, the view) and `domain/history.ts`, and the keys are
rows of the key map. Different from the design: resizing by keyboard is a
mode (`r` makes the arrows resize) and not a second modifier, because Alt and
Ctrl with the arrows belong to the browser, the system and screen readers, and
Shift is the ten pixel step; `r` is therefore no label letter any more. Boxes
got no ids: the selection travels with every history step instead. A move or
resize that is let go more than 24 pixels outside the picture is taken back,
like one cancelled with Escape or by a lost pointer; within that margin the
box stops at the edge. A read-only picture leaves the wheel and touch to the
page until it has been zoomed with a button or a key. Still open: no pinch
zoom on touch screens; entity spans keep their one-step undo and do not use
the history yet; on an AZERTY keyboard `-` is on the 6 key, where the label
wins, so zooming out there takes the number pad, the wheel or the button.

### 14. Image classification

A new kind, `image_classification` (`imageField`, `labels`, `multiple`), with
a `TaskKind` enum value and a migration. The answer is `ClassificationAnswer`
and goes through the same validation, consensus, gold scoring, agreement and
export as text classification; the label group was taken out of the text
interface (`label-choices.tsx`), keys included, and both kinds use it. The
places TypeScript does not point at were found by hand and are now listed
under "Adding a labeling kind": `categoricalValue` names every kind and has no
default, the quality page asks `isCategorical`, `mainField` and `isImageKind`
cover the preview, the batch search and the image check of the import,
`KIND_NAMES` and the test helper use the app's own maps. An image that does
not load shows its address and points to Skip, on box tasks as well, and
nothing can be labelled or handed in until it loads;
`TaskContext` now hides `width` and `height` only for boxes. Image addresses
follow the rule from item 6 and the server never fetches them. The demo has a
fifth project. Decided: a new kind rather than an `imageField` on text
classification. Still open: uploading images, which stays out because the app
stores no files.

### 15. Audit trail

`Activity` belongs to an organisation, may be about no project and keeps the
actor's name, so an entry outlives the account and the project. Every change
managers, reviewers and admins make is written in the same transaction as
the change: projects, settings (`detail.changes` maps a field to
`[before, after]`, the instructions as two lengths), batches, members,
qualification resets, gold tasks, review decisions, settled disputes, people,
roles and passwords, plus sign-ins, lockouts of known accounts and the three
downloads. `/audit` for admins has filters for person, action, project and
days, pages and a CSV download; the project tab has pages. Different from the
design: entries are append-only in the database too, through triggers that
refuse UPDATE, DELETE and TRUNCATE and let only a foreign key cascade clear a
link or remove an organisation's entries; review decisions
and settled disputes get a short entry (whose work, which task, the decision,
the QA score or the outcome) although their rows exist, because they change
pay and quality and the trail should show them in one place; a gold edit no
longer stores the old and new answer, and old entries lost that text in the
migration; only admins see `/audit`, project managers see their projects'
tabs. Tasks settled in adjudication and sent there by hand (item 11) are
recorded as well. Still open: entries are kept for ever, and someone with the
database owner's rights can still drop the trigger.

### 16. API tokens and a JSON API

Tokens are made, listed and revoked on the account page; a token is shown
once, stored as its SHA-256 and a prefix, has a name, an expiry, a last-used
time (written at most once a minute) and is read-only unless writing is asked
for. `requireApiUser` is the only code that reads one and returns the same
`CurrentUser` as the pages, with the role read on every request, and
`apiRoute` marks the routes that take a token, says whether each reads or
writes, refuses a read-only token on a write in one place and answers JSON
errors. The routes are the five of the design, plus a JSON 404 for anything
else under `/api`. Each token may make 120 requests a minute. Different from
the design: the import page and the API share `importFile`, the download and
the API share `labelExport`, and the task page and the lookup share
`requireTaskViewer`, so no check exists twice; the lookup lists every task
with the external id, as ids are unique only within a file; the key is kept
with the SHA-256 of the body, and a used key with another file answers 422;
an `/api/` path refuses the session even in a route that forgets `apiRoute`;
making
and revoking tokens is in the audit trail. Still open: webhooks and scopes
beyond read-only, and the limit is per process like the sign-in limit.

### 17. Faster on large projects

Measured on a fixture of 200,000 tasks (half complete, 40% full and waiting
for review, gold every 50th), old and new code side by side on the same data,
with identical results for the pick, the dashboard count, the schema check and
the quality page. Claiming: `Task.takenSlots` counts a task's active claims
and submissions, kept by a trigger on `Assignment` in the statement that
writes it, so no code path can miss it; `eligibleFor` compares it on the
task's row, and `claimNextTask` and `countAvailable` mark expired claims first
so the counter equals the old count. A claim past 80,000 full tasks went from
about 300 ms to 80 ms and the dashboard count about three times faster; a
shuffled claim hashes and sorts only tasks with a free slot, about 650 ms to
120 ms. Quality: two statements in place of nested relations, about 25 s to
4 s, with the per-annotator loop unchanged. Schema check: each different
answer is taken apart once and counted as many times as it occurs, 2 to 3 s
to under 1 s for classification (no gain for entities or
boxes, where answers are all different). The annotator page has pages. CI has
a 20,000 task fixture and asserts work done, not time: assignment rows read by
the claim, the number of times answers are unnested, the statements the
quality page runs, and a random series that compares every counter with a
fresh count. Different from the design: export paging and streaming had
already come with item 6, so this item adds nothing there; counts per
annotator stay in the JavaScript loop over rows read in SQL instead of a
`GROUP BY`, which keeps the results the same to the last digit. Left out: the
import cap stays at 5,000 rows and 5 MB, since nobody has asked for more, and
the schema check still runs on each load of the settings page. Still open: a
claim still visits each full task's row (an index cannot hold a comparison
with the project's overlap), and the trigger makes bulk inserts of
assignments slower, which only a fixture does.

### 18. Pre-labeling hook

Tasks can carry a suggested answer, from a `_prediction` column in the import
or from the project's rule, with `suggestion` and `suggestionSource` on
`Task`, `prelabel` on `Project`, and `fromSuggestion` and
`suggestionUnchanged` on `Assignment`. Rules are entries of a registry in
`domain/prelabel.ts` with one function type; the two that ship are keyword
lists for classification and phrase lists for spans (longest first, no
overlaps), capped in number and length, with no regular expressions and no
service. Everything suggested is checked like an answer. The rule runs after
the import, off the request, with a 15 second limit, and the batch page shows
its state and runs it again. The work page shows the suggestion in a dashed,
labelled box and fills nothing in until "Start from the suggestion", so a
suggestion is never handed in without an action; a draft wins. Suggestions
count nowhere: not in consensus, agreement, gold scores or pay. The quality
page shows each annotator's unchanged share and time and scores the
suggestions against gold, with a note that agreement leans towards the
suggestion; the export carries the suggestion and how each annotation used
it. Different from the design: gold tasks get the rule's suggestions like any
other task, because a task without one would stand out as gold, but never a
file's: a `_prediction` on a `_gold` row is refused and a gold copy keeps only
a rule's suggestion; a project with file predictions and no rule gets a note
on the quality page that its gold tasks can be told apart. Everyone sees the
suggestion, as the item leaned. Matching is one left-to-right pass with a
fixed cost per task, "Continue" goes on after a timeout and "Run again from
scratch" follows a rule change, tasks someone has been handed are never
touched, and taking a suggestion is recorded on the server when it happens.
Still open: the rule runs in the web process, so a run cut short by a restart
only goes on when its batch page is opened; the CSV export does not carry
suggestions; image classification and boxes have no rule.

### 19. Releasing a claim and a daily task limit

Admins and project managers release a claim from "Claims" on the task page
(`intent=release-claim`, `releaseClaim` in `models/queue.server.ts`), under the
lock order of a submission: the annotator's work clock, the task row, then
the claim, with an `assignment.released` audit entry in the same
transaction. The confirmation says how long the claim has run, whether a
draft is lost and whether its time is paid. As the item leaned, the release
credits the time the draft saves recorded through `lockWorkClock` and
`creditTime`, but only on hourly projects, where time is what is paid; a
per-task project pays per accepted task, so nothing is credited there. The
released row carries the credited seconds, the rate and a payable date, and
payouts and earnings count it as time without a task, which needed the
payable-date check constraint widened for released rows with an hourly rate.
`Project.dailyTaskLimit` (empty is no limit) is in the settings form and the
settings audit diff. A claim counts the person's submissions in the project
since midnight UTC plus the claims they hold, under a lock on their work
clock as the item leaned, so two tabs cannot both pass; a tab that finds the
other tab's new claim under the lock resumes it. Skips do not count.
`countAvailable` answers 0 at the limit, and the project page says when the
next day starts. Different from the design: `releaseClaim` also takes the
project, so a claim can only be released from its own project's page. Left
out, as the item suggested: raising the limit for one person. Still open: a
resubmission moves `submittedAt`, so revising sent-back work counts towards
the day it is handed in again.

### 20. Signing out everywhere

`User.sessionVersion` and a `v` in the cookie, compared in the query
`getCurrentUser` already makes. The number goes up when an admin sets a
password, when a person changes their own (that tab gets a new cookie in the
same response), with "Sign out everywhere" on the account page and with "End
sessions" on People; the last two are `person.sessions_ended`, told apart by
`detail.own`. A cookie without `v` reads as 0, so the upgrade signed nobody
out. API tokens are left alone: the account page names the ones that still
work next to the button and after a password change, and People shows the
person's working tokens after "End sessions" or a new password, each with a
Revoke button. Different from the design: that admin revoke is new
(`revokeApiTokenOf`, recorded with whose token it was), since a link to the
person's own account page would not have helped the admin. "Sign out
everywhere" signs out this browser too, and admins end their own sessions from
the account page, not People. An open work page still reaches "Draft not
saved" through the redirect. Also beyond the design: removing a person bumps
the version and revokes their tokens in that organisation, so a re-add brings
neither back. The version is per account, so ending sessions signs the person
out of their other organisations too, and People says so. Still open: a list of sessions with device and
time, which needs a table of sessions.

### 21. Spot checks and letting go of a review hold

Reviewers and managers get "Spot check" on the annotator page and the task
page next to accepted work that no reviewer has seen (`NOT_REQUIRED`, not
gold or qualification, no review yet, not their own). The review page opens
it in spot-check mode: a QA score, a verdict (fine, or would have sent it
back, which needs feedback) and feedback the annotator sees on "My work".
`recordSpotCheck` stores a `Review` with `spotCheck` set and an audit entry,
under a lock on the submission's row only, and changes no status, pay, task
or consensus. Every reader of reviews says what it does with them: the
quality page and its CSV count spot checks in a column of their own and
keep them out of the approval rate, the reviewed share and the QA score;
the reviewer's dashboard numbers and the label export's QA score leave them
out; disputes and the revise page look only at real decisions, so a spot
check cannot be disputed; "My work" shows its feedback. The review page has
"Let go of it" for the reviewer who holds a submission, and the review
queue "Release" for managers, a conditional write on the holder the page
showed, with an audit entry. Decided on the open point: a spot check takes
no fix, so it never touches a consensus, adjudicated or not; a reviewer who
finds a wrong answer says so in the verdict and feedback. Still open: a spot
check is not offered from the review queue itself, and there is no way to
pull a batch of someone's work in for spot checks at once.

### 22. Taking back the last submission

For two minutes after a submission the work page offers "Take back the last
task". `takeBackSubmission` in `models/queue.server.ts` makes it sent-back
work the annotator revises on `/my-work/:id`, with `takenBackAt` as the
marker and the answer as the draft, and `takenBackFrom` keeps the review
status it had, which the resubmission returns to, so the review draw is
kept. The rule is `takeBackRefusal` in `domain/take-back.ts`, a pure
function with unit tests for every case: the annotator's last submission in
the project, within the two minutes, never reviewed or spot checked, and
either `PENDING` without a live hold or `NOT_REQUIRED` on a task that is
still open and not yet measured for agreement. The write repeats it in its
`where`, after locks on the task row and then the submission's row, so a
spot check at the same moment is seen. Work that needed no review keeps the
payable date of its first submission when it is handed in again. Gold is refused with gold feedback on and offered with it off, and
scored again on resubmit. The credited time and the rate stay, and revising
adds time within the revision cap. Decided: a submission can be taken back
once, so the window cannot be stretched, and the annotator's acceptance
numbers do not count it as sent back. No key, as the item leaned. Left out:
"submit on pick" for single-label classification, which the item allowed
for a later PR. Still open: the offer is on the work page only, so after the
last task of the queue, which lands on the project page, there is none; on
the earnings page taken-back work shows under "sent back".

### 23. Backup status the app can see

`BackupRun` rows (start, end, ok, file, bytes, message, interval) written by
`docker/backup.sh` with `psql` after every attempt, with psql variables so a
message cannot break the statement; a missing table is a line in the log and
`BACKUP_STATUS=off` writes nothing. Admins get "The last dump failed" and "No
dump for N hours" on the dashboard's needs-attention list once a row exists,
with the last good dump and a note that after a restore the list ends at the
dump before the restored one. Decided: late means the newest good dump is 1.5
intervals old, using the interval the newest row carries, so the app needs no
setting of its own; `/healthz` carries nothing; only admins see it, since a
dump holds every organisation; encryption is left to the disk and documented.
The restore check leaves `BackupRun` out of its comparison and checks the
rows on their own (one fewer in the copy). After review: rows are read in
the order they were written (by id), not by the container's clock; a failed
row keeps pg_dump's error line in ASCII; the script keeps the newest 500 rows.
Still open: nothing reaches anyone who does not open the dashboard.

### 24. Notifications inside the app

`Notification` (person, organisation, kind, project, link, detail, created,
read) with `@@index([userId, readAt])`, written by `notify` in the
transaction of each event: a send-back or a fix (`recordReview`), a dispute
opened (to admins and managers, as the item leaned), a dispute settled (to
the annotator and the reviewer who decided), a gold rescore that changed a
score (only with gold feedback on), a claim a manager released and changed
instructions (to the project's members). Nobody is told about their own
action, and a notification holds no answer, feedback or reason. The header
counts the unread ones of the signed-in organisation; `/notifications`
pages through them, unread first, and marks them read with a POST once they
are on screen (or "Mark all as read"), never on a GET. Read ones older than
90 days are removed by that post; a job of item 26 could do it instead, but
a person's own page is the one place that reads them. The instructions
notices are written after the settings save commits. Left
out, as the item suggested: mail through an SMTP server. Still open: no
notice reaches someone who never opens the app, and a qualification test or
a review queue that fills up tells nobody.

### 25. Marking a pay period as paid

`PayRun` and `PayRunLine`, copied from the payout report when an admin
closes a period on `/payouts`, and `Assignment.payRunId` set in the same
transaction on exactly the locked payable rows without a run. A period that
is not over in UTC, or that overlaps a run, is refused. The CSV of a run is
read from its lines, and `/earnings` shows each block as paid (with the day)
or not yet. Triggers make runs and their lines append-only, keep the pay
fields of paid work as they were, and move a payable date that lands on a
closed day to the moment of the write, so late credit is paid in the next
run; a pay run advisory lock orders a close against such writes. Closing
and each run CSV download are in the audit trail. Decided: runs are never
reopened. Revision time only goes to work that is not payable yet, so the
credit needs no date of its own. Left out: adjustment lines for mistakes and
bonuses, which the item leaned towards; they are the way to correct a run,
and a later item. Still open: closing is for the whole organisation, not per
project.

### 26. Background jobs that survive a restart

`Job` rows (kind, payload, run at, attempts out of a maximum, lease, last
error, done or failed) and a loop in `lib/jobs.server.ts` that takes due jobs
with `FOR UPDATE SKIP LOCKED` in one statement, runs the handler that
`JOB_HANDLERS` names outside any transaction of its own, and marks the job
done or puts it back after 30 seconds, doubling up to an hour, until its
attempts run out. The web process runs the loop from `entry.server.tsx`
unless `JOBS_IN_WEB=false`; a `worker` compose service (profile `worker`)
runs the same build through `docker/worker.mjs`. The suggestion rule moved
onto it: `startPrelabel` adds a keyed job in the transaction that marks the
batch `PENDING`, `isPrelabelRunning` reads the job, and "Continue" and "Run
again from scratch" add one with their change. Decided: polling every five
seconds, plus a wake-up in the process that added the job; one open job per
key under an advisory lock instead of a partial unique index, which Prisma's
schema cannot hold. Beyond the design: finishing and putting back name the
attempt, so a run whose lease ran out cannot undo a newer one; the migration
turns batches left `PENDING` into jobs; the batch page no longer starts a run
when it is opened. Still open: finished jobs are never removed and nothing
lists them.

### 27. Undo and redo for entity spans

The spans of `components/labeling/ner.tsx` go through `domain/history.ts`
like the boxes, with the picked span in each step, in place of putting back
the last removed span. `Ctrl+Z`, `Ctrl+Shift+Z` and two buttons, as `undo`
and `redo` rows of the key map in place of `undoRemove`. Marking, removing
and changing a type are steps. Any answer set from outside the interface is
one step of its own, which covers "Start from the suggestion" as the item
asked (undo goes back to the empty answer and stops, and takes back the
server's mark that the suggestion was taken) and also a tab's unsaved work
put back on load. `Ctrl+Y` is a second redo key for spans and boxes. Each undo and redo says what came back, went or
changed type (`describeSpanStep`). The history is in memory per assignment;
a reload starts from the draft with none, as the docs say. Still open: the
word cursor stays where it was after an undo instead of moving to the span
that changed.

### 28. Two-step sign-in

TOTP in `domain/totp.ts` (tested against the RFC 4226 and 6238 vectors),
set up on the account page with the secret as text and as a QR code drawn
on the server by `qrcode`, turned on by one right code, with ten recovery
codes kept as SHA-256. After the password the cookie holds only a pending
sign-in until `/login/two-step` gets a right code. Decided: the secret is
encrypted with AES-256-GCM under a separate `TOTP_KEY`, asked for in
production only once someone uses the feature; a code works once through
the stored time step, moved forward in one conditional update, with one
step of drift either way. Wrong codes are limited per account and client
address so a guesser elsewhere does not lock the owner out; the address
comes from `X-Forwarded-For` only with `TRUST_PROXY=true`, since the app
never sees the socket, and without it the limit is per account. The
organisation rule on People asks it of admins and project managers, who are
kept on their account page until they set it up; an admin can only turn the
rule on with their own on. Turning it on and an admin's reset end the
person's sessions. After review: the rule covers API tokens (none made
while held, and existing ones refused until the person has a second step),
twenty wrong codes per account per hour are refused from anywhere, turning
it on or off asks for the password, and compose publishes the app on
127.0.0.1 only and has no default `TOTP_KEY`. Still open: passkeys, and new
recovery codes without a reset.

### 30. Webhooks

`Webhook`, `WebhookMessage` (one event for one webhook, with its body) and
`WebhookDelivery` (one attempt), and a page linked from the settings. Decided:
a webhook belongs to one project. Every transaction that changes the result of
a task calls `taskChanged`, which writes the message and its job in that
transaction; gold and qualification tasks stop there and are in no count.
Beyond the design: `task.reopened` when a complete task is open again,
`corrected` when its answer changes, `batch.completed` also when the last open
tasks move away, and an advisory lock per batch so that two people finishing
it at once send one event. The sender looks a name up once, refuses it when
any answer is not public and connects to what it checked;
`WEBHOOK_INTERNAL_HOSTS` lists the exceptions. Secrets are encrypted with
`TOTP_KEY`, and without it production makes no webhook. A failure holds the
whole webhook back, so a dead address does not fill the job loop. Still open:
what happened while a webhook was off is not recorded, and one that turns
itself off has no audit entry.

### 31. Rate limits shared between processes

`RateLimiter` counts in the UNLOGGED table `RateLimitHit` with one `INSERT
... ON CONFLICT DO UPDATE ... RETURNING count` per attempt, for the sign-in,
the second step (item 28) and the API. `hit` and `reset` are async; a
limiter has a name that prefixes its keys. Different from the design: one
row per key rather than per key and window, rolled over in place when its
window is past, so a window still starts with the first attempt as before
and a burst is never split by a clock boundary. `justLocked` is true for
exactly one attempt, since the row puts concurrent ones in line. Decided:
always the table, no memory limiter left, so there is one code path. Old
rows go every thousandth attempt in a process, not on a row count. After
review: keys are stored as SHA-256 with the limiter's name and a hashed
subject, an email over 254 characters is refused before any lookup, pruning
is not awaited, and the sign-in counts only wrong passwords per email and
address, so nobody can lock an owner out from elsewhere; an email guessed
at from many places gives every address three tries. Second review: the try
is reserved before the password is checked and given back when it is
right, so parallel bursts gain nothing; the client address is the socket's
peer, handed in by a small production server (`docker/server.mjs`) in place
of `react-router-serve`, or `X-Forwarded-For` with `TRUST_PROXY=true`, so the
limit applies everywhere; the compose file has no sample `SESSION_SECRET`
and the container makes one on first start, and production refuses a
published sample. Still open: behind a proxy without `TRUST_PROXY`, all
clients share the proxy's address.

### 33. Custom form tasks

A manager can compose the page of a project from components: texts, Markdown,
code and pictures of the row, and seven kinds of questions, in sections of one
or two columns, shown or hidden by an earlier answer. The kind `form` goes
through everything the other kinds do. Consensus is made question by question
(majority, median, no free text) among those who were asked; gold scores are
the share of expected answers that match; kappa reads the one question the
form names as its main one. "Nothing entered yet" is a missing value and never
the same as No. Schema edits are checked per component. Left out: a rule that
suggests answers for forms, and weights for questions. On a form, the rule
checks (item 35) read its texts, the language model check (item 36) its
questions and answers, the review view (item 37) compares question by
question, and the table (item 40) filters on the main question.

### 34. Visual task builder

The project form edits the task page with controls, for all kinds: a palette,
the page, the properties of the picked component and a preview for custom
forms, lists of labels, entity types and rubric dimensions for the others. The
JSON is a second tab over the same state, with one undo history. Every move
has a button and a key and is said aloud. The preview is the real interface on
an example or a task of the project and stores nothing. What an edit would
break is shown on the component it is about. The edits are pure code in
`domain/task-builder.ts`; see "The task builder" in `docs/architecture.md`.

### 35. Rule checks before a submission

`Project.checks` holds the rules, `CHECK_RULES` in `domain/checks.ts` defines
them, and `checkBeforeStoring` runs them in the transaction that stores a
submission or a revision, before scoring and credit. The page runs the same
code for an answer without a round trip, but always posts, because the server
decides and counts. A confirmation names the exact warnings that were shown,
so new ones are asked about again. "A label that needs another field" is a
label that needs another label or a text. The working-time rule uses the time
the browser counted, bounded by the time since the claim, and never asks for
more than half the time limit. Firings are counted once per check and claim in
`CheckFiring`. Still open: choosing one text of several, a breakdown by
annotator, ignored warnings in the export.

### 36. LLM checks on submissions

`LlmCheck` holds a project's rules, model, share, daily limit and what a
failure does; `startLlmCheck` adds an `LlmCheckResult` and an `llm-check` job
in the transaction of a submission or resubmission. The provider
(`lib/llm.server.ts`) is generic: system text, prompt, untrusted data and a
JSON schema in, parsed JSON or a named error with tokens out. Different from
the design: a failed rule does not send accepted work to review but lists it
for a spot check, since it is already payable and may have completed its task
or been paid; and there is a third verdict, "could not tell". `submittedAt` is
the version of an answer, compared before the call and when the reply is
stored. The daily limit is one conditional upsert before each call. Gold and
qualification answers are not checked, image addresses are not sent. Jobs of a
kind marked `beside` run at the same time. Still open: the call to the real
API was never exercised for lack of a key; pictures; removing done jobs.

### 37. A review view of its own

`/review/:assignmentId` is built from the parts in `components/review/`: the
answer, a side panel that is a plain list of sections, and a sticky decision
bar. `diffAnswers` in `domain/answer-diff.ts` compares two answers of any kind
and says each difference in words, with a number that also marks it in the
text or on the image. A resubmission used to replace the only copy of an
answer, so `recordReview` and `recordSpotCheck` now store it in
`Review.answer`; the migration filled in the older ones that are certain, and
the page says when a version was not kept. `compareWith` decides who gets
what: another accepted answer is only named until the reviewer opens it, and
never offered to a viewer who labels the task. The queue is a strip with
filters for annotator, batch and reason; they live in the address, and
`reserveNextReview` stays inside them. Still open: versions replaced before
the migration, and a strip of only the ten oldest.

### 38. Audits and an audit view

`QualityAudit`, `QualityAuditItem` and `QualityAuditor`, an "Audits" tab and
an audit view of one item. Pages and docs say "quality audits", apart from the
audit trail (item 15). The draw is a pure function of the sorted pool, the
size and a seed the server makes (`domain/quality-audit.ts`); the pool is
accepted work that is not gold, qualification or in an open dispute. An item
keeps the final answer, status and reviewer as they stood, and the audit keeps
the schema, so later changes to the work or the project leave it alone.
Different from the design: findings are a JSON list on the item, and reviewers
audit only when asked and do not see results. Decided: nobody audits work they
answered, corrected, reviewed, adjudicated or settled, read again inside the
save; an audit cannot be redrawn, reopened or removed; saves take the audit's
row shared and closing takes it exclusively; a group under 20 audited items
gets a Wilson range and no rate. A test compares all work, reviews, gold,
consensus, pay and exports before and after an audit. Still open: a second
auditor per item, and categories per project (item 43). The history of an item
also shows the versions that a review kept (item 37).

### 39. Layouts for the labeling view

Standard, focus, split and wide on the work and revise pages, with text size
and spacing, chosen under "View" and kept per person and kind in
`LayoutChoice`; `Project.workLayout` is the default and `workLayoutLocked`
fixes it. `chooseLayout` in `domain/work-layout.ts` decides: locked project,
own choice, project default, standard. One tree, arranged by attributes on
`.work-view` that the server writes and `app.css` reads, so nothing is mounted
again on a switch and there is no flash. Every interface is built from tools,
source and answer (`components/labeling/panes.tsx`), always in that order, so
Tab follows what is seen without any code. Decided: in split an entity text
and a boxed picture stay the place to work in, with what was marked listed on
the right; a kind not in `SPLIT_MEANS` is shown as standard; a lock covers the
layout and never the text size or spacing, which someone may need; spacing
never changes the size of a button. `e` goes to the instructions and back, and
opens and closes them in focus, where they also open by themselves when they
changed or nothing was handed in yet. The revise page got the instructions
with it. Still open: the qualification test, and labels drawn on a picture,
which do not follow the text size. Split has no two sides on a custom form,
which is then shown in the standard layout.

### 40. A table of all tasks

`/projects/:id/tasks` lists every task of a project for managers and
reviewers, with columns to choose, filters that combine, sorting and saved
views that can be shared. Managers move the ticked tasks or everything the
filters find to another batch, use them as gold or export them. Each action
shows the number first and asks again when it changed. The filters are an
address read by `domain/task-filters.ts`, which item 41 can use as it is.
Open: sorting by fields of the row, reordering columns, an index for text
search.

### 41. Board and gallery views of tasks

The Tasks tab has a switch between the table, a board and, for projects with
pictures, a gallery. They read the same filters, and saved views remember
which one they were. The board has a column per stage with a count, the
longest wait and the tasks that wait longest; a task with several annotators
is at the stage that holds it up the most, with a mark for the rest. The
gallery draws the boxes of the result and has the bulk actions of the table.
The stage is a pure function and one SQL expression, compared by a test, and
is a filter and a column of the table too. Open: thumbnails, so that a card
does not load the whole picture.

### 42. Comments on tasks

`CommentThread` and `Comment`; the rules are in `domain/comments.ts`, the
queries in `models/comments.server.ts`, the panel in
`components/comment-panel.tsx`. A thread is about a claim or submission, or
about the task itself, which only reviewers and managers see. Annotators see
threads on their own work and nothing of others, names included. It differs
from the plan in that a mention gives no access and that a new question
without a mention is counted on the tab but sends no notice. A question shows
next to a gold copy as next to its source, so its absence says nothing. Asking
adds no time to a claim. Open: comments in the export and API, and pointing at
a mark by clicking it.

### 43. Categories for what was wrong

`Project.errorCategories` (null is the standard list for the kind),
`Project.errorCategoryRequired`, `Review.categories` and a copy of the list on
`QualityAudit`. The rules are in `domain/error-categories.ts`, the saves and
counts in `error-categories.server.ts`. A record stores the key: a rename
keeps it, a removed category stays in the list as `removed`, and a new one
with the name of a removed one is that one. A save names the list it started
from and is refused when that changed; the same form twice is one save.
Reviewers pick on a send-back, a fix and a spot check that found something, in
a mode of its own on the review page (`picking`), so the digits still score
and approving is as short as it was. Decided: required is a project setting,
off by default; an approval stores none; overturned decisions do not count,
spot checks do. Audits read the copy from their draw, and those from before
read the standard list, so its keys and words must stay. Not done: proposals
from the language model check (the picks are objects so that they can say
where they came from) and categories in the audit timeline. With review stages
(item 45), an annotator sees the categories of a correction only once it is
final.

### 44. Automations

`Automation`, `AutomationRun`, `AutomationMark` (who is past a threshold),
`AutomationProposal` and `AnnotatorHold`, and a page linked from the settings.
Decided: what is about a person is a proposal with its numbers that a manager
accepts or declines; batches and notifications need nobody. Runs are jobs
written in the transaction of the event, with a key per event so that none
fires twice. Finished batches and adjudication are noticed in the same place
as for webhooks (item 30). A threshold fires on crossing it, with a minimum of
scored tasks, and the accuracy is the one of the quality page. Actions start
no other automation and never touch pay or a decision. Three failures in a row
turn a rule off and tell who made it. The webhook action is not offered for
gold accuracy, and its body names no person. Still open: expired claims are
noticed only at the next change of the queue, and duplicating a project copies
no automations. A return between review stages (item 45) starts nothing.

### 45. Stages a project can define

One to three review stages in order, each with a name, who works on it, a
share, and a send-back to the annotator or to the stage before. Work is
payable when it leaves the last stage, and nobody reviews the same work in
two. Changing the stages shows first what happens to work in the middle. Left
out: branching on the answer, and stages other than reviews. A template (item 49) takes the stages along without the people named in them: managers work on
such a stage until somebody is named. Open: a stage for a team (item 46).

### 46. Giving work to people and teams

A batch is for everyone, or for teams, tags or named people, and any of them
is enough. Teams belong to the organisation and are managed on `/teams` by
admins and project managers; tags are per project member. `eligibleFor` has
one more condition, so the claim, the dashboard count and extra annotators
follow it, and nothing that was started looks at it again: held claims and
sent-back work are finished and paid. The lookup is a database function that
only batches with an audience call, because as subqueries it cost every claim
0.2 to 0.3 ms of planning; now projects without one pay nothing that can be
measured on the large fixture. The batch page and needs attention say which
batches the people they are for cannot finish, and why. The audience can be
set at import and through the API too. Left out: the forecast does not know
about stuck batches.

### 47. Versions of the instructions, with a confirmation

`InstructionVersion` and `InstructionRead`; the rules are in
`domain/instructions.ts`, the comparison in `domain/text-diff.ts`, the queries
in `models/instructions.server.ts`. A save that changes the text writes the
next version under the lock on the project row. An assignment keeps two
numbers, the version at the claim and the one at the last hand-in; work from
before has neither. A confirmation is asked per save and off by default, and
the claim itself refuses until the person has confirmed that version or a
later one. Held claims and revisions go on. Decided: a typo fixed later
neither lifts nor restarts the wait, newcomers confirm too, and a manager can
stop asking. The comparison works on the Markdown source and is shown as text,
never rendered. Open: an open page is not told that the text changed, and
agreement is not split by version. With review stages (item 45), the decisions
on one answer count as one outcome in the table by version.

### 48. Suggestions from a language model

`LlmSuggester` holds a project's settings, `LlmSuggestionRun` one run over a
batch and `LlmSuggestionResult` how each task ended in it. `suggesterFor` in
`domain/llm-suggest.ts` says for each kind what is asked and how the reply
becomes an answer, which then has to pass `validateAnswer`; entity offsets are
found in the text by `placeQuotes`. A run is a chain of `llm-suggest` jobs of
15 seconds, numbered so that one delivered twice does nothing. The batch is
paused meanwhile. Different from the design: it is not a rule in
`domain/prelabel.ts`, since it costs money and starts only after an estimate;
and suggestions have a daily limit apart from the checks. The estimate comes
from the size of the tasks and sends nothing; prices are in
`domain/llm-prices.ts` with their date. `Task.suggestionHeldOut` marks the two
groups that the quality page compares. Still open: the call to the real API
was never exercised for lack of a key; pictures; the Message Batches API at
half the price; a notification at the end of a run.

### 49. Project templates

`ProjectTemplate` keeps the setup of a project for the next one. "Save as
template" is in the settings, the gallery on `/projects/new` fills the form
and creates nothing, and `/templates` is where managers rename, remove,
download and import. Nine templates come with the app as data in
`domain/builtin-templates.ts`. What a copy of a project gets is one typed
list, `PROJECT_PARTS` in `domain/project-setup.ts`, which "Duplicate project"
and the files use too: a new column of `Project` does not compile without a
decision there. Decided: a template of the organisation keeps its rate, a file
never holds one; an unknown key in a file is an error, not dropped; settings
without a field in the project form go along with it and can be unticked; the
language model check arrives switched off. Open: updating a template in place,
example rows for an organisation's own templates. The categories (43), the
review stages without names (45) and the settings for a model's suggestions,
switched off (48), go along too. Teams, webhooks and automations do not.

### 50. Rating conversations

The kind is `conversation`. Each answer of the assistant gets ratings on named
dimensions, tags and an optional rewrite; the conversation gets the turn where
it went wrong and ratings of its own. Every part can be left out. Turns come
as a list in JSON Lines or as JSON text in a CSV cell, and a malformed one
stops the import with its line and turn. Consensus takes medians and
majorities per turn and never merges rewrites. Agreement is measured per turn
and averaged; kappa reads whether the conversation went wrong at all. Left
out: turns made of several parts such as pictures, and a CSV with one row per
turn. A language model does not suggest answers for this kind (item 48).

### 52. Progress, forecast and cost

`/projects/:id/progress` for reviewers and managers: answers handed in and
accepted per day, what is left by stage, how long work waits for review, the
median time per task, and for those who see payouts the cost so far, an
estimate of the rest and the budget. The forecast (`domain/forecast.ts`)
counts answers, not tasks, and gives a range: the best and the slowest seven
days in a row of the last 14 full UTC days, with room on both ends, for
handing in and for accepting, the later of the two. Days off, pauses, extra
annotators and sent-back work each have a rule (see docs/architecture.md), and
with too little to go on the page says what is missing. The cost so far is the
pay report's own code over blocks the database added up. `Project.dueDate` and
`budgetCents` are optional, and a daily job tells admins and managers once per
crossing. Decided: a limit is passed when more than half of the range is
beyond it; there is no scheduler, every job loop adds the job of the day under
a key that is used once. Reviewers see no money and no budget. Still open: a
queue that ran empty looks like days without work, a task everybody skipped
still counts as left, and tasks in adjudication are not forecast.

### 53. Mail for notices, invitations and forgotten passwords

With an SMTP server in the environment, an admin invites people by mail and
their link sets the first password, the sign-in page has a link for a
forgotten one, and each person chooses per kind of notification whether it is
mailed at once, once a day or not. Without a server the app is as it was. A
mail says that something happened in which project and links to it; what it
may say is decided for every kind in one table that does not compile with a
gap, and a changed gold score is never mailed. The form for a forgotten
password looks nothing up, so its answer is the same for every email. Links
are kept as hashes, work once, end with any password change and sign nobody
in, so the second step stays. The daily mail has one hour per organisation, in
UTC. Still open: unsubscribing without signing in, bounces, and a mail after a
password change.

### 54. Results by model

A pairwise project names the two columns of its rows that say which model
wrote each side (`Project.modelColumns`, `domain/model-columns.ts`). A page
linked from the Quality tab shows admins and project managers an order of the
models with a range for each place, wins, losses and ties per pair, the mean
score per dimension and how often side A won, for all tasks or those a field
of the row picks, with two CSV files. `domain/model-results.ts` fits
Bradley-Terry strengths with one imagined tie per model, keeps models that
never met in separate groups, and takes the ranges from drawing tasks again
with a fixed seed. The columns are hidden from everyone while they label,
review, audit or settle, and from reviewers everywhere; they are not sent to a
language model, and a comment cannot quote them. A test runs the loader of
every route as an annotator and as a reviewer and looks for the names. Left
out: a correction for a pull to one side, which the page only warns about.

### 59. Finding duplicates on import

Every regular task has a hash of what it shows (`Task.contentHash`,
`domain/content-hash.ts`): the fields of the schema, with case, white space
and Unicode form evened out, a conversation turn by turn. When a file has rows
that are in the project already or twice in the file, the import writes
nothing and asks: leave them out, take them in or stop, with counts and
examples. The API has `?duplicates=import|skip|stop` and the same counts; its
default is what it always did. Imports into one project run one after the
other under an advisory lock, so two at once cannot both take in the same row.
A hash starts with how it was made, so after an edit of the schema that shows
other fields the old ones match nothing and a job makes them again; the same
job went through the tasks from before, and until it is done the page says how
many can be compared. Gold tasks and test questions have no hash and are not
compared. Different from the design: the path of a picture and fields shown as
code keep their case, and the question comes after pressing Import. Not built:
nearly equal texts (MinHash).

### 60. Versions of a dataset

The Export tab keeps the results of the finished tasks as they are at one
moment, under a number and a name, with the filter and the schema of that day
(`models/dataset-versions.server.ts`). A background job reads them from one
snapshot through `exportTasks` and writes them page by page; triggers refuse
any later change. Answers are stored once per distinct answer and the data of
a task not at all, so a deleted task leaves a gap that the version names.
Every export format can be downloaded from a version, also through the API,
whole or as train, validation or test. The part of a task comes from a hash of
its external id, and the shares are fixed with the first version, so a task
never changes its part. Two versions can be compared, with the answers side by
side.

### 61. Files of its own

A folder or an S3-compatible bucket keeps the pictures of tasks. The
import page takes a zip or single pictures, rows name them (`cat-01.jpg`), and
a task stores only that name. Uploads go straight to the bucket with a signed
address; with a folder the app takes them in. The import reads each picture's
first bytes, refuses SVG and HTML, and writes it under a key made of ids.
Differs from the design: pictures are read through the app and not from the
bucket, so the rights to the task are checked at every request. The address is
made for one person, runs out after 10 to 15 minutes and needs their session.
Deleting a batch deletes its pictures in a job once no task names them. The
backup service copies the folder after each dump. Still open: a try against a
real S3 service, files through the API, pictures in exports, answers in parts
for audio and video, copies of a bucket.

### 64. Access for clients

The role `CLIENT` starts with nothing allowed: `requireUser` refuses it unless
a route lets clients in, and a test built from `app/routes.ts` calls every
loader and action as a client and fails for each one that is open without a
reason. Clients are on a project through `ProjectClient` and have pages of
their own under `/client`: progress by batch, finished tasks with their
result, audits and comment threads a manager opened, and downloads where the
project allows them. People are "Annotator 1" and "Reviewer 1", stable within
a project, and gold tasks, times, scores and pay are never sent. Decided: a
batch that is sent back returns the results and not the work, so reviewers
keep or correct them in a list of their own (the last stage, with review
stages) and no submission, review or pay changes; an accepted batch can still
change, and both sides are told. Still open: clients cannot start a thread,
managers have no preview of what a client sees, and rows turned into gold
tasks are missing from the client's view.

### 66. Signs of careless work

A daily job compares each person's work with that of others on the same or
neighbouring tasks and tells managers what is far off: one answer nearly
always or in a long row, long texts faster than they can be read, two people
with the same wrong answers. The threshold is divided by the number of
comparisons, and tests with made-up people count who is found: no honest
person in 3,900 simulated teams. A sign does nothing by itself. A manager
looks at the tasks, has further work reviewed, or puts it aside with a reason,
and then it does not come back for the same work. Reviewers and annotators do
not see signs. Two accounts are only found where many tasks have a known
answer or a result.

### 67. Adjustments, bonuses and pay for reviews

Admins make pay lines on `/payouts/lines`: an amount in whole cents, a reason,
a day and maybe a project. A line is made once and never changed, only put
right by another one; nobody makes or approves one for themselves, and over an
amount the organisation sets it needs a second admin. With one admin such a
line is refused, and the page says how to go on. A total below zero pays
nothing and is carried over into the next period, where it shows as such. A
project can pay reviewers per decision, frozen when the decision is made, in
every stage, also when a dispute overturns it; spot checks, audits,
adjudication and settling disputes are not paid by it. Pay by the hour for
reviewers was left out: the review page measures no active time.

### 68. Search and a command menu

Ctrl+K, Cmd+K on a Mac, or a button in the header opens one field on every page
and for every role. It finds pages, projects, batches, templates, people, a
task by number, id or external id and a submission by its reference, and offers
what can be done here as the forms the pages already have. Pages, tabs and
actions come from one table, `app/domain/pages.ts`, which the header and the
project tabs read too. `GET /search` returns only what leads to a page the
person may open, and the tests open every result in all five roles. Annotators
and clients have no page of a task, so for them none is looked for, and an
annotator's own reference gives the same link for a gold task as for any other.
Different from the design: the texts of tasks are not searched while typing;
the last result leads to the task table with that filter. Still open: external
ids are found whole only, accents are not folded, and clients do not find
single tasks.

### 71. Browser tests for the main path

Playwright in Chromium against the production build, `npm run test:browser`,
and a CI job of its own. One task of each labeling kind goes from the import
to the exported file; boxes and form parts are dragged and placed with keys;
two review stages, a question on a task and two-step sign-in have a test each.
A crawl opens every kind of page each role can reach at 390 and 1440 px and
fails on a console error, a failed request or sideways scrolling, and for a
page nobody got to. The tests empty their database at every run, so it has to
be named `_e2e` and carry the mark of an earlier run, or it is refused. The
root sets `data-ready` on `<html>` when the page takes clicks, and the tests
wait for that and for what is visible, never for a time; there is no second
try. They found that the first click on a qualification question was lost, an
audit page wider than a phone, and an approved answer exported with the score
of the send-back before it when the clock was set back in between. Left out:
other browsers, and every combination of filters. See docs/browser-tests.md.

### 72. An API that can write

Tokens have scopes: `read`, `import` and `manage`. Tokens from before keep
what they could do, and a new one reads only until more is ticked. With
`manage` a script makes and changes projects, launches, pauses and archives
them, pauses and prioritises batches, sets gold answers, hands in suggestions
for tasks that exist and lists people with their numbers. Every call goes
through the function of the page, and the audit trail names the token.
Settings are changed with `If-Match`, and the settings page has the same
guard. Every write takes an `Idempotency-Key`. A task becomes gold only while
nobody was ever given it and nothing about it stands out; suggestions go to
tasks nobody was given and stay out of a batch with a held-out share. The
routes, the OpenAPI 3.1 description at `/api/v1/openapi.json` and
`docs/api-calls.md` come from one table, and tests hold every answer against
it. Left out: rescoring, retiring and copying gold, and the settings outside
the main form. Labeling stays out for good.

### 73. A first start without the demo

With no organisation in the database every page leads to `/setup`, over the
sign-in page. It asks for a code from the server's log and for the organisation
and its first admin, and signs them in. The code is worked out from
`SESSION_SECRET`, so every process and every restart shows the same one and
nothing is stored; wrong ones are limited per address like the sign-in. The
organisation is made under an advisory lock, and whoever comes second is told
that there is one. The dashboard then lists the first steps, ticked by what is
in the database, until an admin puts them away. `docker-compose.server.yml` and
`docs/server.md` are for a server with a proxy and a certificate, and a
workflow for version tags builds, tries out and publishes images for x86 and
ARM. The demo data now only goes into a database without an organisation. Still
open: the workflow has not run yet, so no image is published.

### 74. A demo anyone can try

With `PUBLIC_DEMO=true`, "Try it" on `/try` hands a visitor an organisation of
their own with the demo data and signs them in as its project manager. A bar on
top changes to annotator, reviewer or client, never to the admin, and ends the
demo. The server does not start on a database that holds anything else, and no
session opens anything but a demo that is running. What is off is one list,
checked in one place where the thing happens: webhooks, mail, API tokens, the
language model, pictures from other sites, files, large imports, people,
passwords, two-step sign-in. A test has a try at every entry. Starts are
limited per client address, posts per demo, and 100 run at once; pages are
`noindex` and load nothing from other sites. Three organisations are kept
ready, and a job deletes each a day after it was handed out, with every row.
The trigger that keeps closed pay runs now lets the lines of a demo go, and
only of a demo. The product page shows a button when it is built with
`VITE_DEMO_URL`. Left out: a limit on reading, which is the proxy's. See
[docs/public-demo.md](docs/public-demo.md).

### 77. Labels in a tree

A classification schema takes `labels` as a list or as a tree of `{id, name,
children}` (2,000 labels, 8 levels), and `stopAtBranch` says whether an answer
may be a branch. Answers hold ids; people read paths. The page shows one level
at a time with a search over all, and the keys 1 to 9 pick what is on the
screen. The builder reads the tree from indented lines or a CSV and shows what
it understood. Consensus, agreement, kappa and gold scores count what two
answers share, with the exact match next to it. The export has ids, paths and
names and can be imported again, a model run names labels by their paths, and a
taxonomy of Label Studio becomes a tree. Flat lists, their answers, numbers and
exports are unchanged. Still open: merging two labels, working out stored
scores again after a label has moved, and paths next to the ids in webhooks and
the API.

### 78. Attributes on boxes and entities

A label of a box or entity project can have up to ten questions: yes/no, one of
several or a short text, required or not. They float beside the object, open by
themselves only when something required is open, and are rows of the key map. A
new label keeps the values it also asks for, and undo brings the others back.
Consensus takes the most given value and leaves a tie open. The score for
places and labels is what it was; attributes are counted apart, on the objects
both answers have, on the quality page, the task page and the annotator's gold
check. COCO, Pascal VOC, JSON Lines and CSV carry them; YOLO and CoNLL have no
place for them and the export page says so. An edit of the schema that stored
values stand against is refused. Left out: attributes in the qualification
score, the gold flag, the adjudication threshold and the comparison of a model
run, and suggestion rules that fill them.

### 79. Comparing a model with the labels

Under Quality, "Model runs", a manager uploads what a model answered to labeled
tasks, compared with the finished tasks of the project, of a batch, or with a
version of the dataset (`models/model-runs.server.ts`, `domain/model-runs.ts`).
A background job matches the lines by task id or external id, checks each like
a `_prediction` and lists the ones it leaves out. The page has the share right
with its range, precision, recall and F1 per label and what was taken for what,
for every kind; boxes and entities go by the matching of gold scoring. The
comparison is stored per task, so each number is a filter of the task table and
its tasks can be moved, also to a new batch that the move makes. Up to four
runs stand side by side on the tasks all of them share. Tasks that several
people agreed on and the model got wrong are a list of their own. Different
from the design: a review is a new batch with a quality audit drawn from it,
and a bad line does not refuse the file. Only managers see runs. Reviewers are
left out so that a model's answer does not weigh on their verdict. The details
are in [docs/architecture.md](docs/architecture.md). Still open: runs through
the API, and attributes in the comparison.

### 86. Exports on a schedule

A project writes exports to the storage of item 61 by itself: format, filter,
everything or only what is new, on days and at an hour in UTC, by hand or as an
action of an automation. `ExportSchedule` holds the settings, `ExportRun` a
line per file, `ExportSent` a hash of what the "only what is new" files have
said about each task. Different from the design: what is new is found by
comparing that hash with the result as it is now, not by the time a result
changed and not through `taskChanged`, which misses deletions, moves and late
commits. Tasks that no longer count are named in a second file. Files are read
in one snapshot, sent piece by piece and named in the transaction that records
them; they are kept for a number of days set per export and are not part of the
backups. Still open: API routes and a webhook event for the files.

### 89. A Python client and a command

`python/` holds a package for Python 3.10 and later and the command `labeling`,
with a version of their own. It imports rows, data frames and files, waits for
a batch, reads results as rows, pages or data frames, streams exports and
versions of the dataset to disk, and hands in suggestions and gold answers;
`request()` makes any other call. It needs nothing but the standard library,
and pandas only for data frames. Every write has an `Idempotency-Key` that
stays the same in all of its tries, waits follow `Retry-After`, and an error
after the last try has the key to go on with. The command has `projects`,
`import`, `status`, `export` and `login`, takes the token from the environment
or a file only its owner can read, and never prints it. New in the API is `GET
.../batches/:batchId` with the scope `read`, so that waiting needs no right to
manage. The tests run against the production build, broken connections and the
examples of `docs/python.md` included, and compare every address and parameter
the client uses with the OpenAPI description. Left out: the name on PyPI is
still undecided, so it is installed from the repository.

### 90. Numbers for whoever runs it

`/metrics` gives numbers in the format of Prometheus to whoever has
`METRICS_TOKEN`, and does not exist without it: requests by route pattern with
their time, jobs by kind (waiting, failed, the oldest), webhooks, mails and
calls to the language model that did not arrive, the age of the newest dump and
the connections in use. The log is one JSON line per request, job and error,
with an id that is in `X-Request-Id` and on the error page. `/server` says the
same to admins in words, with what to do about it, and shows nothing of another
organisation. An error is logged by class, code and stack without its message,
since Prisma quotes arguments there. A test calls every route with marked
values and looks for them in all that was printed. Written without
`prom-client`; the pool is read from `pg_stat_activity`, as Prisma's own
numbers are deprecated. What each number means is in `docs/monitoring.md`.
Still open: a ready-made dashboard, and `/server` knows the speed of only the
process that answers.

### 92. Moving over from another tool

`/projects/move` reads finished work from Label Studio, COCO, YOLO, CoNLL and
Hugging Face (a reader each in `domain/moving/`), makes the schema from the
file and shows it, with counts, examples and what is lost on which line, before
anything is created. The labels come in as results, suggestions or gold. A
result from elsewhere has no assignment: it is on the task with `importedFrom`,
so nothing that counts submissions, pay or time can see it, and a test compares
every page with such numbers before and after. Export and import again give the
same labels for all formats. Differs from the design: Parquet is refused with a
way to convert it, and an answer that cannot be taken over whole comes without
it. Attributes come over from COCO where the project asks for them, and a
taxonomy of Label Studio becomes a tree of labels. Still open: turned boxes,
polygons, attributes from the other tools, an API call.
