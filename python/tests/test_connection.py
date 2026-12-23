"""Connections that break, refusals, and what never gets out."""

from __future__ import annotations

import email.utils
import socket
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from proxy import Proxy

from labeling_portal import ApiError, Client, ConfigError, ConnectionFailed, LabelingError
from labeling_portal import ProjectInfo as Info
from labeling_portal._http import _seconds

ROWS = [{"text": "one"}, {"text": "two"}]


@pytest.mark.parametrize("fate", ["lost", "unanswered", "cut", "reset", "busy", "page"])
def test_a_broken_upload_is_imported_once(
    proxy: Proxy, token: str, project: Info, waits: list[float], fate: str
) -> None:
    there = Client(proxy.address, token).project(project.id)
    proxy.plan = [fate, fate]
    done = there.import_rows(ROWS, name="Once")
    assert done.tasks == 2
    # the app had done it already whenever it had got the request
    assert done.repeated == (fate in ("unanswered", "cut", "reset"))
    assert [batch.tasks for batch in project.batches()] == [2]

    tries = [seen for seen in proxy.seen if seen.method == "POST"]
    assert len(tries) == 3
    assert len({seen.headers["idempotency-key"] for seen in tries}) == 1
    assert len({(seen.path, seen.body) for seen in tries}) == 1
    assert len(waits) == 2
    if fate == "busy":
        assert min(waits) >= 7


def test_every_call_has_a_key_of_its_own(proxy: Proxy, token: str, project: Info) -> None:
    there = Client(proxy.address, token).project(project.id)
    assert there.import_rows(ROWS, name="A").tasks == 2
    assert there.import_rows(ROWS, name="B").tasks == 2
    assert len({seen.headers["idempotency-key"] for seen in proxy.seen}) == 2
    assert len(project.batches()) == 2


def test_the_key_of_a_lost_import_is_there_to_try_again(
    proxy: Proxy, token: str, project: Info, waits: list[float]
) -> None:
    there = Client(proxy.address, token, retries=1).project(project.id)
    proxy.plan = ["unanswered", "unanswered"]
    with pytest.raises(ConnectionFailed, match="after 2 tries") as caught:
        there.import_rows(ROWS, name="Once")
    key = caught.value.key
    assert key
    assert key in str(caught.value)
    again = there.import_rows(ROWS, name="Once", key=key)
    assert again.repeated
    assert len(project.batches()) == 1
    with pytest.raises(ApiError) as other:
        there.import_rows([{"text": "other"}], name="Once", key=key)
    assert other.value.status == 422


def test_other_writes_are_done_once_too(
    proxy: Proxy, token: str, waits: list[float], client: Client
) -> None:
    before = len(client.projects())
    proxy.plan = ["unanswered"]
    schema = {"kind": "text_classification", "textField": "t", "labels": ["a", "b"]}
    made = Client(proxy.address, token).create_project("Made once", schema, overlap=2)
    assert made.overlap == 2
    assert len(client.projects()) == before + 1


@pytest.mark.parametrize("fate", ["lost", "cut", "reset", "busy", "page"])
def test_a_download_starts_again(
    proxy: Proxy, token: str, demo: Info, waits: list[float], tmp_path: Path, fate: str
) -> None:
    whole = tmp_path / "whole.jsonl"
    demo.export(whole)
    there = Client(proxy.address, token).project(demo.id)
    proxy.plan = [fate]
    assert list(there.results()) == list(demo.results())
    assert len(waits) == 1
    proxy.plan = [fate]
    saved = there.export(tmp_path / "again.jsonl")
    assert saved.path.read_bytes() == whole.read_bytes()
    assert saved.size == whole.stat().st_size


def test_a_download_that_fails_leaves_the_old_file(
    proxy: Proxy, token: str, demo: Info, waits: list[float], tmp_path: Path
) -> None:
    file = tmp_path / "labels.jsonl"
    file.write_text("from yesterday")
    proxy.plan = ["cut"] * 3
    with pytest.raises(ConnectionFailed, match="ended too early") as caught:
        Client(proxy.address, token, retries=2).project(demo.id).export(file)
    # nothing was changed by it, so there is nothing to try again with a key
    assert caught.value.key is None
    assert file.read_text() == "from yesterday"
    assert list(tmp_path.glob(".*")) == []


def test_a_refusal_is_not_tried_again(proxy: Proxy, token: str, waits: list[float]) -> None:
    there = Client(proxy.address, token)
    with pytest.raises(ApiError, match="Project not found") as caught:
        there.project("nobody").info()
    assert caught.value.status == 404
    assert len(proxy.seen) == 1
    assert waits == []


def test_a_gateway_that_never_recovers(proxy: Proxy, token: str, waits: list[float]) -> None:
    proxy.plan = ["page"] * 4
    with pytest.raises(ApiError, match="Bad Gateway") as caught:
        Client(proxy.address, token, retries=3).projects()
    assert caught.value.status == 502
    assert len(proxy.seen) == 4
    assert waits == sorted(waits)


