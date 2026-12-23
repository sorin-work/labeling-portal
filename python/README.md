# Python client for the labeling portal

Import tasks, wait for people to label them and read the results, from Python
or with the command `labeling`:

```python
from labeling_portal import Client

project = Client().project("cmx1")
batch = project.import_rows([{"id": "a", "text": "Works well."}], name="March").batch
batch.wait()
frame = batch.results().frame()
```

Python 3.10 or later, no other packages; pandas only for data frames.

It is not on PyPI. Install it from the repository:

```sh
pip install "labeling-portal @ git+https://github.com/sorin-work/labeling-portal#subdirectory=python"
```

The guide is [docs/python.md](https://github.com/sorin-work/labeling-portal/blob/main/docs/python.md).

## Working on it

```sh
python3 -m venv python/.venv
python/.venv/bin/pip install -e python -r python/requirements-dev.txt
npm run test:python
```

The tests need PostgreSQL and Node, as the app does: they run against the app
itself.
