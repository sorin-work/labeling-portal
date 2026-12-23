"""The client: projects, batches and versions of the dataset.

`Project`, `Batch` and `Version` stand for something by its id and ask the
portal nothing until one of their methods is called. The same with `Info` at
the end also has what the portal said about it, as it was then.
"""

from __future__ import annotations

import datetime
import os
import ssl
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from . import _rows
from ._config import find_access
from ._http import Query, Reply, Transport
from ._results import Results, Saved, save
from ._routes import ROUTES, checked_id
from ._rows import MAX_BYTES, Row, Rows
from .errors import LabelingError, NotFinished

DuplicateChoice = Literal["import", "skip", "stop"]
Format = Literal["jsonl", "csv", "coco", "yolo", "voc", "conll", "pairs"]
Part = Literal["train", "validation", "test"]
Status = Literal["ACTIVE", "PAUSED", "ARCHIVED"]

JSON = "application/json"


class Client:
    """A connection to one portal with one API token.

    Without arguments the address and the token come from `LABELING_URL` and
    `LABELING_TOKEN`, or from the file `labeling login` writes.

    A request that gets no answer, or the answer to come back later, is sent
    again up to `retries` times. `timeout` is how long the portal may be silent,
    in seconds.
    """

    def __init__(
        self,
        address: str | None = None,
        token: str | None = None,
        *,
        timeout: float = 60.0,
        retries: int = 5,
        allow_http: bool = False,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        if (address is None) != (token is None):
            raise ValueError("Give both the address and the token, or neither.")
        if address is None or token is None:
            found = find_access()
            address, token = found.address, found.token
            allow_http = allow_http or found.allow_http
        self._transport = Transport(
            address,
            token,
            timeout=timeout,
            retries=retries,
            allow_http=allow_http,
            ssl_context=ssl_context,
        )

    @property
    def address(self) -> str:
        return self._transport.address

    def __repr__(self) -> str:
        return f"Client({self.address!r})"

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Query | None = None,
        json: object = None,
        body: bytes | None = None,
        content_type: str | None = None,
        headers: Mapping[str, str] | None = None,
        key: str | None = None,
    ) -> Reply:
        """Any call of the API, by its address below `/api/v1`.

        For what has no method here. It has the same token, tries, errors and
        Idempotency-Key as everything else. `json` is sent as JSON, `body` as
        it is.
        """
        if json is not None:
            if body is not None:
                raise ValueError("Give json or body, not both.")
            body, content_type = _rows.to_json(json), JSON
        if body is not None and content_type is None:
            content_type = "application/octet-stream"
        return self._transport.request(
            method.upper(),
            path,
            query=query,
            body=body,
            content_type=content_type,
            headers=headers,
            key=key,
        )

    def _call(
        self,
        name: str,
        ids: Mapping[str, str | int] | None = None,
        *,
        query: Query | None = None,
        json: object = None,
        body: bytes | None = None,
        content_type: str | None = None,
        key: str | None = None,
    ) -> Any:
        route = ROUTES[name]
        return self.request(
            route.method,
            route.at(**(ids or {})),
            query=query,
            json=json,
            body=body,
            content_type=content_type,
            key=key,
        ).json()

    def projects(self) -> list[ProjectInfo]:
        """The projects you can see."""
        return [ProjectInfo(self, data) for data in self._call("listProjects")["projects"]]

    def project(self, project_id: str) -> Project:
        """The project with this id. Nothing is asked yet; `info()` does."""
        return Project(self, project_id)

    def create_project(
        self,
        name: str,
        schema: Mapping[str, Any],
        *,
        key: str | None = None,
        **settings: Any,
    ) -> ProjectInfo:
        """Makes a project as a draft. `project.set_status("ACTIVE")` launches it.

        `schema` is what the settings page shows under "JSON". `settings` are the
        others of that page by their names in the API, such as `overlap=2` or
        `instructions="..."`.
        """
        made = self._call(
            "createProject", json={**settings, "name": name, "schema": schema}, key=key
        )
        return ProjectInfo(self, {**made["project"], "schema": made["settings"]["schema"]})


