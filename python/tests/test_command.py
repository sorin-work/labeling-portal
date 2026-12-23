from __future__ import annotations

import json
import os
import pty
import signal
import socket
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from proxy import Proxy

from labeling_portal import Client, ProjectInfo

Run = Callable[..., "subprocess.CompletedProcess[str]"]


@pytest.fixture
def environment(address: str, token: str, tmp_path: Path) -> dict[str, str]:
    kept = {name: value for name, value in os.environ.items() if not name.startswith("LABELING_")}
    return {
        **kept,
        "LABELING_URL": address,
        "LABELING_TOKEN": token,
        "LABELING_CONFIG": str(tmp_path / "config"),
    }


@pytest.fixture
def labeling(environment: dict[str, str], tmp_path: Path, token: str) -> Run:
    """Runs the command as a shell does. No output of it ever has the token in it."""

    def run(*args: str, stdin: str = "", **more: str) -> subprocess.CompletedProcess[str]:
        done = subprocess.run(
            [sys.executable, "-m", "labeling_portal", *args],
            input=stdin,
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=tmp_path,
            env={**environment, **more},
            timeout=60,
        )
        assert token not in done.stdout + done.stderr
        assert "Traceback" not in done.stderr
        return done

    return run


def test_projects(labeling: Run, client: Client) -> None:
    done = labeling("projects")
    assert done.returncode == 0
    assert "Product review sentiment" in done.stdout
    listed = json.loads(labeling("projects", "--json").stdout)
    assert {one["id"] for one in listed} == {p.id for p in client.projects()}


def test_import_then_status(
    labeling: Run, project: ProjectInfo, tmp_path: Path, finish: Callable[..., None]
) -> None:
    (tmp_path / "tasks.jsonl").write_text('{"text":"one"}\n{"text":"two"}\n')
    done = labeling("import", project.id, "tasks.jsonl", "--name", "Night \x1b[31m")
    assert (done.returncode, done.stderr.count("Imported 2 tasks")) == (0, 1)
    batch = done.stdout.strip()

    # the same again is what a person does who is not sure: nothing twice
    again = labeling("import", project.id, "tasks.jsonl")
    assert again.returncode == 1
    assert "409" in again.stderr
    assert "--duplicates skip" in again.stderr
    skipped = labeling("import", project.id, "tasks.jsonl", "--duplicates", "skip", "--json")
    assert json.loads(skipped.stdout) == {
        "batch": None,
        "name": None,
        "tasks": 0,
        "leftOut": 2,
        "repeated": False,
    }

    shown = labeling("status", project.id)
    assert shown.returncode == 0
    assert "Python tests (active)" in shown.stdout
    assert f"{batch}  0/2" in shown.stdout
    assert "\x1b" not in shown.stdout
    late = labeling("status", project.id, "--batch", batch, "--wait", "--timeout", "0")
    assert late.returncode == 4
    finish(batch)
    waited = labeling("status", project.id, "--batch", batch, "--wait", "--json")
    assert waited.returncode == 0
    assert json.loads(waited.stdout)["complete"] == 2


def test_import_from_a_pipe(labeling: Run, project: ProjectInfo) -> None:
    done = labeling("import", project.id, "-", "--format", "csv", "--key", "k", stdin="text\na\n")
    assert done.returncode == 0
    again = labeling("import", project.id, "-", "--format", "csv", "--key", "k", stdin="text\na\n")
    assert "Imported before" in again.stderr
    assert again.stdout == done.stdout


def test_a_refused_import_shows_the_lines(labeling: Run, project: ProjectInfo) -> None:
    done = labeling("import", project.id, "-", "--format", "csv", stdin="text,x\na,\n,b\n")
    assert done.returncode == 1
    assert "line 3: " in done.stderr
    assert done.stdout == ""


def test_an_import_nobody_answers_says_how_to_go_on(
    labeling: Run, project: ProjectInfo, proxy: Proxy, tmp_path: Path
) -> None:
    (tmp_path / "tasks.csv").write_text("text\none\n")
    proxy.plan = ["unanswered"] * 6
    done = labeling("import", project.id, "tasks.csv", LABELING_URL=proxy.address)
    assert done.returncode == 3
    key = proxy.seen[0].headers["idempotency-key"]
    assert f"--key {key}" in done.stderr
    again = labeling("import", project.id, "tasks.csv", "--key", key)
    assert "Imported before" in again.stderr
    assert len(project.batches()) == 1


def test_status_without_the_right_to_the_batches(
    labeling: Run, demo: ProjectInfo, tokens: dict[str, list[str]]
) -> None:
    reader = tokens["read"].pop()
    done = labeling("status", demo.id, LABELING_TOKEN=reader)
    assert done.returncode == 0
    assert "complete" in done.stdout
    assert "Batches are not listed" in done.stderr
    assert reader not in done.stderr
    shown = json.loads(labeling("status", demo.id, "--json", LABELING_TOKEN=reader).stdout)
    assert shown["batches"] is None


def test_export(labeling: Run, demo: ProjectInfo, tmp_path: Path) -> None:
    done = labeling("export", demo.id)
    assert [json.loads(line) for line in done.stdout.splitlines()] == list(demo.results())
    saved = labeling("export", demo.id, "--format", "csv", "-o", "labels.csv", "--emails")
    assert (saved.returncode, saved.stdout) == (0, "")
    assert "@example.com" in (tmp_path / "labels.csv").read_text(encoding="utf-8")
    train = labeling("export", demo.id, "--dataset-version", "1", "--part", "train")
    assert len(train.stdout.splitlines()) == len(list(demo.version(1).results("train")))
    batch = demo.batches()[0].id
    one = labeling("export", demo.id, "--batch", batch, "--unfinished")
    assert {json.loads(line)["batch"] for line in one.stdout.splitlines()} <= {
        b.name for b in demo.batches()
    }
    typo = labeling("export", demo.id, "--batch", "typo", "-o", "empty.jsonl")
    assert typo.returncode == 1
    assert not (tmp_path / "empty.jsonl").exists()


