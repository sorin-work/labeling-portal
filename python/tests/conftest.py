"""The tests talk to the app itself: `npm run test:python` starts it and passes
its address and tokens. See docs/python.md.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from proxy import Proxy

from labeling_portal import Client, ProjectInfo

ROOT = Path(__file__).parents[2]

SCHEMA = {
    "kind": "text_classification",
    "textField": "text",
    "labels": ["positive", "negative"],
    "multiple": False,
}


def pytest_configure() -> None:
    if "LABELING_TEST_ADDRESS" not in os.environ:
        pytest.exit("Run these with `npm run test:python`: they need the app.", returncode=2)


@pytest.fixture(autouse=True)
def _no_access_from_outside(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """No test finds the portal or the token of whoever runs it."""
    for name in ("LABELING_URL", "LABELING_TOKEN", "LABELING_ALLOW_HTTP"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("LABELING_CONFIG", str(tmp_path / "no-config"))


@pytest.fixture(scope="session")
def address() -> str:
    return os.environ["LABELING_TEST_ADDRESS"]


@pytest.fixture(scope="session")
def tokens() -> dict[str, list[str]]:
    made: dict[str, list[str]] = json.loads(os.environ["LABELING_TEST_TOKENS"])
    return made


@pytest.fixture
def token(tokens: dict[str, list[str]]) -> str:
    """A token nobody has used, so that no test meets the limit of another."""
    return tokens["all"].pop()


@pytest.fixture
def client(address: str, token: str) -> Client:
    return Client(address, token)


@pytest.fixture
def project(client: Client) -> ProjectInfo:
    """An active project without tasks."""
    made = client.create_project("Python tests", SCHEMA)
    assert made.set_status("ACTIVE")
    return made


@pytest.fixture
def demo(client: Client) -> ProjectInfo:
    """The project of the demo data with finished work and two versions."""
    return next(p for p in client.projects() if p.name == "Product review sentiment")


@pytest.fixture
def finish() -> Callable[..., None]:
    """Completes the tasks of batches, as people would."""

    def run(*batch_ids: str) -> None:
        subprocess.run(
            ["npx", "tsx", "tests/python/finish-batch.ts", *batch_ids], cwd=ROOT, check=True
        )

    return run


@pytest.fixture
def waits(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The waits between tries, which then take no time."""
    waited: list[float] = []
    monkeypatch.setattr("time.sleep", waited.append)
    return waited


@pytest.fixture
def proxy(address: str) -> Iterator[Proxy]:
    with Proxy(address) as running:
        yield running
