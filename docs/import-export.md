# Importing tasks and exporting labels

Only admins and project managers can import or export, and the server checks
it on every request. An export holds the rows of one project and nothing from
another project or organisation.

## Task schemas

A project's schema is JSON and decides the labeling interface and which fields
of an imported row it reads. The project form edits it with controls (the
Builder tab, which calls these fields columns) or as text (the JSON tab); both
write the same schema.

| `kind`                 | Fields it reads                                   | Other settings                                                      |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| `text_classification`  | `textField`                                       | `labels` (2-30, or a tree, see below), `multiple`                   |
| `image_classification` | `imageField` (http(s) URL or `/path`)             | `labels` (2-30, or a tree, see below), `multiple`                   |
| `ner`                  | `textField`                                       | `entities` (`name`, optional `color` and `attributes`, see below)   |
| `pairwise`             | `promptField`, `responseAField`, `responseBField` | `dimensions` (rubric, scored 1-5), `allowTie`, `minRationaleLength` |
| `bbox`                 | `imageField` (http(s) URL or `/path`)             | `labels`, `minBoxSize` (pixels), `attributes` (see below)           |
| `form`                 | the `field` of every `field` component            | `components`, `mainInput` (see below)                               |
| `conversation`         | `turnsField` (a list of turns)                    | what to ask, see below                                              |
| `ranking`              | `promptField`, `responseFields` (2-6)             | `allowTies`, `dimensions`, `minRationaleLength`, see below          |

### Attributes of boxes and entities

A label can have questions of its own: is this car half hidden, what does its
plate say. A `bbox` schema lists them under the label's name, a `ner` schema
in the entity:

```json
{
  "kind": "bbox",
  "imageField": "image_url",
  "labels": ["car", "person"],
  "attributes": {
    "car": [
      { "key": "half_hidden", "label": "Half hidden", "type": "yes_no" },
      {
        "key": "paint",
        "label": "Paint",
        "type": "single_choice",
        "choices": ["blue", "red"],
        "required": true
      },
      { "key": "plate", "label": "Plate", "type": "short_text" }
    ]
  }
}
```

| `type`          | The answer                         | Settings         |
| --------------- | ---------------------------------- | ---------------- |
| `yes_no`        | `true` or `false`                  |                  |
| `single_choice` | one of `choices`, as it is written | `choices` (2-20) |
| `short_text`    | a text of at most 200 characters   |                  |

A label has at most 10. `key` starts with a letter and holds letters, digits,
`_` and `-`; exports use it. `required` is `false` when it is left out: a
required one has to be answered on every such box before the task can be
handed in.

In an answer the values are with the object, by key. What was left open is
not there, and an object about which nothing was said has no `attributes`:

```json
{ "x": 10, "y": 20, "w": 50, "h": 40, "label": "car", "attributes": { "paint": "red" } }
```

`_gold` and `_prediction` take the same shape. Both may leave required
attributes open: in a gold answer they are then not scored, and in a
suggestion the annotator is asked for them. A value of the wrong type, a
choice that is not in the list or a key the label does not have fails the
line.

### Labels in a tree

`labels` of a classification is a list of names, or a tree of labels with an
`id`, a `name` and `children`:

```json
{
  "kind": "text_classification",
  "textField": "title",
  "labels": [
    {
      "id": "shoes",
      "name": "Shoes",
      "children": [
        { "id": "boots", "name": "Boots" },
        { "id": "shoes_other", "name": "Other" }
      ]
    },
    { "id": "bags", "name": "Bags" }
  ],
  "multiple": false,
  "stopAtBranch": true
}
```

- An answer holds ids: `{"labels": ["shoes_other"]}`. An id is unique in the
  tree, whatever its capitals, and has up to 64 characters without `>`, `|`,
  `[` and `]`. A name is unique among the labels next to it and has no `>` or
  `|`.
- A tree has up to 2,000 labels on up to 8 levels.
- Only a label with nothing under it can be an answer. With `stopAtBranch` a
  branch can be one too.
- With `multiple` an answer never has a label and the branch it is in: the
  deeper one says both.

The builder reads a tree from indented lines or from a CSV with a header
line, and shows what it understood before anything is used. The CSV has one of
these forms, with commas, semicolons or tabs:

| Columns             | A row                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| one for each level  | `Shoes,Boots`. An empty cell in front takes the branch of the row above                              |
| `path`              | `Shoes > Boots`                                                                                      |
| `name` and `parent` | `Boots,Shoes`. The parent is an id or a name only one label has, and is empty for a label at the top |

A column `id` is optional in all three. Without it a label keeps the id it has
at the same place in the tree, and a new one gets an id made from its name.

