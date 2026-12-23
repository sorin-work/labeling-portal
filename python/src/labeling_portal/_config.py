"""Where the address and the token come from when nobody passes them.

From the environment (`LABELING_URL` and `LABELING_TOKEN`) or from a file that
only its owner can read. Both come from the same place: an address from here
and a token from there could send the token to a server it does not belong to.
"""

from __future__ import annotations

import os
import secrets
import stat
from pathlib import Path
from typing import NamedTuple

from .errors import ConfigError

YES = ("1", "true", "yes")


class Access(NamedTuple):
    address: str
    token: str
    allow_http: bool = False


def config_path() -> Path:
    named = os.environ.get("LABELING_CONFIG")
    if named:
        return Path(named)
    if os.name == "nt":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "labeling" / "config"


def find_access() -> Access:
    address = os.environ.get("LABELING_URL")
    token = os.environ.get("LABELING_TOKEN")
    if address and token:
        allow = os.environ.get("LABELING_ALLOW_HTTP", "").lower() in YES
        return Access(address, token, allow)
    if address or token:
        there, missing = (
            ("LABELING_URL", "LABELING_TOKEN") if address else ("LABELING_TOKEN", "LABELING_URL")
        )
        raise ConfigError(
            f"{there} is set and {missing} is not. Set both, or neither for the file."
        )
    return read_file(config_path())


def read_file(path: Path) -> Access:
    try:
        with open(path, encoding="utf-8") as file:
            if os.name == "posix":
                # of the open file, so it is the one that is read
                found = os.fstat(file.fileno())
                if stat.S_IMODE(found.st_mode) & 0o077:
                    raise ConfigError(
                        f"Others can read {path}, and it holds a token. Run: chmod 600 {path}"
                    )
            text = file.read()
    except FileNotFoundError:
        raise ConfigError(
            "No address and token. Set LABELING_URL and LABELING_TOKEN,"
            " or run `labeling login` to keep them in a file."
        ) from None
    except (OSError, UnicodeDecodeError) as error:
        reason = error.strerror if isinstance(error, OSError) else "it is not text"
        raise ConfigError(f"Cannot read {path}: {reason}.") from None
    values: dict[str, str] = {}
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        name, equals, value = line.partition("=")
        name = name.strip()
        # the line itself stays out of the message: it can be the token
        if not equals or name not in ("url", "token", "allow_http"):
            raise ConfigError(
                f"{path}, line {number}: use url = ..., token = ... or allow_http = yes"
            )
        values[name] = value.strip()
    for name in ("url", "token"):
        if not values.get(name):
            raise ConfigError(f"{path} has no {name}.")
    return Access(values["url"], values["token"], values.get("allow_http", "").lower() in YES)


def write_file(path: Path, access: Access) -> None:
    """Keeps them in a file that nobody else could read at any moment."""
    text = f"url = {access.address}\ntoken = {access.token}\n"
    if access.allow_http:
        text += "allow_http = yes\n"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    beside = path.with_name(f".{path.name}.{secrets.token_hex(4)}")
    try:
        with open(os.open(beside, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
            file.write(text.encode("utf-8"))
        os.replace(beside, path)
    finally:
        beside.unlink(missing_ok=True)