class Project:
    """A project by its id."""

    def __init__(self, client: Client, project_id: str) -> None:
        self._client = client
        self.id = checked_id(project_id)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.id!r})"

    def _call(self, name: str, **options: Any) -> Any:
        return self._client._call(name, {"projectId": self.id}, **options)

    def info(self) -> ProjectInfo:
        """Its name, status, schema and progress as they are now."""
        read = self._call("getProject")
        return ProjectInfo(self._client, read["project"], read["progress"])

    def set_status(self, status: Status, *, key: str | None = None) -> bool:
        """Launches (`ACTIVE`), pauses or archives it. False when it was so already."""
        changed: bool = self._call("setStatus", json={"status": status}, key=key)["changed"]
        return changed

    # ---------- tasks in ----------

    def import_rows(
        self,
        rows: Rows,
        *,
        name: str,
        duplicates: DuplicateChoice | None = None,
        teams: Sequence[str] = (),
        tags: Sequence[str] = (),
        qualification: bool = False,
        key: str | None = None,
    ) -> Imported:
        """Imports dicts or a data frame as a new batch, all rows or none.

        At most 5,000 rows and 5 MB; `split_rows` makes parts of more. A cell of
        a data frame without a value is left out of its row, and its index is not
        sent. In an error `line 7` is the seventh row.

        `duplicates` says what to do with rows that are there already: `import`
        takes them in, as the API does when nothing is said, `skip` leaves them
        out and `stop` imports nothing. `teams` and `tags` say who the batch is
        for.

        A `key` of your own makes the import happen once for good, also when the
        script is run again.
        """
        return self._import(
            _rows.encode(rows), "rows.jsonl", name, duplicates, teams, tags, qualification, key
        )

    def import_file(
        self,
        file: str | os.PathLike[str],
        *,
        name: str | None = None,
        duplicates: DuplicateChoice | None = None,
        teams: Sequence[str] = (),
        tags: Sequence[str] = (),
        qualification: bool = False,
        key: str | None = None,
    ) -> Imported:
        """Imports a CSV, TSV, JSON Lines or JSON file as it is, like `import_rows`.

        Without a `name` the batch is called like the file.
        """
        with open(file, "rb") as opened:
            body = opened.read(MAX_BYTES + 1)
        return self.import_bytes(
            body,
            filename=Path(file).name,
            name=name,
            duplicates=duplicates,
            teams=teams,
            tags=tags,
            qualification=qualification,
            key=key,
        )

    def import_bytes(
        self,
        body: bytes,
        *,
        filename: str,
        name: str | None = None,
        duplicates: DuplicateChoice | None = None,
        teams: Sequence[str] = (),
        tags: Sequence[str] = (),
        qualification: bool = False,
        key: str | None = None,
    ) -> Imported:
        """Imports a file that is in memory. `filename` tells its format."""
        if len(body) > MAX_BYTES:
            raise ValueError(f"{filename} is larger than 5 MB. Import it in parts.")
        return self._import(body, filename, name, duplicates, teams, tags, qualification, key)

    def _import(
        self,
        body: bytes,
        filename: str,
        name: str | None,
        duplicates: str | None,
        teams: Sequence[str],
        tags: Sequence[str],
        qualification: bool,
        key: str | None,
    ) -> Imported:
        if isinstance(teams, str) or isinstance(tags, str):
            raise TypeError("teams and tags are lists of names.")
        read = self._call(
            "importBatch",
            query={
                "name": name,
                "filename": filename,
                "duplicates": duplicates,
                "team": teams,
                "tag": tags,
                "qualification": "1" if qualification else None,
            },
            body=body,
            key=key,
        )
        batch, found = read["batch"], read["duplicates"]
        return Imported(
            batch=Batch(self._client, self.id, batch["id"]) if batch else None,
            name=batch["name"] if batch else None,
            tasks=batch["tasks"] if batch else 0,
            repeated=read["repeated"],
            duplicates=found and Duplicates.read(found),
        )

    # ---------- batches ----------

    def batches(self) -> list[BatchInfo]:
        """The batches, the newest first. Needs a token with the scope `manage`."""
        read = self._call("listBatches")["batches"]
        return [BatchInfo(self._client, self.id, data) for data in read]

    def batch(self, batch_id: str) -> Batch:
        return Batch(self._client, self.id, batch_id)

    def set_gold(self, answers: Rows, *, reason: str, key: str | None = None) -> list[Row]:
        """Sets the expected answers of up to 200 tasks, all of them or none.

        Each answer is `{"id" or "externalId": ..., "answer": ...}`. The list that
        comes back says for each task whether it was `made` a gold task, `edited`
        or `unchanged`.
        """
        body = {"reason": reason, "answers": [dict(one) for one in _rows.as_dicts(answers)]}
        tasks: list[Row] = self._call("setGold", json=body, key=key)["tasks"]
        return tasks

    # ---------- results out ----------

    def results(
        self,
        *,
        unfinished: bool = False,
        emails: bool = False,
        instruction_versions: bool = False,
    ) -> Results:
        """The finished tasks with their answers; with `unfinished` all others too.

        People are pseudonyms unless `emails` is asked for.
        `instruction_versions` adds under which instructions work was done.
        """
        return _labels(self, None, unfinished, emails, instruction_versions)

    def export(
        self,
        target: str | os.PathLike[str],
        format: Format = "jsonl",
        *,
        unfinished: bool = False,
        emails: bool = False,
        instruction_versions: bool = False,
    ) -> Saved:
        """Streams the same to a file, in any format of the export page."""
        return _save_labels(self, None, target, format, unfinished, emails, instruction_versions)

    def versions(self) -> list[VersionInfo]:
        """The versions of the dataset, the newest first."""
        read = self._call("listVersions")["versions"]
        return [VersionInfo(self._client, self.id, data) for data in read]

    def version(self, number: int) -> Version:
        """A version of the dataset, by its number."""
        return Version(self._client, self.id, number)


