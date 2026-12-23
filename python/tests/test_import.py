from __future__ import annotations

import datetime
from collections.abc import Callable
from pathlib import Path

import numpy
import pandas
import pytest

from labeling_portal import (
    ApiError,
    Client,
    NotFinished,
    Progress,
    ProjectInfo,
    split_rows,
)


def test_projects_are_made_listed_and_read(client: Client, project: ProjectInfo) -> None:
    listed = {p.id: p for p in client.projects()}
    assert listed[project.id].name == "Python tests"
    assert listed[project.id].status == "ACTIVE"
    info = client.project(project.id).info()
    assert info.schema == project.schema
    assert info.progress is not None
    assert info.progress["tasks"] == 0
    assert info.created_at.tzinfo is not None
    assert not info.set_status("ACTIVE")


def test_rows(project: ProjectInfo) -> None:
    rows = ({"id": n, "text": f"text {n} – ü\u2028"} for n in range(3))
    done = project.import_rows(rows, name="March & April")
    assert (done.name, done.tasks, done.repeated) == ("March & April", 3, False)
    assert done.duplicates is not None
    assert done.duplicates.rows == 3
    assert done.batch is not None
    tasks = list(done.batch.results(unfinished=True))
    assert [task["external_id"] for task in tasks] == ["0", "1", "2"]
    assert tasks[2]["data"]["text"] == "text 2 – ü\u2028"
    assert list(done.batch.results()) == []


def test_a_data_frame(project: ProjectInfo) -> None:
    frame = pandas.DataFrame(
        {
            "id": numpy.array([7, 8], dtype="int64"),
            "text": ["one", "two"],
            "score": [0.1, float("nan")],
            "seen": [pandas.Timestamp("2026-03-01T09:00:00Z"), pandas.NaT],
            "vector": [numpy.array([1.5, 2.0]), None],
            "tags": [["a", "b"], []],
            "_gold": [None, "positive"],
        }
    )
    done = project.import_rows(frame, name="Frame")
    assert done.batch is not None
    [task] = done.batch.results(unfinished=True)
    assert task["data"] == {
        "id": 7,
        "text": "one",
        "score": 0.1,
        "seen": "2026-03-01T09:00:00+00:00",
        "vector": [1.5, 2.0],
        "tags": ["a", "b"],
    }
    [batch] = project.batches()
    assert (batch.tasks, batch.gold) == (1, 1)


def test_a_file(project: ProjectInfo, tmp_path: Path) -> None:
    file = tmp_path / "april.csv"
    file.write_text("id;text\n1;good\n2;bad\n", encoding="utf-8")
    done = project.import_file(file)
    assert (done.name, done.tasks) == ("april", 2)
    assert project.batches()[0].format == "CSV"


def test_a_refusal_names_the_lines(project: ProjectInfo) -> None:
    rows = [{"text": "fine"}, {"other": "no text"}, {"text": ""}]
    with pytest.raises(ApiError) as caught:
        project.import_rows(rows, name="Broken")
    error = caught.value
    assert error.status == 400
    assert [problem.where for problem in error.problems] == ["line 2", "line 3"]
    assert "line 2: " in str(error)
    assert project.batches() == []

    with pytest.raises(ApiError) as caught:
        project.import_rows([{"nothing": n} for n in range(25)], name="Broken")
    assert len(caught.value.problems) == 20
    assert caught.value.more == 5
    assert str(caught.value).endswith("and 5 more")


def test_rows_that_cannot_be_json_are_named_before_anything_is_sent(project: ProjectInfo) -> None:
    for bad in (float("nan"), object(), "\ud800"):
        with pytest.raises(ValueError, match="Row 2 cannot be sent"):
            project.import_rows([{"text": "a"}, {"text": bad}], name="x")
    with pytest.raises(TypeError, match="Row 1 is a str"):
        project.import_rows({"text": "a"}, name="x")  # type: ignore[dict-item]
    with pytest.raises(ValueError, match="no rows"):
        project.import_rows([], name="x")
    twice = pandas.DataFrame([["a", "b"]], columns=["text", "text"])
    with pytest.raises(ValueError, match="more than one column 'text'"):
        project.import_rows(twice, name="x")
    with pytest.raises(TypeError, match="lists of names"):
        project.import_rows([{"text": "a"}], name="x", teams="Night")


