"""The examples of docs/python.md, run one after the other as they are printed."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from labeling_portal import Client, LabelingError, ProjectInfo

PAGE = Path(__file__).parents[2] / "docs" / "python.md"
BLOCKS = re.findall(r"^```(python|bash)\n(.*?)^```", PAGE.read_text(encoding="utf-8"), re.M | re.S)


def test_the_examples(
    client: Client,
    demo: ProjectInfo,
    project: ProjectInfo,
    address: str,
    token: str,
    tmp_path: Path,
    finish: Callable[..., None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("LABELING_URL", address)
    monkeypatch.setenv("LABELING_TOKEN", token)
    monkeypatch.setenv("PATH", f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("PROJECT", project.id)
    monkeypatch.setenv("DATASET", demo.id)
    (tmp_path / "april.csv").write_text("id,text\n1,A file of tasks\n")
    (tmp_path / "may.jsonl").write_text('{"text": "Another file"}\n')

    # people finish the batches while an example waits for them
    def work(_seconds: float) -> None:
        finish(*(batch.id for batch in project.batches() if batch.complete < batch.tasks))

    monkeypatch.setattr("time.sleep", work)
    names: dict[str, Any] = {
        "PROJECT": project.id,
        "DATASET": demo.id,
        "model": lambda text: "positive",
    }
    assert len(BLOCKS) >= 10
    for language, code in BLOCKS:
        if language == "python":
            exec(compile(code, str(PAGE), "exec"), names)
        else:
            done = subprocess.run(["bash", "-e", "-c", code], capture_output=True, text=True)
            assert done.returncode == 0, code + done.stderr


def test_the_page_names_everything_there_is() -> None:
    text = PAGE.read_text(encoding="utf-8")
    for name in ("import_rows", "wait", "results", "export", "suggest", "set_gold", "request"):
        assert name in text
    for error in LabelingError.__subclasses__():
        assert error.__name__ in text
