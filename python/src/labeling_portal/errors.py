"""What can go wrong, as exceptions. All of them are a `LabelingError`."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


class LabelingError(Exception):
    """The base of everything this package raises about the portal."""


class ConfigError(LabelingError):
    """No address or token, or one that cannot be used."""


def _unknown(key: str) -> str:
    return (
        " It is not known whether the request arrived."
        f" Send the same again with the key {key} and it is done once."
    )


class ConnectionFailed(LabelingError):
    """No answer, after all the tries.

    For a write nobody knows whether it arrived. `key` is the Idempotency-Key
    it was sent with: the same call with this `key` is done once.
    """

    def __init__(self, reason: str, key: str | None = None) -> None:
        super().__init__(reason + (_unknown(key) if key is not None else ""))
        self.key = key


class NotFinished(LabelingError):
    """A batch was not complete in the time that was given."""


@dataclass(frozen=True)
class Problem:
    """One thing that is wrong with what was sent."""

    where: str
    """`line 7` of a file, `item 3` of a JSON array, or a path such as `answers.3.answer`."""
    message: str

    def __str__(self) -> str:
        return f"{self.where}: {self.message}" if self.where else self.message


class ApiError(LabelingError):
    """The portal refused the request. `str()` of it has the reason and the lines that failed."""

    def __init__(
        self,
        status: int,
        message: str,
        *,
        body: Mapping[str, Any] | None = None,
        retry_after: float | None = None,
        key: str | None = None,
    ) -> None:
        self.status = status
        self.message = message
        self.body: Mapping[str, Any] = body or {}
        """The whole answer, for what has no attribute of its own."""
        self.retry_after = retry_after
        """Seconds the portal asked to wait, with a 429 or 503."""
        self.key = key
        """For a write that may have been done, as with `ConnectionFailed`."""
        self.problems = _problems(self.body)
        """At most the first twenty."""
        more = self.body.get("more")
        self.more: int = more if isinstance(more, int) else 0
        """How many there are beyond `problems`."""
        super().__init__(self._text())

    def _text(self) -> str:
        lines = [f"{self.message} ({self.status})"]
        if self.key is not None:
            lines[0] += _unknown(self.key)
        only = self.problems[0] if len(self.problems) == 1 and self.more == 0 else None
        if only is None or only.message not in self.message:
            lines += [f"  {problem}" for problem in self.problems]
        if self.more > 0:
            lines.append(f"  and {self.more} more")
        return "\n".join(lines)


def _problems(body: Mapping[str, Any]) -> tuple[Problem, ...]:
    errors = body.get("errors")
    if not isinstance(errors, list):
        return ()
    unit = body.get("unit", "line")
    found = []
    for error in errors:
        if not isinstance(error, dict):
            continue
        # line 0 is the file as a whole
        line = error.get("line")
        where = f"{unit} {line}" if line else str(error.get("path", ""))
        found.append(Problem(where, str(error.get("message", ""))))
    return tuple(found)
