"""A client for the JSON API of a labeling portal.

    from labeling_portal import Client

    client = Client("https://labels.example.com", token)
    project = client.project("cmx1")
    imported = project.import_rows([{"id": "a", "text": "Works well"}], name="March")

See docs/python.md in the repository of the portal.
"""

from ._http import Reply
from ._results import Results, Saved
from ._rows import split_rows
from ._version import __version__
from .client import (
    Batch,
    BatchInfo,
    Client,
    Duplicates,
    Imported,
    Progress,
    Project,
    ProjectInfo,
    Suggested,
    Version,
    VersionInfo,
)
from .errors import (
    ApiError,
    ConfigError,
    ConnectionFailed,
    LabelingError,
    NotFinished,
    Problem,
)

__all__ = [
    "ApiError",
    "Batch",
    "BatchInfo",
    "Client",
    "ConfigError",
    "ConnectionFailed",
    "Duplicates",
    "Imported",
    "LabelingError",
    "NotFinished",
    "Problem",
    "Progress",
    "Project",
    "ProjectInfo",
    "Reply",
    "Results",
    "Saved",
    "Suggested",
    "Version",
    "VersionInfo",
    "__version__",
    "split_rows",
]
