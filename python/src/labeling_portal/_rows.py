"""Rows of Python, or of a data frame, as the JSON Lines an import reads."""

from __future__ import annotations

import datetime
import json
import sys
from collections.abc import Iterable, Iterator, Mapping
from typing import TYPE_CHECKING, Any, Union

if TYPE_CHECKING:
    import pandas

Row = dict[str, Any]
Rows = Union[Iterable[Mapping[str, Any]], "pandas.DataFrame"]

# the limits of an import, as in docs/import-export.md
MAX_ROWS = 5000
MAX_BYTES = 5 * 1024 * 1024


def is_frame(value: object) -> bool:
    """Whether it is a data frame, without importing pandas: whoever has one did."""
    pandas = sys.modules.get("pandas")
    return pandas is not None and isinstance(value, pandas.DataFrame)


def as_dicts(rows: Rows) -> Iterator[Mapping[str, Any]]:
    """The rows one by one. A cell of a frame without a value is left out of its row."""
    if not is_frame(rows):
        yield from rows  # type: ignore[misc]
        return
    import pandas

    frame: pandas.DataFrame = rows  # type: ignore[assignment]
    names = [str(name) for name in frame.columns]
    twice = sorted({name for name in names if names.count(name) > 1})
    if twice:
        raise ValueError(f"The data frame has more than one column {twice[0]!r}.")
    for values in frame.itertuples(index=False, name=None):
        yield {
            name: value
            for name, value in zip(names, values, strict=True)
            if not (pandas.api.types.is_scalar(value) and pandas.isna(value))
        }


def _plain(value: object) -> object:
    """What json does not know: dates, and the numbers and arrays of numpy."""
    if isinstance(value, (datetime.date, datetime.time)):
        return value.isoformat()
    for name in ("tolist", "item"):
        convert = getattr(value, name, None)
        if callable(convert):
            return convert()
    raise TypeError(f"a {type(value).__name__} cannot be sent")


def to_json(value: object) -> bytes:
    # NaN and Infinity are not JSON, and the portal would refuse the body
    text = json.dumps(
        value, default=_plain, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    )
    return text.encode("utf-8")


def lines(rows: Rows) -> Iterator[bytes]:
    for number, row in enumerate(as_dicts(rows), 1):
        if not isinstance(row, Mapping):
            raise TypeError(f"Row {number} is a {type(row).__name__} and not a dict.")
        try:
            yield to_json(dict(row)) + b"\n"
        except (TypeError, ValueError) as error:
            raise ValueError(f"Row {number} cannot be sent: {error}") from error


def encode(rows: Rows) -> bytes:
    """The rows as one file. Line 7 of it is row 7."""
    made = bytearray()
    count = 0
    for line in lines(rows):
        count += 1
        made += line
        if count > MAX_ROWS or len(made) > MAX_BYTES:
            raise ValueError(
                f"One import takes at most {MAX_ROWS:,} rows and 5 MB."
                " Import the parts split_rows() makes of them."
            )
    if count == 0:
        raise ValueError("There are no rows to import.")
    return bytes(made)


def split_rows(
    rows: Rows, *, max_rows: int = MAX_ROWS, max_bytes: int = MAX_BYTES
) -> Iterator[list[Row]]:
    """Parts that are small enough for one import each, in order.

    The same rows give the same parts. Give every import a `key` of its own,
    such as `march-1`, and a script that stopped half way can be run again.
    """
    if max_rows < 1 or max_bytes < 1:
        raise ValueError("A part has at least one row.")
    part: list[Row] = []
    size = 0
    for row, line in _with_lines(rows):
        if part and (len(part) >= max_rows or size + len(line) > max_bytes):
            yield part
            part, size = [], 0
        part.append(row)
        size += len(line)
    if part:
        yield part


def _with_lines(rows: Rows) -> Iterator[tuple[Row, bytes]]:
    for number, row in enumerate(as_dicts(rows), 1):
        try:
            yield dict(row), to_json(dict(row)) + b"\n"
        except (TypeError, ValueError) as error:
            raise ValueError(f"Row {number} cannot be sent: {error}") from error