### Custom forms

A `form` is a list of components in page order. Every component has an `id`
(letters, digits and `_`) and a `type`:

| `type`                          | What it is                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `section`                       | Starts a group: `title`, `columns` (1 or 2). It lasts until the next section         |
| `heading`, `note`               | Fixed text: `text`, or `markdown`                                                    |
| `field`                         | A field of the row: `field`, `label`, `format` (`text`, `markdown`, `code`, `image`) |
| `single_choice`, `multi_choice` | `choices`: 2 to 30 of `value` (stored) and `label` (shown)                           |
| `rating`                        | 1 to `max` (2 to 10), with `lowLabel` and `highLabel`                                |
| `yes_no`                        | Stored as `true` or `false`                                                          |
| `short_text`, `long_text`       | `minLength`, `maxLength`                                                             |
| `number`                        | `min`, `max`, `integer`                                                              |

The last four rows are questions. They also have a `label`, a `hint` and
`required` (true unless it says otherwise).

- `showWhen: {"input": "verdict", "equals": "fix"}` shows a component only
  while an earlier question has that answer (a multiple choice: includes it).
  On a section it holds for everything in the section. A question that is not
  shown is not required, and its value is not stored.
- `mainInput` names the one single choice or yes/no question that kappa on
  the quality page reads. Without it the project gets no kappa.
- An answer is `{"values": {"verdict": "fix", "polite": 4}}`, by component id.
  A question nobody answered has no key. `false` is the answer No.
- A schema is data. Nothing in it is run, and Markdown is cleaned the way
  instructions are.

### Conversations

A `conversation` shows a chat and asks about it. Everything but `turnsField`
can be left out, but not all of it:

| Setting         | What it asks                                                                    |
| --------------- | ------------------------------------------------------------------------------- |
| `dimensions`    | Up to 6 ratings of every answer of the assistant: `key`, `label`, `description` |
| `tags`          | Up to 12 names; an answer can have any number of them                           |
| `markWrongTurn` | The answer where the conversation went wrong, or that it did not                |
| `rewrite`       | Lets annotators write a better answer; always optional                          |
| `overall`       | Up to 6 ratings of the conversation as a whole, like `dimensions`               |
| `scale`         | The highest rating, 2 to 10 (5 when left out). All ratings start at 1           |

The field of the row is a list of turns:

```json
[
  { "role": "system", "text": "Be brief." },
  { "role": "user", "text": "Can I freeze bread?" },
  { "role": "assistant", "text": "Yes." }
]
```

- A turn has a `role` (`system`, `user`, `assistant` or `tool`) and a `text`;
  `content` works too. `developer` counts as system, `human` as user, `model`
  and `ai` as assistant, `function` as tool. A `name` is shown beside the
  role. Whatever else a turn holds, such as `tool_calls`, is kept and shown as
  JSON under its text, and an assistant turn with nothing but that needs no
  text. A `content` that is a list of parts is refused.
- In a CSV or TSV file the cell holds the same list as JSON text. It is stored
  as a list, so both kinds of file give the same task.
- At most 200 turns, 20,000 characters in a turn and 100,000 in all, and at
  least one turn of the assistant. A conversation that breaks a rule stops the
  import, with its line and the turn: `Turn 3: it has no role`.
- Turns are numbered from 1, over all of them, on the page as in the answers.
  Only the turns of the assistant are judged.

An answer looks like this:

```json
{
  "turns": [{ "turn": 3, "ratings": { "helpfulness": 2 }, "tags": ["made up"], "rewrite": "…" }],
  "wrongTurn": 3,
  "overall": { "overall": 2 }
}
```

`wrongTurn` is `null` when the conversation did not go wrong, and missing when
nobody said. An empty list of `tags` says that none fits. A rewrite that says
the same as the answer is not stored; the rewrites of one answer have at most
50,000 characters together.

### Rankings

A `ranking` shows a prompt and two to six responses, which people put in order:

```json
{
  "kind": "ranking",
  "promptField": "prompt",
  "responseFields": ["response_1", "response_2", "response_3", "response_4"],
  "allowTies": true,
  "dimensions": [{ "key": "accuracy", "label": "Accuracy" }],
  "minRationaleLength": 20
}
```

A row may leave out some of the responses, or have them empty, as long as two
are there. With fewer the import stops and names what is missing. `dimensions`
are the same as in a comparison: every response gets a score from 1 to 5 for
each. An answer covers exactly the responses the row has:

```json
{
  "ranking": [["response_2"], ["response_1", "response_4"], ["response_3"]],
  "scores": { "response_2": { "accuracy": 5 } },
  "rationale": "A shows the steps, C is wrong.",
  "shown": ["response_2", "response_4", "response_3", "response_1"]
}
```

