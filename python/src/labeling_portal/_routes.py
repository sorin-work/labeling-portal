"""The calls of the API this package makes by itself.

The names, addresses and parameters are those of the OpenAPI description at
`/api/v1/openapi.json`. A test compares them with what the app serves.
"""

from __future__ import annotations

from typing import NamedTuple
from urllib.parse import quote


class Route(NamedTuple):
    method: str
    path: str
    query: tuple[str, ...] = ()

    def at(self, **params: str | int) -> str:
        """The address with its ids filled in."""
        quoted = {name: quote(checked_id(str(value)), safe="") for name, value in params.items()}
        return self.path.format(**quoted)


def checked_id(value: str) -> str:
    # these would be another address, or all batches in place of one
    if value.strip() in ("", ".", ".."):
        raise ValueError(f"{value!r} is not an id.")
    return value


_PROJECT = "/projects/{projectId}"
_BATCH = _PROJECT + "/batches/{batchId}"
_VERSION = _PROJECT + "/versions/{number}"

ROUTES = {
    "listProjects": Route("GET", "/projects"),
    "createProject": Route("POST", "/projects"),
    "getProject": Route("GET", _PROJECT),
    "setStatus": Route("PUT", _PROJECT + "/status"),
    "listBatches": Route("GET", _PROJECT + "/batches"),
    "importBatch": Route(
        "POST",
        _PROJECT + "/batches",
        ("name", "filename", "qualification", "team", "tag", "duplicates"),
    ),
    "getBatch": Route("GET", _BATCH),
    "changeBatch": Route("PATCH", _BATCH),
    "listUnsuggested": Route("GET", _BATCH + "/unsuggested", ("after", "limit")),
    "handInSuggestions": Route("POST", _BATCH + "/suggestions"),
    "setGold": Route("POST", _PROJECT + "/gold"),
    "exportLabels": Route(
        "GET", _PROJECT + "/export", ("format", "scope", "batch", "annotators", "versions")
    ),
    "listVersions": Route("GET", _PROJECT + "/versions"),
    "getVersion": Route("GET", _VERSION),
    "exportVersion": Route(
        "GET", _VERSION + "/export", ("format", "part", "annotators", "versions", "split")
    ),
}
