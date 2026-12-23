"""Requests to the portal: the token, waiting and trying again, and what a refusal says.

The standard library is enough for this: JSON, a file of at most 5 MB up and a
stream down. So the package brings nothing along that could clash with what a
training environment has installed.
"""

from __future__ import annotations

import email.utils
import http.client
import json
import random
import re
import socket
import ssl
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Iterator, Mapping, Sequence
from email.message import Message
from typing import IO, Any, TypeVar
from urllib.parse import urlencode, urlsplit

from ._version import __version__
from .errors import ApiError, ConfigError, ConnectionFailed, LabelingError

T = TypeVar("T")

Query = Mapping[str, "str | int | Sequence[str] | None"]

API = "/api/v1"
CHUNK = 64 * 1024
MAX_KEY = 200

# The portal, or a proxy before it, could not answer now. All reads and every
# write with an Idempotency-Key can be sent again after these.
TRY_AGAIN = frozenset({429, 500, 502, 503, 504})
FIRST_WAIT = 0.5
LONGEST_WAIT = 30.0
# a Retry-After beyond this is for the caller to decide about
MOST_PATIENCE = 120.0


class _Broken(Exception):
    """The connection failed, before or in the middle of an answer."""

    def __init__(self, reason: str, again: bool = True) -> None:
        super().__init__(reason)
        self.again = again


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """urllib would send the token along to wherever a redirect points."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


class Reply:
    """An answer of the portal."""

    def __init__(self, status: int, headers: Message, body: bytes) -> None:
        self.status = status
        self.headers = headers
        """Names in any case: `reply.headers["ETag"]`."""
        self.body = body

    def json(self) -> Any:
        try:
            return json.loads(self.body)
        except ValueError:
            raise LabelingError(
                "The answer is not JSON. Does the address lead to the labeling portal?"
            ) from None


class Stream:
    """An answer that is still arriving."""

    def __init__(self, response: http.client.HTTPResponse) -> None:
        self._response = response
        self.headers: Message = response.headers

    def __iter__(self) -> Iterator[bytes]:
        """The body, in pieces. One that ends too early is an error and not a short file."""
        length = self.headers.get("Content-Length")
        left = int(length) if length is not None and length.isdigit() else None
        while True:
            try:
                piece = self._response.read(CHUNK)
            except (OSError, http.client.HTTPException) as error:
                raise _broken(error) from error
            if not piece:
                break
            if left is not None:
                left -= len(piece)
            yield piece
        if left is not None and left > 0:
            raise _Broken("the answer ended too early")


def new_key() -> str:
    """An Idempotency-Key nobody has used."""
    return f"py-{uuid.uuid4()}"


class Transport:
    def __init__(
        self,
        address: str,
        token: str,
        *,
        timeout: float = 60.0,
        retries: int = 5,
        allow_http: bool = False,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        self.address = check_address(address, allow_http=allow_http)
        self._token = check_token(token)
        self._timeout = timeout
        self._retries = retries
        handlers: list[urllib.request.BaseHandler] = [_NoRedirects()]
        if ssl_context is not None:
            handlers.append(urllib.request.HTTPSHandler(context=ssl_context))
        # HTTPS_PROXY and NO_PROXY count, as for every program that uses urllib
        self._opener = urllib.request.build_opener(*handlers)

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Query | None = None,
        body: bytes | None = None,
        content_type: str | None = None,
        headers: Mapping[str, str] | None = None,
        key: str | None = None,
    ) -> Reply:
        def read(status: int, stream: Stream) -> Reply:
            return Reply(status, stream.headers, b"".join(stream))

        return self._send(
            method,
            path,
            read,
            query=query,
            body=body,
            content_type=content_type,
            headers=headers,
            key=key,
        )

    def download(self, path: str, query: Query, target: IO[bytes]) -> Message:
        """Writes a file to `target`, from its start again when the connection breaks."""

        def read(_status: int, stream: Stream) -> Message:
            target.seek(0)
            target.truncate()
            for piece in stream:
                target.write(piece)
            return stream.headers

        return self._send("GET", path, read, query=query)

    def _send(
        self,
        method: str,
        path: str,
        read: Callable[[int, Stream], T],
        *,
        query: Query | None = None,
        body: bytes | None = None,
        content_type: str | None = None,
        headers: Mapping[str, str] | None = None,
        key: str | None = None,
    ) -> T:
        """Sends one request until it is answered.

        Every write has an Idempotency-Key, one for all of its tries, so the
        portal does it once however many of them arrive.
        """
        url = self.address + API + check_path(path) + _query(query)
        sent = {**(headers or {})}
        if method in ("GET", "HEAD"):
            key = None
        else:
            key = check_key(key) if key is not None else new_key()
            sent["Idempotency-Key"] = key
        if content_type is not None:
            sent["Content-Type"] = content_type
        sent["User-Agent"] = f"labeling-portal-python/{__version__}"
        sent["Authorization"] = f"Bearer {self._token}"

        tries = 0
        # whether one of the tries may have been done without a word about it
        in_doubt = False
        while True:
            tries += 1
            wait = min(LONGEST_WAIT, FIRST_WAIT * 2.0 ** (tries - 1)) * random.uniform(1, 1.5)
            try:
                return self._once(method, url, sent, body, read)
            except ApiError as refusal:
                in_doubt = in_doubt or refusal.status >= 500
                patience = refusal.retry_after or 0.0
                if (
                    refusal.status not in TRY_AGAIN
                    or tries > self._retries
                    or patience > MOST_PATIENCE
                ):
                    if key is None or not in_doubt or refusal.status not in TRY_AGAIN:
                        raise
                    raise ApiError(
                        refusal.status,
                        refusal.message,
                        body=refusal.body,
                        retry_after=refusal.retry_after,
                        key=key,
                    ) from None
                wait = max(wait, patience)
            except _Broken as broken:
                # a name or a certificate that is wrong ends it before anything is sent
                in_doubt = in_doubt or broken.again
                if not broken.again or tries > self._retries:
                    after = f" after {tries} tries" if tries > 1 else ""
                    reason = f"No answer from {self.address}{after}: {broken}."
                    raise ConnectionFailed(reason, key if in_doubt else None) from broken
            time.sleep(wait)

    def _once(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        body: bytes | None,
        read: Callable[[int, Stream], T],
    ) -> T:
        # check_address let nothing but http and https through
        request = urllib.request.Request(  # noqa: S310
            url, data=body, headers=dict(headers), method=method
        )
        try:
            response = self._opener.open(request, timeout=self._timeout)
        except urllib.error.HTTPError as error:
            with error:
                raise _refusal(error) from None
        except (OSError, http.client.HTTPException) as error:
            raise _broken(error) from error
        with response:
            return read(response.status, Stream(response))


def _broken(error: Exception) -> _Broken:
    reason = error.reason if isinstance(error, urllib.error.URLError) else error
    if isinstance(reason, ssl.SSLCertVerificationError):
        return _Broken(f"its certificate is not trusted ({reason.verify_message})", again=False)
    if isinstance(reason, socket.gaierror) and reason.errno != socket.EAI_AGAIN:
        return _Broken("there is no server by that name", again=False)
    if isinstance(reason, TimeoutError):
        return _Broken("it took too long")
    if isinstance(reason, http.client.IncompleteRead):
        return _Broken("the answer ended too early")
    return _Broken(str(reason) or type(reason).__name__)


def _refusal(error: urllib.error.HTTPError) -> ApiError:
    if 300 <= error.code < 400:
        to = error.headers.get("Location", "another address")
        return ApiError(error.code, f"The address leads on to {to}. Use that one.")
    try:
        body = json.loads(error.read())
    except (ValueError, OSError, http.client.HTTPException):
        body = None
    if not isinstance(body, dict):
        body = {}
    message = body.get("error")
    if not isinstance(message, str) or not message:
        message = f"The server answered {error.reason or 'with an error'}."
    after = _seconds(error.headers.get("Retry-After"))
    return ApiError(error.code, message, body=body, retry_after=after)


def _seconds(retry_after: str | None) -> float | None:
    """Retry-After as seconds: a number, or a date as proxies send it."""
    if retry_after is None:
        return None
    text = retry_after.strip()
    if text.isdigit():
        return float(text)
    try:
        return max(0.0, email.utils.parsedate_to_datetime(text).timestamp() - time.time())
    except (TypeError, ValueError):
        return None


def _query(query: Query | None) -> str:
    pairs: list[tuple[str, str]] = []
    for name, value in (query or {}).items():
        if value is None:
            continue
        values = [value] if isinstance(value, (str, int)) else value
        pairs += [(name, str(one)) for one in values]
    return f"?{urlencode(pairs)}" if pairs else ""


def check_path(path: str) -> str:
    """An address below `/api/v1`, which may be written along as in the documentation."""
    if path.startswith(API + "/"):
        path = path[len(API) :]
    if not path.startswith("/") or not re.fullmatch(r"[!-~]+", path):
        raise ValueError(f"{path!r} is not an address of the API. They look like /projects/ID.")
    if "?" in path or "#" in path:
        raise ValueError("Give the parameters of an address as `query`.")
    return path


def check_key(key: str) -> str:
    if not re.fullmatch(rf"[ -~]{{1,{MAX_KEY}}}", key) or not key.strip():
        raise ValueError(f"A key is 1 to {MAX_KEY} plain characters.")
    return key


def check_token(token: str) -> str:
    # http.client would repeat a header it cannot send, the token in it
    if not re.fullmatch(r"[!-~]+", token.strip()):
        raise ConfigError("The token is empty or has characters no token has.")
    return token.strip()


def check_address(address: str, *, allow_http: bool = False) -> str:
    """The address without what follows the host by habit: a slash, or /api/v1."""
    try:
        parts = urlsplit(address.strip())
        host, _port = parts.hostname, parts.port
    except ValueError:
        parts, host = urlsplit(""), None
    if (
        parts.scheme not in ("http", "https")
        or not host
        or not re.fullmatch(r"[!-~]+", parts.path or "/")
    ):
        raise ConfigError("The address of the portal has to look like https://labels.example.com.")
    if parts.username is not None or parts.password is not None:
        raise ConfigError("Leave the name and password out of the address.")
    if parts.query or parts.fragment:
        raise ConfigError("The address of the portal has no ? or # in it.")
    local = host in ("localhost", "127.0.0.1", "::1")
    if parts.scheme == "http" and not local and not allow_http:
        raise ConfigError(
            "Over http:// anybody on the way can read the token. Use https://, or allow it"
            " with allow_http=True or LABELING_ALLOW_HTTP=yes on a network you trust."
        )
    path = parts.path.rstrip("/")
    if path.endswith(API):
        path = path[: -len(API)]
    return f"{parts.scheme}://{parts.netloc}{path}"