`ranking` is a list of places from the best to the worst, by the names of the
columns. Two in one place are a tie, which is refused where `allowTies` is off.
Annotators see the responses as "Response A", "Response B" and so on, in an
order of their own. `shown` is that order, so the letters in a rationale can be
read: here `response_2` was A. It is missing on answers that were not made on
an annotator's page.

Annotators do not see the names of the response columns, but the page needs
them and somebody who looks into its source finds them. Do not put the name of
a model into the name of a column: use `response_1` and a column of its own for
the model (see "Import files").

## Import files

Every row of a file becomes one task.

| Format     | File                | Notes                                                             |
| ---------- | ------------------- | ----------------------------------------------------------------- |
| CSV        | `.csv`              | Header row. Comma or semicolon, told apart by the header line     |
| TSV        | `.tsv`, `.tab`      | Header row, tab between fields                                    |
| JSON Lines | `.jsonl`, `.ndjson` | One JSON object per line                                          |
| JSON       | `.json`             | One array of objects. A `.json` file of JSON Lines is read as one |

- `id` or `_id` is kept as the task's external id and must be unique per file.
- `_gold` marks a gold task and holds its answer (see below).
- Any other columns are stored with the task and shown to annotators as context.
- In a project that compares two answers or ranks several, some of those columns
  can say which model wrote each of them (Settings, "Results by model"). They are stored and
  exported like the others and hidden from annotators and reviewers. The
  import page names them, and the message after an import says how many rows
  name no model. The names in the file have to match the settings to the
  letter for the results; hiding ignores capitals and spaces around them. A
  model's name in any other column, or in a response, is not hidden.
- Fields starting with `_` are importer instructions and are not stored.
- Tick "qualification test" to import the rows as test questions instead of
  work. Every row then needs a `_gold` answer.
- In CSV and TSV a field can be wrapped in double quotes and then hold the
  delimiter, line breaks and `""` for a quote. A quote in the middle of a
  field is an ordinary character.
- The file has to be UTF-8. A byte order mark and Windows line endings are fine.

### All or nothing

A file is imported completely or not at all. One row with a problem refuses
the file, and nothing of it is stored. The refusal lists the first 20
problems with their line (or, for a JSON array, their item) and says how many
more there are.

### Rows that are there already

The same text in two files would be labeled and paid twice. When rows of a
file are in the project already, or in the file more than once, the import
stops before anything is written and asks. It says how many there are of each
sort, shows the first five of each with their line and the task or line they
repeat, and offers to:

- **leave them out**: the rest is imported. The first row of a text that is in
  the file more than once stays. Not offered when nothing would be left;
- **take them in**: every row becomes a task;
- **stop**: nothing is imported.

A file without any is imported straight away, without a question.

Two rows are the same when the fields the schema shows are the same (the
table under "Task schemas"). Another `id`, source or date does not make
another task, and neither do case, white space, or the two ways Unicode has to
write an accented letter. Punctuation counts. What else holds:

- A pairwise row with its answers swapped is another row, and so is a ranking
  with its responses in other columns.
- Of a picture only the address is compared, not the image. The case of the
  path counts.
- A form is compared by all of its fields together. A field it shows as code
  keeps its case and indents.
- A conversation is compared turn by turn: who speaks, what they say, and what
  else the file says about the turn.
- A form that shows no field of the row is not compared.

Rows with a `_gold` answer, gold tasks and qualification questions are not
compared, on either side: they repeat a task on purpose.

Only tasks of the same project are looked at. Tasks from before this was there
are prepared in the background, and so are all tasks after an edit of the
schema that shows other fields. Until that is done the import page says how
many of the tasks can be compared, and a row that repeats one of the others is
not noticed.

The batch page and the audit trail say what became of the rows. The API has a
parameter for the choice, see [api](api.md).

### Limits

- 5 MB per file. The upload is cut off once it is larger; it is not read to
  the end first.
- 5,000 rows per file.
- Zip and gzip files are refused and never unpacked, which includes `.xlsx`
  spreadsheets. A small archive can unpack to gigabytes, and no import format
  needs one.
- A row may nest at most 32 levels deep and hold at most 10,000 values (keys
  and array items at every level), checked right after each line or item is
  parsed. In a re-imported CSV export the `data` and `answer` columns are
  checked the same way.
- In CSV and TSV files, a quoted field that is still open at the end of the
  file refuses the file, naming the line where the quote opened. Such a field
  would otherwise take in every line after it.

### Imported text is data

