"""What the client asks for is in the description the app serves."""

from __future__ import annotations

import json
import urllib.request
from typing import Any

import pytest

from labeling_portal import Client, ProjectInfo
from labeling_portal._routes import ROUTES, Route
from labeling_portal.cli import FORMATS


@pytest.fixture(scope="module")
def description(address: str) -> dict[str, Any]:
    with urllib.request.urlopen(f"{address}/api/v1/openapi.json") as response:
        made: dict[str, Any] = json.load(response)
    return made


@pytest.mark.parametrize(("name", "route"), ROUTES.items())
def test_every_route_is_described(description: dict[str, Any], name: str, route: Route) -> None:
    call = description["paths"][f"/api/v1{route.path}"][route.method.lower()]
    assert call["operationId"] == name
    described = {p["name"] for p in call["parameters"] if p["in"] == "query"}
    assert set(route.query) == described


def test_every_write_takes_a_key(description: dict[str, Any]) -> None:
    """The client sends any write again, `request()` included. That is only safe with a key."""
    writes = [
        call
        for methods in description["paths"].values()
        for method, call in methods.items()
        if method != "get"
    ]
    assert writes
    for call in writes:
        names = [p["name"] for p in call["parameters"]]
        assert "Idempotency-Key" in names, call["operationId"]


def test_the_command_knows_every_format(description: dict[str, Any]) -> None:
    call = description["paths"]["/api/v1/projects/{projectId}/export"]["get"]
    said = next(p["description"] for p in call["parameters"] if p["name"] == "format")
    assert set(said.split(";")[0].split(", ")) == set(FORMATS)


def test_request_reaches_what_has_no_method(client: Client, demo: ProjectInfo) -> None:
    people = client.request("get", f"/api/v1/projects/{demo.id}/people").json()["people"]
    assert people[0]["name"]

    settings = client.request("GET", f"/projects/{demo.id}/settings")
    description = settings.json()["settings"]["description"]
    changed = client.request(
        "PATCH",
        f"/projects/{demo.id}/settings",
        json={"description": description},
        headers={"If-Match": settings.headers["ETag"]},
    )
    assert changed.status == 200
    assert changed.json()["changed"] == []


def test_an_id_stays_an_id() -> None:
    assert ROUTES["getProject"].at(projectId="a/../b?c") == "/projects/a%2F..%2Fb%3Fc"
    for bad in ("", " ", ".", ".."):
        with pytest.raises(ValueError, match="is not an id"):
            ROUTES["getProject"].at(projectId=bad)


@pytest.mark.parametrize(
    "path", ["projects", "https://elsewhere.example/x", "/projects?x=1", "/a b", "/a\r\nX: y"]
)
def test_request_takes_only_addresses_of_the_api(client: Client, path: str) -> None:
    with pytest.raises(ValueError, match="address"):
        client.request("GET", path)
