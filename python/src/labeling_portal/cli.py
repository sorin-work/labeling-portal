"""The command `labeling`: import, status, export and projects from a shell."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import shutil
import sys
import tempfile
from collections.abc import Sequence
from typing import Any, NoReturn

from . import _http
from ._config import Access, config_path, write_file
from ._results import missing_tasks, save
from ._routes import ROUTES
from ._rows import MAX_BYTES
from ._version import __version__
from .client import Batch, Client, Progress, Project
from .errors import ApiError, ConfigError, ConnectionFailed, LabelingError, NotFinished

DONE = 0
REFUSED = 1
WRONG_USE = 2
NO_ANSWER = 3
NOT_FINISHED = 4
INTERRUPTED = 130

EXIT_CODES = f"""\
exit codes:
  {DONE}  done
  {REFUSED}  the portal refused it; the reason is on stderr
  {WRONG_USE}  wrong arguments, no address or token, or a file that cannot be used
  {NO_ANSWER}  no answer from the portal, after trying again
  {NOT_FINISHED}  --wait ended before the batch was complete

The address and the token come from LABELING_URL and LABELING_TOKEN, or from
the file `labeling login` writes. There is no option for the token: it would
stay in the history of the shell.
"""

FORMATS = ("jsonl", "csv", "coco", "yolo", "voc", "conll", "pairs")


def clean(text: str) -> str:
    """Text for a terminal: no token, and no control characters somebody put in a name."""
    text = re.sub(r"lp_[A-Za-z0-9_-]{8,}", "lp_…", text)
    return "".join(c if c.isprintable() or c == "\n" else " " for c in text)


def say(text: str) -> None:
    print(clean(text), file=sys.stderr)


class Parser(argparse.ArgumentParser):
    def error(self, message: str) -> NoReturn:
        # argparse repeats what it does not know, which can be a token
        super().error(clean(message))


def parser() -> Parser:
    top = Parser(
        prog="labeling",
        description="Tasks into a labeling portal, and labels out of it.",
        epilog=EXIT_CODES,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        allow_abbrev=False,
    )
    top.add_argument("--version", action="version", version=f"labeling {__version__}")
    commands = top.add_subparsers(dest="command", required=True, metavar="COMMAND")

    def command(name: str, text: str, *, prints_json: bool = True) -> argparse.ArgumentParser:
        made = commands.add_parser(name, help=text, description=text, allow_abbrev=False)
        if prints_json:
            made.add_argument("--json", action="store_true", help="print JSON, for scripts")
        return made

    command("login", "keep the address and a token in a file only you can read", prints_json=False)

    command("projects", "list the projects you can see")

    put = command("import", "import a file as a new batch, all of it or nothing")
    put.add_argument("project", help="id of the project, as `labeling projects` shows it")
    put.add_argument("file", help="CSV, TSV, JSON Lines or JSON; - for standard input")
    put.add_argument("--name", help="name of the batch (default: the name of the file)")
    put.add_argument(
        "--format", choices=("csv", "tsv", "jsonl", "json"), help="the format of standard input"
    )
    put.add_argument(
        "--duplicates",
        choices=("stop", "skip", "import"),
        default="stop",
        help="rows that are there already: import nothing (default), leave out, or take in",
    )
    put.add_argument(
        "--team", action="append", default=[], help="a team it is for; can be repeated"
    )
    put.add_argument("--tag", action="append", default=[], help="a tag of people it is for")
    put.add_argument("--qualification", action="store_true", help="the rows are test questions")
    put.add_argument("--key", help="import once under this key, however often the command runs")
    wait_options(put)

    status = command("status", "show how far a project and its batches are")
    status.add_argument("project", help="id of the project")
    status.add_argument("--batch", help="only this batch, by its id")
    wait_options(status)

    get = command("export", "download the labels", prints_json=False)
    get.add_argument("project", help="id of the project")
    get.add_argument("-o", "--output", help="the file to write (default: standard output)")
    get.add_argument("--format", choices=FORMATS, default="jsonl")
    get.add_argument("--batch", help="only this batch, by its id")
    get.add_argument("--unfinished", action="store_true", help="unfinished tasks too")
    get.add_argument("--dataset-version", type=int, metavar="N", help="this version of the dataset")
    get.add_argument(
        "--part", choices=("train", "validation", "test"), help="only this part of the version"
    )
    get.add_argument("--emails", action="store_true", help="name people by their address")
    return top


def wait_options(to: argparse.ArgumentParser) -> None:
    to.add_argument("--wait", action="store_true", help="wait until the batch is complete")
    to.add_argument("--timeout", type=float, metavar="SECONDS", help="give up waiting after this")
    to.add_argument(
        "--every",
        type=float,
        default=30.0,
        metavar="SECONDS",
        help="how often to look (default: 30)",
    )


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        # a name the terminal cannot show is no reason to fail
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    top = parser()
    args = top.parse_args(argv)
    check(top, args)
    try:
        code = COMMANDS[args.command](args)
        sys.stdout.flush()
        return code
    except BrokenPipeError:
        # whoever read the output has had enough, such as `head`
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        return DONE
    except ApiError as error:
        say(f"labeling: {error}")
        return REFUSED
    except ConnectionFailed as error:
        say(f"labeling: {error}")
        return NO_ANSWER
    except NotFinished as error:
        say(f"labeling: {error}")
        return NOT_FINISHED
    except (ConfigError, ValueError, OSError) as error:
        say(f"labeling: {error}")
        return WRONG_USE
    except LabelingError as error:
        say(f"labeling: {error}")
        return REFUSED
    except KeyboardInterrupt:
        say("labeling: interrupted")
        return INTERRUPTED


def check(top: Parser, args: argparse.Namespace) -> None:
    """What argparse cannot say about options that need or exclude each other."""
    if args.command == "import":
        if args.file == "-" and args.format is None:
            top.error("say the --format of standard input")
        if args.file != "-" and args.format is not None:
            top.error("--format is for standard input; a file is told by its name")
    if args.command == "status" and args.wait and args.batch is None:
        top.error("--wait needs a --batch")
    if args.command in ("import", "status"):
        if args.timeout is not None and not args.wait:
            top.error("--timeout goes with --wait")
        if args.every < 1:
            top.error("--every is at least 1")
    if args.command == "export":
        if args.part is not None and args.dataset_version is None:
            top.error("--part needs a --dataset-version")
        if args.dataset_version is not None and (args.batch is not None or args.unfinished):
            top.error("a --dataset-version is taken whole or by --part")


def login(_args: argparse.Namespace) -> int:
    address = input("Address of the portal: ")
    allow = os.environ.get("LABELING_ALLOW_HTTP", "").lower() in ("1", "true", "yes")
    address = _http.check_address(address, allow_http=allow)
    token = _http.check_token(getpass.getpass("API token (it is not shown): "))
    try:
        Client(address, token, allow_http=allow).projects()
    except ApiError as error:
        # 403: it works, and may import but not read
        if error.status != 403:
            raise
    path = config_path()
    write_file(path, Access(address, token, allow))
    say(f"Kept in {path}, which only you can read.")
    return DONE


def projects(args: argparse.Namespace) -> int:
    found = Client().projects()
    if args.json:
        put_json([one.data for one in found])
        return DONE
    if not found:
        say("No projects yet.")
        return DONE
    table(["ID", "STATUS", "KIND", "NAME"], [[p.id, p.status, p.kind, p.name] for p in found])
    return DONE


def import_file(args: argparse.Namespace) -> int:
    project = Client().project(args.project)
    # made here, so that it can be said when nobody knows what became of the import
    key = args.key if args.key is not None else _http.new_key()
    options: dict[str, Any] = {
        "name": args.name,
        "duplicates": args.duplicates,
        "teams": args.team,
        "tags": args.tag,
        "qualification": args.qualification,
        "key": key,
    }
    try:
        if args.file == "-":
            body = sys.stdin.buffer.read(MAX_BYTES + 1)
            done = project.import_bytes(body, filename=f"import.{args.format}", **options)
        else:
            done = project.import_file(args.file, **options)
    except (ApiError, ConnectionFailed) as error:
        if error.key is not None:
            say(f"labeling: Run it again with --key {key} and nothing is imported twice.")
        if args.duplicates == "stop" and isinstance(error, ApiError) and "duplicates" in error.body:
            say(
                "labeling: --duplicates skip leaves those rows out, --duplicates import takes them."
            )
        raise
    except KeyboardInterrupt:
        say(f"\nlabeling: It may have been imported. Run it again with --key {key} to find out.")
        raise

    left_out = done.duplicates.left_out if done.duplicates else 0
    if done.batch is None:
        say("Every row is in the project already. Nothing was imported.")
    elif done.repeated:
        say(f"Imported before with this key: {count(done.tasks)} in the batch “{done.name}”.")
    else:
        say(f"Imported {count(done.tasks)} as the batch “{done.name}”.")
    if left_out > 0 and done.batch is not None:
        say(f"{left_out:,} rows were there already and were left out.")
    # the id alone, so that a script can keep it
    if args.json:
        put_json(
            {
                "batch": done.batch.id if done.batch else None,
                "name": done.name,
                "tasks": done.tasks,
                "leftOut": left_out,
                "repeated": done.repeated,
            }
        )
    elif done.batch is not None:
        print(done.batch.id, flush=True)
    if args.wait and done.batch is not None:
        wait(done.batch, args)
    return DONE


def count(tasks: int) -> str:
    return "1 task" if tasks == 1 else f"{tasks:,} tasks"


def wait(batch: Batch, args: argparse.Namespace) -> Progress:
    said: Progress | None = None

    def show(now: Progress) -> None:
        nonlocal said
        if now != said:
            say(f"{now.complete:,} of {count(now.tasks)} complete")
        said = now

    return batch.wait(timeout=args.timeout, every=args.every, on_progress=show)


def status(args: argparse.Namespace) -> int:
    project = Client().project(args.project)
    if args.batch is not None:
        batch = project.batch(args.batch)
        now = wait(batch, args) if args.wait else batch.progress()
        if args.json:
            put_json({"id": batch.id, **now.__dict__})
        else:
            show_batch(batch.id, now)
        return DONE

    info = project.info()
    progress = dict(info.progress or {})
    batches = None
    note = None
    try:
        batches = project.batches()
    except ApiError as error:
        if error.status != 403:
            raise
        note = f"Batches are not listed: {error.message}"
    if args.json:
        listed = None if batches is None else [one.data for one in batches]
        put_json({"project": dict(info.data), "progress": progress, "batches": listed})
        return DONE
    print(clean(f"{info.name} ({info.status.lower()})"))
    names = {
        "tasks": "tasks",
        "complete": "complete",
        "pendingReview": "waiting for review",
        "adjudication": "waiting for adjudication",
        "activeClaims": "being worked on",
    }
    for name, words in names.items():
        print(f"  {progress.get(name, 0):>7,}  {words}")
    if batches:
        print()
        rows = [
            [b.id, f"{b.complete:,}/{b.tasks:,}", "paused" if b.paused_at else "", b.name]
            for b in batches
        ]
        table(["BATCH", "COMPLETE", "", "NAME"], rows)
    if note is not None:
        say(note)
    return DONE


def show_batch(batch_id: str, now: Progress) -> None:
    table(
        ["BATCH", "COMPLETE", "ADJUDICATION", "NAME"],
        [[batch_id, f"{now.complete:,}/{now.tasks:,}", f"{now.adjudication:,}", now.name]],
    )


def export(args: argparse.Namespace) -> int:
    client = Client()
    project: Project = client.project(args.project)
    query: dict[str, str | None] = {
        "format": args.format,
        "annotators": "email" if args.emails else None,
    }
    if args.dataset_version is not None:
        path = ROUTES["exportVersion"].at(projectId=project.id, number=args.dataset_version)
        query["part"] = args.part
    else:
        path = ROUTES["exportLabels"].at(projectId=project.id)
        query["scope"] = "all" if args.unfinished else None
        if args.batch is not None:
            # an export of a batch that is not there is an empty file, and looks done
            project.batch(args.batch).progress()
            query["batch"] = args.batch
    if args.output is not None and args.output != "-":
        saved = save(client._transport, path, query, args.output)
        say(f"Wrote {args.output} ({saved.size:,} bytes).")
        missing = saved.missing_tasks
    else:
        if args.format in ("yolo", "voc") and sys.stdout.isatty():
            raise ValueError("A zip file is nothing for a terminal. Name a file with --output.")
        # whole before the first byte goes on: what comes next cannot take any back
        with tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024) as file:
            headers = client._transport.download(path, query, file)
            file.seek(0)
            shutil.copyfileobj(file, sys.stdout.buffer)
        missing = missing_tasks(headers)
    if missing > 0:
        say(f"{count(missing)} of this version were deleted since and are not in the file.")
    return DONE


def put_json(value: object) -> None:
    # ASCII, so no name in it can do anything to a terminal
    print(json.dumps(value, indent=2))


def table(head: list[str], rows: list[list[str]]) -> None:
    cells = [head] + [[clean(cell).replace("\n", " ") for cell in row] for row in rows]
    widths = [max(len(row[i]) for row in cells) for i in range(len(head))]
    for row in cells:
        print(
            "  ".join(cell.ljust(width) for cell, width in zip(row, widths, strict=True)).rstrip()
        )


COMMANDS = {
    "login": login,
    "projects": projects,
    "import": import_file,
    "status": status,
    "export": export,
}