class ProjectInfo(Project):
    """A project as it was when the portal was asked."""

    def __init__(
        self, client: Client, data: Mapping[str, Any], progress: Mapping[str, int] | None = None
    ) -> None:
        super().__init__(client, data["id"])
        self.name: str = data["name"]
        self.description: str = data["description"]
        self.kind: str = data["kind"]
        self.status: str = data["status"]
        self.overlap: int = data["overlap"]
        self.created_at = _date(data["createdAt"])
        self.schema: Mapping[str, Any] | None = data.get("schema")
        """Not in a list of projects; `info()` has it."""
        self.progress = progress
        """`tasks`, `complete`, `adjudication` and so on; only from `info()`."""
        self.data = data
        """All the portal said, for what has no attribute yet."""

    def __repr__(self) -> str:
        return f"ProjectInfo({self.id!r}, {self.name!r}, {self.status})"


@dataclass(frozen=True)
class Duplicates:
    """Rows of an import that are in the project already, or in the file twice."""

    rows: int
    in_project: int
    in_file: int
    left_out: int
    complete: bool
    """False while the portal still prepares older tasks: there can be more."""
    examples: Sequence[Row]

    @classmethod
    def read(cls, data: Mapping[str, Any]) -> Duplicates:
        return cls(
            rows=data["rows"],
            in_project=data["inProject"],
            in_file=data["inFile"],
            left_out=data["leftOut"],
            complete=data["complete"],
            examples=data["examples"],
        )


@dataclass(frozen=True)
class Imported:
    """What an import did."""

    batch: Batch | None
    """None when `skip` left every row out."""
    name: str | None
    tasks: int
    repeated: bool
    """The import with this key was done before, and nothing was imported now."""
    duplicates: Duplicates | None
    """None for qualification questions, which are not compared."""


@dataclass(frozen=True)
class Progress:
    """How far a batch is. Gold tasks and qualification questions are not counted."""

    name: str
    tasks: int
    complete: int
    adjudication: int

    @property
    def done(self) -> bool:
        return self.complete >= self.tasks


