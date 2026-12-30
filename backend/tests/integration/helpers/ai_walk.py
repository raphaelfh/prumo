"""Every reply of the app that could tell what the AI read, before anybody may see it."""

from __future__ import annotations

import json
import re
from io import BytesIO
from typing import Any
from uuid import UUID, uuid4
from zipfile import ZipFile

from fastapi.routing import APIRoute
from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.utils.rate_limiter import limiter
from tests.integration.helpers.screening_ai_fixtures import request

_UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?")

_P, _A = "/projects/{project_id}", "/screening/assignments/{assignment_id}"

#: What tells of the AI by design, and only as decided: how far it is, and what a consent says.
#: ``ai/results``, ``ai/differences``, ``ai/order``, ``ai-findings`` and the random check are
#: walked for the marker only.
OF_THE_AI = {
    f"GET {_P}/screening/ai",
    f"GET {_P}/screening/ai/offer",
    f"POST {_P}/screening/ai/reading",
    f"POST {_P}/screening/ai/results",
    f"POST {_P}/screening/ai/differences",
    f"POST {_P}/screening/ai/order",
    f"GET {_P}/screening/ai/check",
    f"POST {_P}/screening/ai/check",
    f"POST {_P}/screening/ai/check/missed",
    f"POST {_A}/ai-findings",
}
#: Methods says how many records the AI read; the rest of it is compared.
METHODS = f"GET {_P}/reporting/methods"

_WORD = {"text": "sepsis", "criterion_id": None, "element": None}
_POLICY = {"title_abstract": "two_people", "full_text": "none"}


def _bodies(assignment_id: UUID, hide: dict[str, Any]) -> dict[str, Any]:
    """A body for each POST of screening: one that is let through, or refused for its state."""
    start = {"request_id": str(uuid4()), "engine_token": "another"}
    return {
        f"{_P}/screening/policy/preview": _POLICY,
        f"{_P}/screening/undo": {"phase": "title_abstract", "decision_id": str(uuid4())},
        f"{_A}/arbitration": {"ruled_on_decision_ids": [str(uuid4())], "decision": "include"},
        f"{_P}/screening/terms": _WORD,
        f"{_A}/terms": _WORD,
        f"{_P}/screening/terms/changes": hide,
        f"{_A}/terms/changes": hide,
        f"{_P}/screening/term-suggestions": start,
        f"{_A}/term-suggestions": start,
        f"{_P}/screening/term-suggestions/{{run_id}}/choices": {"candidate": 0, "choice": "used"},
        f"{_A}/term-suggestions/{{run_id}}/choices": {"candidate": 0, "choice": "used"},
        f"{_P}/screening/ai/reading": {"action": "continue"},
        f"{_P}/screening/ai/results": {
            "phase": "title_abstract",
            "assignment_ids": [str(assignment_id)],
        },
        f"{_P}/screening/ai/differences": {"phase": "title_abstract"},
        f"{_P}/screening/ai/order": {"phase": "title_abstract"},
        f"{_P}/screening/ai/check": {"action": "give_up", "check_id": str(UUID(int=7))},
        f"{_P}/screening/ai/check/missed": {"check_id": str(UUID(int=7))},
        f"{_P}/screening/ai/check/accept": {
            "check_id": str(UUID(int=7)),
            "expected": {"dropped": 0, "exclude": 0, "include": 0, "person": 0, "affected": 0},
        },
        f"{_P}/screening/ai/decisions": {  # refused: nothing says so
            "action": "take_back",
            "expected": {"returned": -1, "answered": 0, "read_at_full_text": 0},
        },
        f"{_A}/ai-findings": {"show_now": False},
    }


def _routes() -> list[tuple[str, str]]:
    """Every GET of a project, its records or an article, and every POST of screening but the
    answer, which ``answered`` compares apart."""
    found = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        path = route.path.removeprefix("/api/v1")
        reads = path.startswith((_P, _A, "/articles/{article_id}")) and "{job_id}" not in path
        if "GET" in route.methods and reads:
            found.append(("GET", path))
        if "POST" in route.methods and "/screening/" in path and path != f"{_A}/decisions":
            found.append(("POST", path))
    return sorted(set(found))


def seen(response: Response) -> tuple[int, str]:
    """A reply without what differs between two calls of the same thing."""
    if response.content.startswith(b"PK"):  # a Word file: its text, not its compressed size
        with ZipFile(BytesIO(response.content)) as pack:
            return response.status_code, pack.read("word/document.xml").decode()
    if "json" not in response.headers.get("content-type", ""):
        return response.status_code, response.text
    body = response.json()
    if isinstance(body, dict):
        body.pop("trace_id", None)
    return response.status_code, json.dumps(body, sort_keys=True)


def blanked(reply: tuple[int, str]) -> tuple[int, str]:
    """Without ids and times: what two projects made alike have in common."""
    return reply[0], _TIME.sub("T", _UUID.sub("U", reply[1]))


async def walk(
    db: AsyncSession, who: UUID, *, project_id: UUID, assignment_id: UUID, article_id: UUID
) -> dict[str, tuple[int, str]]:
    """Every reply ``who`` gets, by route."""
    limiter.reset()  # so that no reply is about the walk itself
    terms = await request(db, who, "GET", f"/api/v1/projects/{project_id}/screening/terms")
    (first, *_) = terms.json()["data"]["criteria"]
    hide = {
        "kind": "hidden",
        "text": first["text"],
        "criterion_id": first["id"],
        "element": first["element"],
    }
    bodies = _bodies(assignment_id, hide)
    replies = {}
    for method, path in _routes():
        url = (
            path.replace("{project_id}", str(project_id))
            .replace("{assignment_id}", str(assignment_id))
            .replace("{article_id}", str(article_id))
        )
        url = re.sub(r"\{number\}", "1", url)
        url = re.sub(r"\{[a-z_]+\}", str(UUID(int=7)), url)
        if method == "GET" and path == f"{_P}/screening/records":
            for phase in ("title_abstract", "full_text"):
                response = await request(db, who, "GET", f"/api/v1{url}?phase={phase}")
                replies[f"GET {path} {phase}"] = seen(response)
        if path.endswith(("/ai", "/ai/offer")):
            url += "?phase=title_abstract"
        if method == "POST":
            assert path in bodies, f"give the walk a body for {path}"
        response = await request(db, who, method, f"/api/v1{url}", bodies.get(path))
        assert response.status_code < 500, (path, response.text)
        replies[f"{method} {path}"] = seen(response)
    return replies


def without_the_ai(replies: dict[str, tuple[int, str]]) -> dict[str, tuple[int, str]]:
    """What must be the same whatever the AI found."""
    kept = {route: reply for route, reply in replies.items() if route not in OF_THE_AI}
    code, body = kept[METHODS]
    if code == 200:
        facts = json.loads(body)
        facts["data"].pop("screening_ai", None)
        kept[METHODS] = (code, json.dumps(facts, sort_keys=True))
    return kept