def test_a_reader_that_has_had_enough(environment: dict[str, str], demo: ProjectInfo) -> None:
    command = f"{sys.executable} -m labeling_portal export {demo.id} --unfinished | head -c 1"
    done = subprocess.run(
        ["bash", "-o", "pipefail", "-c", command], env=environment, capture_output=True, text=True
    )
    assert (done.returncode, done.stdout, done.stderr) == (0, "{", "")


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["import", "p"],
        ["import", "p", "-"],
        ["import", "p", "x.csv", "--format", "csv"],
        ["import", "p", "missing.csv"],
        ["status", "p", "--wait"],
        ["status", "p", "--timeout", "3"],
        ["export", "p", "--part", "train"],
        ["export", "p", "--dataset-version", "1", "--unfinished"],
        ["export", ".."],
    ],
)
def test_wrong_use(labeling: Run, args: list[str]) -> None:
    done = labeling(*args)
    assert done.returncode == 2
    assert done.stderr


def test_a_token_as_an_argument_is_not_repeated(labeling: Run, token: str) -> None:
    # `labeling` itself checks that no output has it
    assert labeling("projects", "--token", token).returncode == 2
    assert labeling("projects", token).returncode == 2
    assert labeling(token).returncode == 2
    assert labeling("export", token).returncode == 1


def test_exit_codes_without_a_portal(labeling: Run) -> None:
    unknown = labeling("projects", LABELING_TOKEN="lp_nobody_has_this_one")
    assert unknown.returncode == 1
    assert "401" in unknown.stderr
    assert labeling("projects", LABELING_URL="https://labels.invalid").returncode == 3
    assert labeling("projects", LABELING_URL="").returncode == 2
    assert labeling("projects", LABELING_URL="", LABELING_TOKEN="").returncode == 2


def test_the_file_with_the_token(labeling: Run, address: str, token: str, tmp_path: Path) -> None:
    file = tmp_path / "config"
    none = {"LABELING_URL": "", "LABELING_TOKEN": ""}
    file.write_text(f"# for tests\nurl = {address}\ntoken = {token}\n")
    file.chmod(0o640)
    open_to_others = labeling("projects", **none)
    assert open_to_others.returncode == 2
    assert "chmod 600" in open_to_others.stderr
    file.chmod(0o600)
    assert labeling("projects", **none).returncode == 0
    # an address from the shell never gets the token of the file
    mixed = labeling("projects", LABELING_TOKEN="", LABELING_URL="https://elsewhere.example")
    assert mixed.returncode == 2
    assert "LABELING_TOKEN is not" in mixed.stderr
    for broken in (f"url = {address}\n{token}\n", f"url = {address}\n", f"token = {token}\n"):
        file.write_text(broken)
        assert labeling("projects", **none).returncode == 2


def test_login_keeps_the_token_where_only_its_owner_reads_it(
    environment: dict[str, str], address: str, token: str, tmp_path: Path
) -> None:
    file = tmp_path / "new" / "config"
    env = {**environment, "LABELING_CONFIG": str(file)}
    env.pop("LABELING_URL")
    env.pop("LABELING_TOKEN")

    def login(secret: str) -> tuple[int, str]:
        pid, terminal = pty.fork()
        if pid == 0:
            os.execve(sys.executable, [sys.executable, "-m", "labeling_portal", "login"], env)
        said = b""

        def until(text: bytes) -> None:
            nonlocal said
            while text not in said:
                said += os.read(terminal, 1024)

        until(b"portal: ")
        os.write(terminal, f"{address}\n".encode())
        until(b"shown): ")
        os.write(terminal, f"{secret}\n".encode())
        try:
            while piece := os.read(terminal, 1024):
                said += piece
        except OSError:
            pass  # how a terminal ends on Linux
        os.close(terminal)
        return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), said.decode()

    status, said = login("lp_nobody_has_this_one")
    assert status == 1
    assert not file.exists()
    status, said = login(token)
    assert status == 0, said
    assert token not in said
    assert file.stat().st_mode & 0o777 == 0o600
    assert file.parent.stat().st_mode & 0o777 == 0o700
    done = subprocess.run(
        [sys.executable, "-m", "labeling_portal", "projects"], env=env, capture_output=True
    )
    assert done.returncode == 0


def test_an_interrupted_import_says_its_key(
    environment: dict[str, str], project: ProjectInfo, tmp_path: Path
) -> None:
    (tmp_path / "tasks.csv").write_text("text\none\n")
    with socket.create_server(("127.0.0.1", 0)) as silent:
        env = {**environment, "LABELING_URL": f"http://127.0.0.1:{silent.getsockname()[1]}"}
        running = subprocess.Popen(
            [sys.executable, "-m", "labeling_portal", "import", project.id, "tasks.csv"],
            env=env,
            cwd=tmp_path,
            stderr=subprocess.PIPE,
            text=True,
        )
        # it has sent the import and waits for an answer when it is interrupted
        connection, _ = silent.accept()
        with connection:
            connection.recv(1)
            running.send_signal(signal.SIGINT)
            _, said = running.communicate(timeout=30)
    assert running.returncode == 130
    assert "--key py-" in said
    assert "Traceback" not in said