class Batch:
    """A batch by its id."""

    def __init__(self, client: Client, project_id: str, batch_id: str) -> None:
        self._client = client
        self.project_id = project_id
        self.id = checked_id(batch_id)
        self._gold_without = 0

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.id!r})"

    def _call(self, name: str, **options: Any) -> Any:
        ids = {"projectId": self.project_id, "batchId": self.id}
        return self._client._call(name, ids, **options)

    def progress(self) -> Progress:
        read = self._call("getBatch")["batch"]
        return Progress(read["name"], read["tasks"], read["complete"], read["adjudication"])

    def wait(
        self,
        *,
        timeout: float | None = None,
        every: float = 30.0,
        on_progress: Callable[[Progress], object] | None = None,
    ) -> Progress:
        """Waits until every task is complete, however long that takes.

        Asks once in `every` seconds. After `timeout` seconds it raises
        `NotFinished`. A webhook for `batch.completed` does the same without a
        program that has to stay up.
        """
        if every < 1:
            raise ValueError("Ask at most once a second.")
        end = None if timeout is None else time.monotonic() + timeout
        while True:
            now = self.progress()
            if on_progress is not None:
                on_progress(now)
            if now.done:
                return now
            left = None if end is None else end - time.monotonic()
            if left is not None and left <= 0:
                raise NotFinished(
                    f"{now.complete:,} of {now.tasks:,} tasks of {now.name!r} are complete."
                )
            time.sleep(every if left is None else min(every, left))

    def pause(self, *, key: str | None = None) -> bool:
        """Stops handing out its tasks. False when it was paused already."""
        return self._change({"paused": True}, key)

    def resume(self, *, key: str | None = None) -> bool:
        return self._change({"paused": False}, key)

    def set_priority(self, priority: int, *, key: str | None = None) -> bool:
        """-100 to 100. Batches with a higher one are handed out first."""
        return self._change({"priority": priority}, key)

    def _change(self, change: Mapping[str, object], key: str | None) -> bool:
        changed: bool = self._call("changeBatch", json=change, key=key)["changed"]
        return changed

    @contextmanager
    def paused(self) -> Iterator[None]:
        """Pauses the batch for a `with` block, to hand in suggestions in parts.

        It is resumed at the end if it was not paused before. It stays paused
        when the block fails, or when gold tasks are left without a suggestion
        while others have one, since annotators could tell them apart.
        """
        was_running = self.pause()
        yield
        if self._gold_without > 0:
            raise LabelingError(
                f"{self._gold_without} gold tasks have no suggestion yet and would stand out,"
                " so the batch stays paused. Suggest an answer for all of unsuggested()."
            )
        if was_running:
            self.resume()

    def unsuggested(self, size: int = 500) -> Iterator[list[Row]]:
        """The tasks a model can still suggest an answer for, in lists of `size`.

        Each has `id`, `externalId` and `data`. Gold tasks are among them,
        unmarked: suggest an answer for them as for any other.
        """
        after: str | None = None
        while True:
            read = self._call("listUnsuggested", query={"after": after, "limit": size})
            if read["tasks"]:
                yield read["tasks"]
            after = read["next"]
            if after is None:
                return

    def suggest(self, suggestions: Rows, *, key: str | None = None) -> Suggested:
        """Hands in up to 1,000 suggested answers, all of them or none.

        Each is `{"id" or "externalId": ..., "answer": ...}`. Tasks somebody was
        given already are left alone and are in `skipped`. While the batch hands
        out tasks, its gold tasks all have to be among them; see `paused()`.
        """
        body = {"suggestions": [dict(one) for one in _rows.as_dicts(suggestions)]}
        read = self._call("handInSuggestions", json=body, key=key)
        self._gold_without = read["goldWithout"]
        return Suggested(read["written"], read["skipped"], read["goldWithout"])

    def results(
        self,
        *,
        unfinished: bool = False,
        emails: bool = False,
        instruction_versions: bool = False,
    ) -> Results:
        """As `Project.results`, of this batch."""
        project = Project(self._client, self.project_id)
        return _labels(project, self.id, unfinished, emails, instruction_versions)

    def export(
        self,
        target: str | os.PathLike[str],
        format: Format = "jsonl",
        *,
        unfinished: bool = False,
        emails: bool = False,
        instruction_versions: bool = False,
    ) -> Saved:
        """As `Project.export`, of this batch."""
        project = Project(self._client, self.project_id)
        return _save_labels(
            project, self.id, target, format, unfinished, emails, instruction_versions
        )


class BatchInfo(Batch):
    """A batch as it was when the portal was asked."""

    def __init__(self, client: Client, project_id: str, data: Mapping[str, Any]) -> None:
        super().__init__(client, project_id, data["id"])
        self.name: str = data["name"]
        self.priority: int = data["priority"]
        self.paused_at = _maybe_date(data["pausedAt"])
        self.format: str = data["format"]
        self.created_at = _date(data["createdAt"])
        self.tasks: int = data["tasks"]
        self.complete: int = data["complete"]
        self.adjudication: int = data["adjudication"]
        self.gold: int = data["gold"]
        self.qualification: int = data["qualification"]
        self.data = data
        """All the portal said, for what has no attribute yet."""

    def __repr__(self) -> str:
        return f"BatchInfo({self.id!r}, {self.name!r}, {self.complete}/{self.tasks} complete)"


