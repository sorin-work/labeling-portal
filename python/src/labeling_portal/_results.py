"""The results of a project, a batch or a version of the dataset."""

from __future__ import annotations

import json
import os
import secrets
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass
from email.message import Message
from itertools import islice
from pathlib import Path
from typing import IO, TYPE_CHECKING, Any

from ._http import Query, Transport
from ._rows import Row
from .errors import LabelingError

if TYPE_CHECKING:
    import pandas

# kept in memory up to this; larger ones go through a file without a name
IN_MEMORY = 16 * 1024 * 1024

COLUMNS = (
    "task_id",
    "external_id",
    "batch",
    "status",
    "consensus",
    "agreement",
    "annotations",
    "consensus_source",
    "suggestion",
)


class Results:
    """Finished tasks with their answers.

    Go through it for one dict per task, as a line of the JSON Lines export has
    it, or take `pages()`, `frame()` or `frames()`. Each time it is gone through
    the portal is asked again, and that is recorded there as a download.

    The whole download has arrived before the first task comes out. A
    connection that breaks is tried again and never looks like the end.
    """

    def __init__(self, transport: Transport, path: str, query: Query) -> None:
        self._transport = transport
        self._path = path
        self._query = {**query, "format": "jsonl"}

    def __iter__(self) -> Iterator[Row]:
        with tempfile.SpooledTemporaryFile(max_size=IN_MEMORY) as file:
            self._transport.download(self._path, self._query, file)
            file.seek(0)
            for line in file:
                try:
                    yield json.loads(line)
                except ValueError:
                    raise LabelingError(
                        "The answer is not JSON Lines. Does the address lead to the portal?"
                    ) from None

    def pages(self, size: int = 1000) -> Iterator[list[Row]]:
        """The tasks in lists of `size`."""
        if size < 1:
            raise ValueError("A page has at least one task.")
        rows = iter(self)
        while page := list(islice(rows, size)):
            yield page

    def frame(self) -> pandas.DataFrame:
        """All tasks as a data frame, one row each.

        The columns are the fields of the export. The fields a task was imported
        with are columns too: `text` is `data.text`.
        """
        _pandas()
        return _frame(list(self))

    def frames(self, size: int = 1000) -> Iterator[pandas.DataFrame]:
        """The same in data frames of `size` tasks, for more than fits in memory."""
        _pandas()
        for number, page in enumerate(self.pages(size)):
            yield _frame(page, first=number * size)


def _pandas() -> None:
    """Says that it is missing before anything is downloaded for it."""
    try:
        import pandas  # noqa: F401
    except ImportError:
        raise LabelingError("Data frames need pandas: pip install pandas") from None


def _frame(rows: list[Row], first: int = 0) -> pandas.DataFrame:
    import pandas

    flat: list[dict[str, Any]] = []
    for row in rows:
        data = row.get("data") or {}
        flat.append(
            {
                **{name: value for name, value in row.items() if name != "data"},
                **{f"data.{name}": value for name, value in data.items()},
            }
        )
    index = pandas.RangeIndex(first, first + len(rows))
    if not flat:
        return pandas.DataFrame(columns=list(COLUMNS), index=index)
    return pandas.DataFrame(flat, index=index)


@dataclass(frozen=True)
class Saved:
    """A file that was downloaded."""

    path: Path
    size: int
    """In bytes."""
    missing_tasks: int
    """Tasks of a version that were deleted since and are not in the file."""


def missing_tasks(headers: Message) -> int:
    text = headers.get("X-Missing-Tasks", "0")
    return int(text) if text.isdigit() else 0


def save(transport: Transport, path: str, query: Query, target: str | os.PathLike[str]) -> Saved:
    """Streams an export to disk.

    It is written beside its place and moved there when it is whole, so a file
    from before stays as it was until then, and there is never half a file.
    """
    place = Path(os.path.realpath(target))
    if place.exists() and not place.is_file():
        raise ValueError(f"{target} is not a file.")
    if not place.parent.is_dir():
        raise FileNotFoundError(f"There is no folder {place.parent}.")
    beside = place.with_name(f".{place.name}.{secrets.token_hex(4)}.part")
    try:
        file: IO[bytes]
        with open(beside, "xb") as file:
            headers = transport.download(path, query, file)
            size = file.tell()
        os.replace(beside, place)
    finally:
        beside.unlink(missing_ok=True)
    return Saved(Path(target), size, missing_tasks(headers))