Nothing from an import is ever shown as HTML. Text, context columns and
labels are stored as they were written and shown as plain text. Only a
project's instructions, which a manager writes, are rendered as Markdown, and
in a custom form its notes and the fields it shows with the format `markdown`,
and in a conversation what the assistant says.
Raw HTML in them is shown as text, and a picture in a field of the row becomes
a link, so a text somebody else wrote loads nothing in an annotator's browser.

For image classification and box projects, and for the fields a custom form
shows as a picture, the image address has to be an absolute `http://` or
`https://` URL, or a path on the portal itself that starts with one `/`.
Anything else is refused: `javascript:`, `data:` and `file:` addresses, and
`//host/...` addresses that borrow the page's scheme. The server never
requests an image, not at import time and not later. The address is stored as
text and only the browser of an annotator loads it. A server that fetched
addresses from an upload could be made to call hosts on its own network.

The browser of every annotator would load the image, though, from inside the
annotator's own network. So addresses that point inside a network are refused
as well: IP literals that are loopback, private, shared, link-local,
documentation, multicast or reserved (`127.0.0.1`, `10.x`, `172.16-31.x`,
`192.168.x`, `169.254.169.254`, `::1`, `fe80::`, `fc00::/7` and so on, in
any spelling the URL parser accepts, such as `0x7f.1`), IPv6 addresses outside
global unicast and the 6to4 and Teredo ranges that carry an IPv4 address, host
names without a dot (`localhost`, `intranet`) and names under `.local`,
`.localhost`, `.internal` and `.home.arpa`. Host names are not looked up, so a
public name that resolves to an internal address is not caught; the server
never resolves or requests them.

An installation that serves images from an internal host on purpose lists it
in `INTERNAL_IMAGE_HOSTS`, comma separated (for example
`images.internal,10.0.0.5`). The list is empty by default, and only the exact host
names and addresses in it are let through. It applies to every project of the
installation.

The address is checked once, when the file is imported. Two things are not
covered by that check:

- A public address that redirects to an internal host is followed by the
  annotator's browser. The portal never requests the address, so it cannot
  see the redirect.
- Removing a host from `INTERNAL_IMAGE_HOSTS` does not touch tasks that were
  already imported with it. They keep their addresses and are still handed
  out; take such a batch out of the queue by pausing it, or remove it.

Where the installation has a storage for files, such a field also takes the
**name of a file** (`cat-01.jpg`, `night/cat-02.jpg`): one that is sent along
with the import, in a zip or by itself, or one the project has already. The task
keeps the name, and so does every export. [Pictures the portal keeps](files.md)
has the rules and the limits. Without a storage a name is refused.

### Suggested answers (`_prediction`)

A `_prediction` column holds a suggested answer for the task, for example the
output of a model that ran somewhere else. It takes the same short forms and
full answers as `_gold` (below) and is checked against the schema the same
way; a prediction the schema refuses fails the line. A gold row (one with
`_gold`) takes no `_prediction`: gold tasks only show the rule's suggestions. Suggestions for tasks that are
imported already can be handed in through the [API](api.md). It is stored on the task
apart from every answer and shown to annotators as a suggestion (see
"Suggested answers" in `docs/architecture.md`). A qualification test takes no
`_prediction`. To see how good a model is on tasks that are labeled already,
upload its answers as a [model run](quality.md#model-runs) instead: nobody who
labels sees those. The JSON Lines export writes each task's `suggestion` (its
answer and where it came from: `file`, the name of the rule, or `llm` for a
language model) and, for each annotation, `from_suggestion`
and `suggestion_unchanged`.

### Gold answers

| Kind           | Short form in CSV    | Full form (JSON)                                                    |
| -------------- | -------------------- | ------------------------------------------------------------------- |
| Classification | `positive` or `a\|b` | `{"labels": ["positive"]}`                                          |
| Entities       |                      | `{"spans": [{"start": 0, "end": 3, "label": "PERSON"}]}`            |
| Pairwise       | `A`, `B` or `tie`    | `{"preference": "A"}`                                               |
| Boxes          |                      | `{"boxes": [{"x": 10, "y": 20, "w": 50, "h": 40, "label": "car"}]}` |
| Custom form    | the main answer      | `{"values": {"verdict": "fix", "polite": 4}}`                       |
| Conversation   | `7` or `none`        | `{"turns": [{"turn": 7, "ratings": {"helpfulness": 2}}]}`           |
| Ranking        | `b > a = c`          | `{"ranking": [["b"], ["a", "c"]]}`                                  |

For labels in a tree both forms take the id, the path (`Shoes > Boots`) or the
name, where only one label has it. A name that several labels have fails the
line, and the error names their paths.

