"""A bad connection to the app: it passes requests on, and loses some of them."""

from __future__ import annotations

import http.client
import socket
import struct
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, NamedTuple
from urllib.parse import urlsplit


class Seen(NamedTuple):
    method: str
    path: str
    headers: dict[str, str]
    body: bytes


class Proxy:
    """`plan` says what happens to the next requests; after it they all work.

    lost        the app never gets the request
    unanswered  the app does what it asks, and its answer is lost
    cut         half of the answer arrives, without the end being marked
    reset       half of the answer arrives, then the connection fails
    busy        a gateway answers 503 and asks to come back in 7 seconds
    page        a gateway answers 502 with a page
    """

    def __init__(self, address: str) -> None:
        self.plan: list[str] = []
        self.seen: list[Seen] = []
        app = urlsplit(address)
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            def handle_any(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                headers = {name.lower(): value for name, value in self.headers.items()}
                proxy.seen.append(Seen(self.command, self.path, headers, body))
                fate = proxy.plan.pop(0) if proxy.plan else "works"
                self.close_connection = True
                if fate == "lost":
                    return
                if fate in ("busy", "page"):
                    self.gateway(503 if fate == "busy" else 502)
                    return
                there = http.client.HTTPConnection(app.hostname or "", app.port, timeout=60)
                there.request(self.command, self.path, body or None, headers)
                answer = there.getresponse()
                text = answer.read()
                there.close()
                if fate == "unanswered":
                    return
                self.send_response(answer.status)
                for name, value in answer.getheaders():
                    if name.lower() not in ("transfer-encoding", "connection", "content-length"):
                        self.send_header(name, value)
                self.send_header("Content-Length", str(len(text)))
                self.end_headers()
                self.wfile.write(text if fate == "works" else text[: len(text) // 2])
                if fate == "reset":
                    self.wfile.flush()
                    now = struct.pack("ii", 1, 0)
                    self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, now)

            def gateway(self, status: int) -> None:
                page = b"<h1>Not now</h1>"
                self.send_response(status)
                if status == 503:
                    self.send_header("Retry-After", "7")
                self.send_header("Content-Length", str(len(page)))
                self.end_headers()
                self.wfile.write(page)

            do_GET = do_POST = do_PUT = do_PATCH = handle_any

            def log_message(self, *_args: Any) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.address = f"http://127.0.0.1:{self._server.server_address[1]}"

    def __enter__(self) -> Proxy:
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()
