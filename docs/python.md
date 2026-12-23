<!-- The python and bash blocks are run in order by python/tests/test_docs.py. Use sh or text for one that is not. -->

# Python client and command

A package for Python 3.10 and later, and a command `labeling`, for the
[JSON API](api.md): tasks in, labels out, and the retries in between. It lives
in `python/` of this repository, has a version of its own and brings no other
package along.

## Installing

It is not on PyPI. Install it from the repository, or from a copy of it:

```sh
pip install "labeling-portal @ git+https://github.com/sorin-work/labeling-portal#subdirectory=python"
pip install ./python              # in a copy of the repository
pip install "./python[pandas]"    # with pandas, for data frames
```

## The address and the token

Make a token on **Your account** ([scopes](api.md#tokens)). `read` and
`import` are enough to import, wait and export; the list of batches, gold
answers, suggestions and new projects need `manage`.

Both the package and the command read `LABELING_URL` and `LABELING_TOKEN`.
Without them they read the file that `labeling login` writes,
`~/.config/labeling/config`:

```text
url = https://labels.example.com
token = lp_...
```

- `labeling login` asks for the token without showing it. It is never an
  argument of the command, where the history of the shell would keep it.
- A file that others can read is refused. `LABELING_CONFIG` names another one.
- The address and the token come from the same place. When only one of the
  variables is set, nothing is sent.
- `http://` is refused except on this machine, since anybody on the way could
  read the token. `LABELING_ALLOW_HTTP=yes` or `allow_http = yes` in the file
  allows it on a network you trust.
- `HTTPS_PROXY`, `NO_PROXY` and `SSL_CERT_FILE` count as for other programs in
  Python. A redirect is not followed: the token goes to the address you gave.

## From Python

```python
from labeling_portal import Client

client = Client()  # or Client("https://labels.example.com", token)
for project in client.projects():
    print(project.id, project.name, project.status)

project = client.project(PROJECT)  # by its id
print(project.info().progress)
```

### Importing

```python
imported = project.import_rows(
    [
        {"id": "rev-1", "text": "Arrived a day early."},
        {"id": "rev-2", "text": "The box was open."},
    ],
    name="March",
)
print(imported.tasks, imported.batch.id)

project.import_file("april.csv", duplicates="skip")
```

A row is a dict with the fields of [the import](import-export.md#import-files),
`_gold` and `_prediction` among them. A data frame works too. Its columns are
the fields, a cell without a value is left out, and the index is not sent:

```python
import pandas

frame = pandas.DataFrame({"id": ["a", "b"], "text": ["Works well.", "It broke."]})
project.import_rows(frame, name="From a frame")
```

`teams` and `tags` say who the batch is for, and `qualification=True` imports
test questions. `duplicates` is `import`, `skip` or `stop`, as in the
[API](api.md#post-apiv1projectsidbatches-import).

One import takes 5,000 rows and 5 MB. `split_rows` makes parts of more, the
same ones for the same rows:

```python
from labeling_portal import split_rows

many = [{"id": f"row-{n}", "text": f"Text number {n}"} for n in range(6000)]
for number, part in enumerate(split_rows(many), 1):
    project.import_rows(part, name=f"May, part {number}", key=f"may-{number}")
```

### Nothing twice

A request without an answer is sent again, up to five times, and so is one the
portal answers with 429, 500, 502, 503 or 504. The waits get longer and are
never shorter than `Retry-After` says. Every write carries an
`Idempotency-Key` that is made once and is the same in all of its tries, so an
upload that arrived although its answer got lost is not imported again.

When all tries fail, `ConnectionFailed` has the `key` that was used, and so has
the `ApiError` of a 5xx answer. The same
call with that key does what was not done yet, or answers with what was:

```python
from labeling_portal import ConnectionFailed

rows = [{"text": "Only once, please."}]
try:
    done = project.import_rows(rows, name="June")
except ConnectionFailed as error:
    print("Try again later with", error.key)
```

A script that may be run again as a whole should bring keys of its own, as the
loop above does with `may-1` and `may-2`. The key of an import counts for good
in its project, and the same key with other rows is refused.

### Waiting

```python
batch = imported.batch
now = batch.wait(every=60, timeout=8 * 3600, on_progress=print)
print(f"{now.complete} of {now.tasks} tasks of {now.name} are complete")
```

Without a `timeout` it waits as long as it takes; with one it raises
`NotFinished`. A [webhook](api.md#webhooks) tells the same to a server that is
always up.

### Results

```python
for task in batch.results():
    print(task["external_id"], task["data"]["text"], task["consensus"])

for page in project.results().pages(500):
    print(len(page), "tasks")

frame = project.results().frame()
print(frame[["external_id", "data.text", "consensus"]])

for part in project.results().frames(500):
    print(part.shape)
```

- A task is a dict, as a line of [JSON Lines](import-export.md#exports) has it.
  In a data frame it is one row, and the fields it was imported with are
  columns such as `data.text`.
- Finished tasks only, unless you ask for `unfinished=True`. People are
  pseudonyms unless you ask for `emails=True`.
- The whole download arrives before the first task comes out, in memory up to
  16 MB and in a temporary file beyond. So a broken connection is tried again
  and never looks like the end of the data.
- Every loop over `results()` is a download, and recorded as one in the audit
  trail. Keep the rows, or export a file, to go through them more than once.

Files in any format of the export are streamed to disk. The file appears when
it is whole; until then the one from before stays:

```python
saved = project.export("labels.csv", "csv")
print(saved.path, saved.size)
```

### Versions of the dataset

Train on a [version](import-export.md#versions-of-the-dataset), which stays as
it is while labeling goes on:

```python
dataset = client.project(DATASET)
for version in dataset.versions():
    print(version.number, version.name, version.state, version.tasks)

train = dataset.version(1).results("train").frame()
test = dataset.version(1).results("test").frame()
dataset.version(1).export("dataset-v1.jsonl", split=True)
```

### Suggestions and gold answers

Let a model of yours suggest answers for tasks nobody was given yet:

```python
batch = project.import_rows([{"text": "Suggest for me"}, {"text": "And me"}], name="July").batch
with batch.paused():
    for tasks in batch.unsuggested():
        batch.suggest([{"id": task["id"], "answer": model(task["data"]["text"])} for task in tasks])
```

`paused()` stops handing out the batch and resumes it at the end, if it was
running before. It stays paused when the block fails, or when gold tasks are
left without a suggestion and would stand out
([why](api.md#post-apiv1projectsidbatchesbatchidsuggestions)).

```python
project.import_rows([{"id": f"aug-{n}", "text": f"August {n}"} for n in range(3)], name="August")
changed = project.set_gold(
    [{"externalId": "aug-1", "answer": "positive"}], reason="Checked by two experts"
)
print(changed[0]["outcome"])
```

### Projects

```python
draft = client.create_project(
    "Sentiment, March",
    {
        "kind": "text_classification",
        "textField": "text",
        "labels": ["positive", "negative"],
    },
    overlap=2,
    rateCents=12,
)
draft.set_status("ACTIVE")  # launches it
```

### Everything else

`request` makes any call of [the list](api-calls.md), with the same token,
retries and errors:

```python
path = f"/projects/{draft.id}/settings"
settings = client.request("GET", path)
changed = client.request(
    "PATCH", path, json={"overlap": 3}, headers={"If-Match": settings.headers["ETag"]}
)
print(changed.json()["changed"])
```

### Errors

All of them are a `LabelingError`:

| Error              | When                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `ApiError`         | The portal refused. `status`, `message`, and `problems` with the lines that failed; `more` counts those left out |
| `ConnectionFailed` | No answer after all tries. `key` is there for a write                                                            |
| `NotFinished`      | `wait` ran out of time                                                                                           |
| `ConfigError`      | No address or token, or one that cannot be used                                                                  |

```python
from labeling_portal import ApiError

try:
    project.import_rows([{"text": "Fine"}, {"txt": "A typing mistake"}], name="Oops")
except ApiError as error:
    print(error.status, error.message)
    for problem in error.problems:
        print(problem.where, problem.message)
```

What could never be sent, such as a row with a `NaN` in it, is a `ValueError`
that names the row.

## From a shell

```bash
labeling projects
labeling import "$PROJECT" may.jsonl --name "May" --duplicates skip
labeling status "$PROJECT"
labeling export "$DATASET" --format csv --output labels.csv
labeling export "$DATASET" --dataset-version 1 --part train > train.jsonl
```

`import` prints the id of the batch on standard output and everything else on
standard error, so a script can go on with it:

```bash
batch=$(printf '{"text": "From a pipe"}\n' | labeling import "$PROJECT" - --format jsonl)
labeling status "$PROJECT" --batch "$batch"
```

- `import --wait` and `status --batch ID --wait` wait until the batch is
  complete, `--timeout SECONDS` at most.
- `import` stops when rows are in the project already, as the import page does,
  and imports nothing. `--duplicates skip` leaves them out and
  `--duplicates import` takes them in.
- When nobody answers an import, the command says with which `--key` to run it
  again. A `--key` of your own makes it safe to run at any time.
- `--json` prints JSON for `projects`, `import` and `status`.
- A larger JSON Lines file goes in parts: `split -l 5000 tasks.jsonl part-`,
  then an import for each part with `--format jsonl` from standard input.

| Exit code | Meaning                                                               |
| --------- | --------------------------------------------------------------------- |
| 0         | Done                                                                  |
| 1         | The portal refused it; the reason is on standard error                |
| 2         | Wrong arguments, no address or token, or a file that cannot be used   |
| 3         | No answer from the portal, after trying again                         |
| 4         | `--wait` ended before the batch was complete                          |
| 130       | Interrupted. During an import the key to try again with is said first |

## Working on it

```sh
python3 -m venv python/.venv
python/.venv/bin/pip install -e python -r python/requirements-dev.txt
npm run test:python
```

This builds the app, starts it on a database of its own with the demo data in
it, and runs Ruff, mypy and the tests with the Python of `python/.venv`, or the
one `PYTHON` names. `npm run test:python -- -k import` runs only the tests that
match. There is no stand-in for the app: broken connections are made by a small
proxy in front of it (`python/tests/proxy.py`). The examples on this page are
among the tests.

| Variable                  | Default                                                             | Purpose                                                                                                    |
| ------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `PYTHON`                  | `python/.venv/bin/python`                                           | The Python with the packages in it                                                                         |
| `PYTHON_E2E_DATABASE_URL` | `postgresql://labeling:labeling@localhost:5432/labeling_python_e2e` | Their database, emptied at every run, by the [rules](browser-tests.md#their-database) of the browser tests |
| `PYTHON_E2E_PORT`         | `4425`                                                              | Where the server under test listens                                                                        |

The calls the package makes by itself are in
`python/src/labeling_portal/_routes.py`, and a test compares them with the
description the app serves. When a call of the API changes, change them
together. The version is in `_version.py`. Raise it when what people use
changes.