The short form of a custom form is the answer to its main question: the value
of a choice, or `yes` or `no`. The full form may leave questions out, and they
are then not scored, but it needs at least one that can be: free text cannot.
An id the form does not have, or a value for a question that would not be
asked with these answers, fails the line. A `_prediction` for a form may be
free text alone.

The short form of a conversation is the turn where it went wrong, or `none`,
in a project that asks for it. The full form may leave out turns, ratings and
tags, and they are then not scored. A turn that is not the assistant's, a
rating or a tag the project does not have, or nothing but rewrites fails the
line. A `_prediction` may be a rewrite alone.

The short form of a ranking has the names of the columns from the best to the
worst, with `=` between two that share a place. The list of lists alone is read
too. It has to name every response the row has, each once. A gold answer keeps
the order only; a `_prediction` can have `scores` and a `rationale` as well.

Span offsets count UTF-16 code units, like JavaScript strings. For boxes the
image size is taken from `width`/`height` columns when the gold answer does not
include `imageWidth`/`imageHeight`.

A gold answer goes through the same checks as an annotator's answer, against
the project's schema as it is when the file is imported: a label has to be in
the schema, a span inside the text, a box inside the image, and `tie` is only
a preference where the schema allows ties. Once imported it is stored work.
The schema cannot drop a label that a gold answer uses (see "Changing the
schema once work exists" in [architecture](architecture.md)), and a batch is
refused if the schema changed between reading the file and storing it.

The import page has links to an example CSV and JSONL file for the project.

## Exports

Only accepted work is exported (approved, fixed by a reviewer, or accepted
without review). Gold and qualification tasks are left out. Choose completed
tasks only or every task, and optionally a single batch.

`GET /projects/:id/download?format=&scope=&batch=&annotators=&versions=`

| Parameter    | Values                                         | Default     |
| ------------ | ---------------------------------------------- | ----------- |
| `format`     | `jsonl`, `csv`, `coco`, `yolo`, `voc`, `conll` | `jsonl`     |
| `scope`      | `complete`, `all`                              | `complete`  |
| `batch`      | a batch id of the project                      | all batches |
| `annotators` | `pseudonym`, `email`                           | `pseudonym` |
| `versions`   | `yes`                                          | left out    |

| Format  | Kinds    | File         | What it holds                                        |
| ------- | -------- | ------------ | ---------------------------------------------------- |
| `jsonl` | all      | `.jsonl`     | One task per line with every accepted annotation     |
| `csv`   | all      | `.csv`       | One row per accepted annotation, plus consensus rows |
| `coco`  | boxes    | `.coco.json` | COCO object detection dataset                        |
| `yolo`  | boxes    | `.yolo.zip`  | One label file per image, `classes.txt`, a manifest  |
| `voc`   | boxes    | `.voc.zip`   | One Pascal VOC XML file per image, a manifest        |
| `conll` | entities | `.conll`     | One token and its BIO tag per line                   |

The names below are fixed. Files that people keep stay readable: a field or
column is not renamed or removed, and new ones are added at the end.

- Text files are UTF-8. Dates are ISO 8601 in UTC, like
  `2026-03-10T09:05:00.000Z`.
- A download is written as a stream, task by task, and reads only the columns
  it uses. Drafts and pay data are never part of a label export.
- **Annotators** are named by a pseudonym, `ann_` and eight hex characters,
  which is the same in every export of the project and differs between
  projects. Exports get passed around. `annotators=email` gives the email
  address instead.
- `versions=yes` adds the version of the instructions to each annotation, in
  `jsonl` and `csv`. Without it the files are what they were. The other formats
  hold one label per task, made by several people, and ignore it.
- `coco`, `yolo`, `voc` and `conll` hold one label per task: the consensus, or
  the single accepted answer when there is no consensus. A task with neither
  has no label yet. `conll`, `yolo` and `voc` leave such a task without
  labels, since an empty label file would say that there is nothing to label.

### Exporting a selection

The task table (`/projects/:id/tasks`) exports the tasks that are ticked or
everything its filters find, through the same address with two more
parameters:

| Parameter | Values                                                                                   |
| --------- | ---------------------------------------------------------------------------------------- |
| `select`  | `picked` with up to 200 `task=<id>`, or `filter` with the filter parameters of the table |
| `expect`  | how many tasks the person was told the file holds                                        |

`scope` and `batch` do not count then: the selection says which tasks, and
every one of them is in the file, finished or not. Gold and qualification
tasks are left out as always. When the selection holds another number of tasks
than `expect` by the time the file is asked for, nothing is sent and the table
says so. The audit entry has the number of tasks.

### Files for clients

`GET /client/projects/:id/download?format=&batch=` gives a client of the
project its finished tasks, when a manager allowed downloads on the members
page. Every other parameter is ignored. The formats are the same, and `coco`,
`yolo`, `voc` and `conll` hold exactly what they hold for managers. JSON Lines
and CSV are written separately, so that a field added to the managers' files
does not turn up in these by itself:

- `jsonl`: `task_id`, `external_id`, `batch`, `data`, `result`, and `answers`
  with `annotator` ("Annotator 1", as on the client's pages) and `answer`.
- `csv`: one row per task with `task_id`, `external_id`, `batch`, a column per
  part of the result, `result` as JSON and `data`.

`result` is the consensus, or the only accepted answer, and empty when the
answers have nothing in common. There are no times, scores, review decisions,
suggestions or versions in either. Rows of the client's file that were turned
into gold tasks are missing, here and on the pages.

### Versions of the dataset

The export page also keeps versions: the results of the finished tasks as they
are at one moment, under a number and a name. Nothing done later changes one:
no review, dispute or adjudication, no change of a gold task, a batch or the
schema. `/projects/:id/export/versions/new` makes one, from every finished task
or from what a filter of the task table finds. Gold and qualification tasks are
left out as always.

`GET /projects/:id/export/versions/:number/download?format=&part=&annotators=&versions=&split=`

| Parameter    | Values                              | Default     |
| ------------ | ----------------------------------- | ----------- |
| `format`     | as for the export                   | `jsonl`     |
| `part`       | `train`, `validation`, `test`       | all of it   |
| `annotators` | `pseudonym`, `email`                | `pseudonym` |
| `versions`   | `yes`: versions of the instructions | left out    |
| `split`      | `yes`, in `jsonl` and `csv`         | left out    |

The file is the one the project's export would have given at that moment, with
the schema of that day. Asking again gives the same bytes, dates inside
`coco` and the zip files included.

- `split=yes` adds the part of each task: the field `split` at the end of a
  JSON line, the column `split` at the end of a CSV row.
- The data of the tasks is not copied into a version. A task that is deleted
  leaves the version with its answers, so nothing about it stays behind. It is
  missing from the files, the header `X-Missing-Tasks` says how many are, and
  the version's page lists their task numbers.
- `annotators=email` gives the address a person has now. Someone whose account
  is gone has the pseudonym.

**The split.** Every task has a point from 0 to 99. The points under the share
of train are train, the next ones validation, the rest test. The point is the
first eight hex digits of the SHA-256 of the external id (UTF-8), read as a
number, modulo 100. A task without an external id takes its `task_id`:

```python
int(hashlib.sha256((external_id or task_id).encode()).hexdigest()[:8], 16) % 100
```

`row-1` has the point 19. A task that is imported again with its external id is
therefore in the same part as before, and so are two tasks with the same one.
The shares are chosen with the first version of a project, 80, 10 and 10 unless
said otherwise, and are the same for all later ones: with other shares a task
could move from train to test. They can be chosen again only when every version
of the project has been deleted. The shares are met approximately, better the
more tasks there are.

### Exports on a schedule

Where the server has a [storage for files](files.md#setting-it-up), a project can
write exports there by itself. The Export tab lists them;
`/projects/:id/export/schedules/new` makes one, and so does the export dialog of
the task table with the filter it shows. Whoever may export labels may do this.
What is in a file, and how annotators are named in it, is the same as when
somebody downloads the export with the same choices.

**When.** Every day, Monday to Friday, one day of the week or one day of the
month, at a full hour in UTC. A month without a 31st has it on its last day. When
the server was off at the time, the file is written once after it is back, not
once for every time that was missed. A draft or an archived project writes
nothing. Any export can also be started by hand or by an
automation ("When a batch is done, then write the scheduled export"), and one
that is only started that way needs no days.

**Where.** `exports/<project>/<export>/` in the folder or the bucket, under a name
with the project, the date, the time in UTC and the format:

```
exports/cm5…/cm7…/street-signs-2026-12-28-0600.csv
exports/cm5…/cm8…/street-signs-2026-12-28-0600-new.jsonl
exports/cm5…/cm8…/street-signs-2026-12-28-0600-new.jsonl.taken-back.csv
```

A file is there completely or not at all. The page of the export lists them with
size and tasks, and gives them to who may export labels
(`GET /projects/:id/export/files/:fileId`, with `?part=taken-back` for the second
file). Each download is in the audit trail. Files are removed after the number of
days the export says, 90 unless changed, and with the export itself. Who takes
them from the storage directly is up to the storage: give a program that
collects them a key of its own that can only read `exports/`.

**Only what is new.** The first file holds every finished task. Each later one
holds

- the tasks that were finished since, and
- those whose result is another one than the files have said so far: another
  label, a settled disagreement, a corrected answer, a new review.

A task is there as a whole, as in a full export, so whoever collects the files
replaces what they have under its `task_id`. A second file,
`<name>.taken-back.csv`, names the tasks of earlier files that no longer count,
with `task_id`, `external_id` and `reason`: `opened again`, `deleted`, or `no
longer in the filter`. Apply it as well: remove these rows. A task that is
finished again later is in a file again. When nothing is new no file is written,
and the list says so.

What is new is found by comparing the results with what the files said, not by
dates. So a change that is saved at the very moment a file is written is in this
file or in the next one, never in both and never in neither. A new name for a
batch is no change of a result. "Start over" lets the next file hold everything
again.

**When it fails.** A file that cannot be written is tried twice more within a few
minutes. Then the list says why, and nothing counts as told: the next file has it.
After two failures in a row the admins and project managers get a notice, once
until a file was written again. The export stays on.

### JSON Lines

One object per task:

| Field              | Value                                                        |
| ------------------ | ------------------------------------------------------------ |
| `task_id`          | The task's id in the portal                                  |
| `external_id`      | The `id` from the import, or `null`                          |
| `batch`            | Name of the batch                                            |
| `status`           | `open`, `adjudication` or `complete`                         |
| `data`             | The imported row                                             |
| `consensus`        | The merged answer, or `null`                                 |
| `agreement`        | 0 to 1, or `null`                                            |
| `annotations`      | List of accepted annotations, oldest first (see below)       |
| `consensus_source` | `majority`, `adjudicated`, `imported` (see below), or `null` |

`consensus_source` says how the task was settled: merged from the accepted
answers, by a reviewer, or [in another tool](moving-over.md), and then it has
no annotations.

Each annotation has `annotator`, `answer`, `review_status` (`approved`,
`fixed` or `not_required`), `qa_score` (1 to 5 or `null`), `active_seconds`
and `submitted_at`. An answer has the shape of a gold answer above; entity
spans also carry the covered `text`, boxes and spans the `attributes` they
have, a pairwise answer has `scores` and `rationale`, and an answer to a
[ranking](#rankings) has `ranking`, `scores` and `rationale`. Where the labels are
a tree, an answer has `paths` and `names` beside `labels`, in the same order:

```json
{ "labels": ["shoes_other"], "paths": [["Shoes", "Other"]], "names": ["Other"] }
```

With `versions=yes` each annotation also has `claimed_under_version`, the
version of the instructions when the annotator took the task, and
`handed_in_under_version`, the one when the answer was last handed in. The same
number twice means the answer was made under that version; two numbers mean the
text changed in between. Both are `null` for work from before versions were
kept, and the first alone for a task that was claimed before then.

### CSV

One row per accepted annotation, then one row with `consensus` as the
annotator for a task that has a consensus. Columns, in this order:

`task_id`, `external_id`, `batch`, `annotator`, `review_status`, `qa_score`,
`active_seconds`, the answer columns, `submitted_at`, `answer`, `data`,
`task_status` (`open`, `adjudication` or `complete`). With `versions=yes`,
`claimed_under_version` and `handed_in_under_version` follow, empty where the
version is not known and on the consensus row.

| Kind           | Answer columns                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Classification | `labels` (joined with `\|`)                                                                      |
| The same, tree | `labels` (the ids), `label_paths` (`Shoes > Other`) and `label_names`, joined with `\|`          |
| Entities       | `entities` (`TYPE:text; TYPE:text`)                                                              |
| Pairwise       | `preference`, `a_<dimension>` and `b_<dimension>` per rubric, `rationale`                        |
| Boxes          | `boxes` (JSON list)                                                                              |
| Custom form    | `input_<id>` per question, in page order                                                         |
| Conversation   | `turn_<key>` per rating of a turn, `turn_tags`, `rewritten_turns`, `wrong_turn`, `overall_<key>` |
| Ranking        | `ranking` (`b > a = c`), `<response>_<dimension>` per response and rubric, `rationale`           |

With attributes the `entities` column says them in brackets,
`PERSON:Ada (Role: author)`, by their names and in the order of the schema;
`boxes` has them by key.

In the columns of a custom form a multiple choice is joined with `|`, yes/no
is `yes` or `no`, choices are their `value`, and an empty cell is a question
without an answer.

In the columns of a conversation `3=4; 5=2` says that turn 3 got a 4 and turn
5 a 2. Tags are joined with `|` (`5=made up|unsafe`), `rewritten_turns` lists
the turns, and `wrong_turn` is a turn, `none`, or empty when nobody said. The
rewrites themselves are in `answer`. A column is there when the project asks
for it.

`answer` holds the whole answer as JSON and `data` the imported row as JSON.
A task without accepted work has no row. A task waiting for adjudication has
no consensus, in this or any other format, until a reviewer settles it.

A cell that starts with `=`, `+`, `-` or `@` gets a single quote in front, so
a spreadsheet program shows it as text instead of running it as a formula.
Numbers are written as they are. The payout and quality CSV files are guarded
the same way.

### Preference pairs

For rankings: JSON Lines as reward models and preference training take them. A
finished task gives one line for every two responses of which the consensus
places one higher, so four responses without a tie give six.

```json
{
  "prompt": "…",
  "chosen": "…",
  "rejected": "…",
  "chosen_response": "response_2",
  "rejected_response": "response_1",
  "task_id": "…",
  "external_id": "row-7"
}
```

Two responses that share a place make no line, since neither is better, and
neither do two with the same text. Gold tasks are left out as in every format
of labels. In a version of the dataset with splits, `split` is there too, and
all pairs of a task are in the same one.

### COCO

`info`, `categories` (in schema order, ids from 1), `images` (`id`,
`file_name` with the image address or the name of the file, `width`, `height`, `task_id`) and
`annotations` (`bbox` as `[x, y, width, height]` in pixels, `area`,
`category_id`, `image_id`). A box with attributes has them in `attributes`, an
object by key, which is where other tools put them too.

### YOLO

A zip with:

- `classes.txt`: the labels in schema order, one per line. The line number,
  from 0, is the class index.
- `labels/<name>.txt`: one line per box, `class cx cy w h`, where the centre
  and the size are shares of the image width and height.
- The format has no place for attributes. They are left out, and the export
  page says so for a project that has some; take COCO, Pascal VOC or JSON
  Lines to keep them.
- `manifest.csv`: `file`, `task_id`, `external_id`, `image`, `width`,
  `height`, `boxes` for every exported task. `file` is empty for a task
  without a label.

The images are not in the zip. The manifest has their addresses, or for
[pictures the portal keeps](files.md) their names.

### Pascal VOC

The same zip with `annotations/<name>.xml` in place of the label files:
`filename`, `path` (the image address), `size` and one `object` with `name`
and `bndbox` (`xmin`, `ymin`, `xmax`, `ymax`) per box. Corners are whole
pixels counted from 0 at the top left. An object with attributes has them in
`attributes`, one `attribute` with `name` (the key) and `value` each.

### File names in a zip

`<name>` is the file name of the image without its extension, or else the
external id, or else the task id. Only letters, digits, `.`, `-` and `_` are
kept, so a name never holds a folder or `..`. When two tasks get the same
name the second becomes `<name>-2`. A zip holds at most 65,533 tasks; export
a larger project one batch at a time.

### CoNLL

One token and its tag per line, separated by a space, and an empty line after
each task:

```
Ada B-PERSON
Lovelace I-PERSON
met O
```

Tags are BIO: `B-TYPE` on the first token of an entity, `I-TYPE` on the rest
of it, `O` elsewhere. A word (letters, digits, an apostrophe inside it) is a
token and so is every other character that is not white space. White space in
an entity type becomes `_`. A tag has no place for attributes: they are left
out.

Spans are character offsets and need not end where a token ends: an
annotator can select half a word. Every token a span touches gets its tag,
which widens such a span to whole tokens. The export page counts the spans
that do not line up when asked ("Count the spans that do not line up").

## Finished work from another tool

Label Studio, COCO, YOLO, CoNLL and data sets from Hugging Face have a page of
their own, which makes the schema from the file and takes the labels in as
results: see [moving over](moving-over.md).

## Importing an export again

The JSON Lines and the CSV export can be imported, into the same project or
another one with a matching schema. Each task comes back with its `data` and
its external id, in the same order. Its consensus becomes the gold answer of
the new task, after the same checks any gold answer gets, so tasks with a
consensus come back as gold tasks (or as test questions, with "qualification
test" ticked) and the others as ordinary tasks.

- A file is taken for an export by its shape: a JSON object with `task_id`,
  `data`, `consensus` and `annotations`, or a CSV file with the columns
  `task_id`, `annotator`, `answer` and `data`. Anything else is read as
  ordinary rows.
- The annotations of the single annotators are not imported. They belong to
  people and reviews in the project they came from.
- A gold answer for a pairwise task is the preference. The rubric scores of a
  consensus are not part of it. For a ranking it is the order.
- A multi-label consensus without any label is not an answer, so that task
  comes back without one. So does a custom form whose consensus is free text
  only, or a conversation with nothing but a rewrite, which cannot be scored.
- The CSV export has no row for a task without accepted work, so such tasks
  are only in the JSON Lines file.