@dataclass(frozen=True)
class Suggested:
    """What became of suggested answers."""

    written: int
    skipped: Sequence[Row]
    """Tasks somebody was given already, with `why`."""
    gold_without: int
    """Gold tasks of the batch that still have no suggestion."""


class Version:
    """A version of the dataset by its number. What is in it never changes."""

    def __init__(self, client: Client, project_id: str, number: int) -> None:
        self._client = client
        self.project_id = project_id
        self.number = number

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.number})"

    @property
    def _ids(self) -> dict[str, str | int]:
        return {"projectId": self.project_id, "number": self.number}

    def info(self) -> VersionInfo:
        """Its name, schema, parts and what was deleted since."""
        read = self._client._call("getVersion", self._ids)["version"]
        return VersionInfo(self._client, self.project_id, read)

    def results(
        self,
        part: Part | None = None,
        *,
        emails: bool = False,
        instruction_versions: bool = False,
    ) -> Results:
        """Its tasks with their answers, each with the part it is in as `split`."""
        query = self._query(part, emails, instruction_versions, split=True)
        return Results(self._client._transport, ROUTES["exportVersion"].at(**self._ids), query)

    def export(
        self,
        target: str | os.PathLike[str],
        format: Format = "jsonl",
        *,
        part: Part | None = None,
        emails: bool = False,
        instruction_versions: bool = False,
        split: bool = False,
    ) -> Saved:
        """Streams it to a file. The same call gives the same bytes every time."""
        query = self._query(part, emails, instruction_versions, split)
        path = ROUTES["exportVersion"].at(**self._ids)
        return save(self._client._transport, path, {**query, "format": format}, target)

    @staticmethod
    def _query(
        part: str | None, emails: bool, instruction_versions: bool, split: bool
    ) -> dict[str, str | None]:
        return {
            "part": part,
            "annotators": "email" if emails else None,
            "versions": "yes" if instruction_versions else None,
            "split": "yes" if split else None,
        }


class VersionInfo(Version):
    """A version of the dataset as it was when the portal was asked."""

    def __init__(self, client: Client, project_id: str, data: Mapping[str, Any]) -> None:
        super().__init__(client, project_id, data["number"])
        self.name: str = data["name"]
        self.note: str = data["note"]
        self.state: str = data["state"]
        """`READY`, or `MAKING` or `FAILED` without anything to download."""
        self.filter: str | None = data["filter"]
        self.tasks: int | None = data["tasks"]
        self.taken_at = _maybe_date(data["takenAt"])
        self.created_at = _date(data["createdAt"])
        self.created_by: str = data["createdBy"]
        self.data = data
        """All the portal said, for what has no attribute, such as `parts`."""

    def __repr__(self) -> str:
        return f"VersionInfo({self.number}, {self.name!r}, {self.state})"


def _label_query(
    batch: str | None, unfinished: bool, emails: bool, instruction_versions: bool
) -> dict[str, str | None]:
    return {
        "batch": batch,
        "scope": "all" if unfinished else None,
        "annotators": "email" if emails else None,
        "versions": "yes" if instruction_versions else None,
    }


def _labels(project: Project, batch: str | None, *asked: bool) -> Results:
    path = ROUTES["exportLabels"].at(projectId=project.id)
    return Results(project._client._transport, path, _label_query(batch, *asked))


def _save_labels(
    project: Project,
    batch: str | None,
    target: str | os.PathLike[str],
    format: str,
    *asked: bool,
) -> Saved:
    path = ROUTES["exportLabels"].at(projectId=project.id)
    query = {**_label_query(batch, *asked), "format": format}
    return save(project._client._transport, path, query, target)


def _date(text: str) -> datetime.datetime:
    # Python 3.10 does not know the Z
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def _maybe_date(text: str | None) -> datetime.datetime | None:
    return None if text is None else _date(text)


__all__ = [
    "Batch",
    "BatchInfo",
    "Client",
    "Duplicates",
    "Imported",
    "Progress",
    "Project",
    "ProjectInfo",
    "Suggested",
    "Version",
    "VersionInfo",
]