def test_a_write_a_gateway_lost_has_its_key(
    proxy: Proxy, token: str, project: Info, waits: list[float]
) -> None:
    there = Client(proxy.address, token, retries=1).project(project.id)
    # the first try is done and nobody hears of it; then nothing gets through
    proxy.plan = ["unanswered", "page"]
    with pytest.raises(ApiError, match="not known whether") as caught:
        there.import_rows(ROWS, name="Once")
    assert caught.value.status == 502
    assert there.import_rows(ROWS, name="Once", key=caught.value.key).repeated
    # a refusal is an answer
    with pytest.raises(ApiError) as caught:
        there.import_rows([{"no": "text"}], name="Once")
    assert caught.value.key is None


def test_too_many_requests(address: str, token: str, waits: list[float]) -> None:
    hasty = Client(address, token, retries=0)
    # side by side, so that a slow machine gets there within the minute too
    with ThreadPoolExecutor(8) as pool:
        asked = [pool.submit(hasty.projects) for _ in range(130)]
    refused = [error for one in asked if (error := one.exception()) is not None]
    assert len(refused) == 10
    with pytest.raises(ApiError) as caught:
        hasty.projects()
    assert caught.value.status == 429
    assert caught.value.retry_after
    patient = Client(address, token, retries=1)
    with pytest.raises(ApiError):
        patient.projects()
    # without Retry-After the first wait is at most three quarters of a second
    [wait] = waits
    assert wait >= 1


def test_a_server_that_is_not_there(token: str, waits: list[float]) -> None:
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        port = taken.getsockname()[1]
    with pytest.raises(ConnectionFailed, match="after 6 tries"):
        Client(f"http://127.0.0.1:{port}", token).projects()
    assert len(waits) == 5


def test_a_name_nobody_has_is_said_at_once(token: str, waits: list[float]) -> None:
    with pytest.raises(ConnectionFailed) as caught:
        Client("https://labels.invalid", token).projects()
    assert "labels.invalid" in str(caught.value)


def test_a_page_is_not_an_answer(proxy: Proxy, token: str) -> None:
    # a prefix that leads to the pages of the app instead of its API
    with pytest.raises((ApiError, LabelingError)):
        Client(f"{proxy.address}/nowhere", token).projects()


def test_a_redirect_does_not_take_the_token_along(address: str, token: str) -> None:
    client = Client(address, token)
    # a page sends whoever is not signed in to /login
    with pytest.raises(ApiError, match="leads on to") as caught:
        client._transport._once(
            "GET",
            f"{address}/projects",
            {"Authorization": f"Bearer {token}"},
            None,
            lambda _status, _stream: None,
        )
    assert caught.value.status == 302


def test_the_token_is_in_no_text(proxy: Proxy, token: str, waits: list[float]) -> None:
    client = Client(proxy.address, token, retries=0)
    assert token not in repr(client)
    said = ""
    for fate in ("lost", "page", "works"):
        proxy.plan = [fate]
        try:
            client.project("nobody").info()
        except LabelingError as error:
            said += "".join(traceback.format_exception(error))
    assert said.count("Traceback") >= 3
    assert token not in said
    with pytest.raises(ConfigError) as caught:
        Client(proxy.address, f"{token}\nX-Other: 1")
    assert token not in str(caught.value)


@pytest.mark.parametrize(
    ("address", "kept"),
    [
        ("https://labels.example.com", "https://labels.example.com"),
        (" https://labels.example.com/ ", "https://labels.example.com"),
        ("https://example.com/labels/api/v1/", "https://example.com/labels"),
        ("http://localhost:3000", "http://localhost:3000"),
        ("http://[::1]:3000", "http://[::1]:3000"),
    ],
)
def test_addresses(address: str, kept: str) -> None:
    assert Client(address, "lp_x").address == kept


@pytest.mark.parametrize(
    "address",
    [
        "",
        "labels.example.com",
        "ftp://labels.example.com",
        "file:///etc/passwd",
        "https://",
        "https://user:secret@labels.example.com",
        "https://labels.example.com?x=1",
        "https://labels.example.com:port",
        "http://labels.example.com",
        "http://localhost.example.com",
    ],
)
def test_addresses_that_are_refused(address: str) -> None:
    with pytest.raises(ConfigError) as caught:
        Client(address, "lp_x")
    assert "secret" not in str(caught.value)


def test_plain_http_has_to_be_allowed() -> None:
    allowed = Client("http://labels.internal", "lp_x", allow_http=True)
    assert allowed.address == "http://labels.internal"


def test_keys_that_cannot_be_sent(project: Info) -> None:
    for bad in ("", " ", "a\nb", "ü", "x" * 201):
        with pytest.raises(ValueError, match="plain characters"):
            project.set_status("PAUSED", key=bad)


def test_retry_after_as_a_date() -> None:
    soon = _seconds(email.utils.formatdate(time.time() + 90, usegmt=True))
    assert soon is not None
    assert 80 < soon < 95
    assert _seconds("5") == 5
    assert _seconds("soon") is None
    assert _seconds(None) is None
