from __future__ import annotations

import csv
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pandas
import pytest

from labeling_portal import ApiError, Client, ProjectInfo


def test_rows_pages_and_frames_say_the_same(demo: ProjectInfo) -> None:
    rows = list(demo.results())
    assert len(rows) > 5
    assert {row["status"] for row in rows} == {"complete"}
    pages = list(demo.results().pages(4))
    assert [len(page) for page in pages[:-1]] == [4] * (len(pages) - 1)
    assert [row for page in pages for row in page] == rows

    frame = demo.results().frame()
    assert list(frame["task_id"]) == [row["task_id"] for row in rows]
    assert list(frame["data.text"]) == [row["data"]["text"] for row in rows]
    assert frame["consensus"][0] == rows[0]["consensus"]
    parts = list(demo.results().frames(4))
    assert [len(part) for part in parts] == [len(page) for page in pages]
    joined = pandas.concat(parts)
    assert list(joined.index) == list(range(len(rows)))
    assert list(joined["task_id"]) == list(frame["task_id"])


def test_what_is_asked_for_is_in_them(demo: ProjectInfo) -> None:
    assert len(list(demo.results(unfinished=True))) > len(list(demo.results()))
    annotation = next(iter(demo.results()))["annotations"][0]
    assert annotation["annotator"].startswith("ann_")
    assert "claimed_under_version" not in annotation
    full = next(iter(demo.results(emails=True, instruction_versions=True)))["annotations"][0]
    assert "@" in full["annotator"]
    assert "claimed_under_version" in full


def test_a_project_without_results(project: ProjectInfo) -> None:
    assert list(project.results()) == []
    assert list(project.results().pages()) == []
    frame = project.results().frame()
    assert len(frame) == 0
    assert "consensus" in frame.columns


def test_files(client: Client, demo: ProjectInfo, tmp_path: Path) -> None:
    saved = demo.export(tmp_path / "labels.csv", "csv")
    with open(saved.path, encoding="utf-8", newline="") as file:
        assert "consensus" in {row["annotator"] for row in csv.DictReader(file)}
    boxes = next(p for p in client.projects() if p.name == "Street scene objects")
    yolo = boxes.export(tmp_path / "labels.zip", "yolo", unfinished=True)
    assert "classes.txt" in zipfile.ZipFile(yolo.path).namelist()
    assert {file.name for file in tmp_path.iterdir()} == {"labels.csv", "labels.zip"}
    with pytest.raises(ApiError, match="YOLO"):
        demo.export(tmp_path / "labels.yolo", "yolo")
    with pytest.raises(ValueError, match="is not a file"):
        demo.export(tmp_path)
    with pytest.raises(FileNotFoundError, match="There is no folder"):
        demo.export(tmp_path / "missing" / "labels.jsonl")
    assert not (tmp_path / "labels.yolo").exists()


def test_a_link_stays_a_link(demo: ProjectInfo, tmp_path: Path) -> None:
    file = tmp_path / "2026-03.jsonl"
    file.touch()
    (tmp_path / "latest.jsonl").symlink_to(file)
    demo.export(tmp_path / "latest.jsonl")
    assert (tmp_path / "latest.jsonl").is_symlink()
    assert file.stat().st_size > 0


def test_versions(demo: ProjectInfo, tmp_path: Path) -> None:
    newest, *_, oldest = demo.versions()
    assert (oldest.number, oldest.state) == (1, "READY")
    assert newest.number > oldest.number
    info = demo.version(1).info()
    assert info.name == oldest.name
    assert info.data["schema"]["kind"] == "text_classification"
    rows = list(demo.version(1).results())
    assert info.tasks is not None
    assert len(rows) == info.tasks - len(info.data["missing"])
    split = {part: list(demo.version(1).results(part)) for part in ("train", "validation", "test")}
    assert sum(len(part) for part in split.values()) == len(rows)
    for part, tasks in split.items():
        assert {task["split"] for task in tasks} <= {part}

    first = demo.version(1).export(tmp_path / "a.jsonl", split=True)
    again = demo.version(1).export(tmp_path / "b.jsonl", split=True)
    assert first.path.read_bytes() == again.path.read_bytes()
    assert [json.loads(line) for line in first.path.read_bytes().splitlines()] == rows
    assert first.missing_tasks == len(info.data["missing"])
    with pytest.raises(ApiError) as caught:
        demo.version(99).export(tmp_path / "c.jsonl")
    assert caught.value.status == 404


def test_pandas_is_only_asked_for_when_it_is_used() -> None:
    script = (
        "import sys\n"
        "sys.modules['pandas'] = None\n"
        "import labeling_portal as lp\n"
        "list(lp.split_rows([{'text': 'a'}]))\n"
        "results = lp.Client('http://localhost:1', 'lp_x').project('p').results()\n"
        "try:\n    results.frame()\n"
        "except lp.LabelingError as error:\n    print(error)\n"
    )
    said = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
    assert said.stdout.strip() == "Data frames need pandas: pip install pandas", said.stderr