def test_more_than_fits_goes_in_parts(project: ProjectInfo) -> None:
    rows = [{"id": n, "text": f"row {n}"} for n in range(5001)]
    with pytest.raises(ValueError, match="split_rows"):
        project.import_rows(rows, name="All")
    # the limit is the portal's, and not only this package's
    with pytest.raises(ApiError, match=r"5,?000"):
        project.import_bytes(b'{"text":"x"}\n' * 5001, filename="x.jsonl")
    for _again in range(2):
        for number, part in enumerate(split_rows(rows), 1):
            done = project.import_rows(part, name=f"Part {number}", key=f"part-{number}")
            assert done.repeated == (_again == 1)
    assert sorted(batch.tasks for batch in project.batches()) == [1, 5000]


def test_parts_by_size_and_of_a_frame() -> None:
    rows = [{"text": "x" * 30}] * 5
    assert [len(part) for part in split_rows(rows, max_bytes=100)] == [2, 2, 1]
    assert [len(part) for part in split_rows(pandas.DataFrame(rows), max_rows=3)] == [3, 2]
    assert list(split_rows([])) == []
    # one that is too large for any part is refused by the import, not lost here
    assert [len(part) for part in split_rows(rows, max_bytes=1)] == [1] * 5


def test_a_file_that_is_too_large_is_not_sent(project: ProjectInfo, tmp_path: Path) -> None:
    file = tmp_path / "large.csv"
    file.write_bytes(b"text\n" + b"x" * 5 * 1024 * 1024)
    with pytest.raises(ValueError, match="larger than 5 MB"):
        project.import_file(file)


def test_duplicates(project: ProjectInfo) -> None:
    rows = [{"text": "one"}, {"text": "two"}]
    project.import_rows(rows, name="First")
    with pytest.raises(ApiError) as caught:
        project.import_rows(rows, name="Second", duplicates="stop")
    assert caught.value.status == 409
    assert caught.value.body["duplicates"]["inProject"] == 2
    skipped = project.import_rows([*rows, {"text": "three"}], name="Third", duplicates="skip")
    assert skipped.tasks == 1
    assert skipped.duplicates is not None
    assert (skipped.duplicates.in_project, skipped.duplicates.left_out) == (2, 2)
    nothing = project.import_rows(rows, name="Fourth", duplicates="skip")
    assert (nothing.batch, nothing.tasks) == (None, 0)


def test_who_a_batch_is_for(project: ProjectInfo) -> None:
    with pytest.raises(ApiError, match="Nobody knows"):
        project.import_rows([{"text": "a"}], name="x", teams=["Nobody knows"])
    done = project.import_rows([{"text": "a"}], name="x", tags=["german", "legal"])
    assert done.tasks == 1


def test_waiting_for_a_batch(
    project: ProjectInfo, finish: Callable[..., None], monkeypatch: pytest.MonkeyPatch
) -> None:
    batch = project.import_rows([{"text": "a"}, {"text": "b"}], name="Short").batch
    assert batch is not None
    with pytest.raises(NotFinished, match="0 of 2 tasks"):
        batch.wait(timeout=0)
    slept: list[float] = []

    def sleep(seconds: float) -> None:
        slept.append(seconds)
        finish(batch.id)

    monkeypatch.setattr("time.sleep", sleep)
    seen: list[Progress] = []
    done = batch.wait(every=45, on_progress=seen.append)
    assert slept == [45]
    assert [now.complete for now in seen] == [0, 2]
    assert done == Progress("Short", 2, 2, 0)
    assert done.done
    with pytest.raises(ValueError, match="once a second"):
        batch.wait(every=0)


def test_importing_and_waiting_needs_no_right_to_manage(
    address: str, tokens: dict[str, list[str]], project: ProjectInfo
) -> None:
    done = (
        Client(address, tokens["import"].pop())
        .project(project.id)
        .import_rows([{"text": "a"}], name="By import")
    )
    assert done.batch is not None
    reader = Client(address, tokens["read"].pop()).project(project.id)
    assert reader.batch(done.batch.id).progress().tasks == 1
    with pytest.raises(ApiError, match="needs the scope") as caught:
        reader.batches()
    assert caught.value.status == 403


def test_dates_of_the_portal_know_their_zone(project: ProjectInfo) -> None:
    project.import_rows([{"text": "a"}], name="Now")
    [batch] = project.batches()
    assert batch.created_at.utcoffset() == datetime.timedelta(0)
    assert batch.paused_at is None
