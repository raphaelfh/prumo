"""``GET /projects/{id}/protocol/facts``: the live text or one saved version, for any member."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import protocol_facts_service
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

client_as_outsider = engine_setup.client_as_outsider


async def _request(
    db: AsyncSession,
    method: str,
    path: str,
    *,
    profile: UUID = SEED.primary_profile,
    **kwargs: Any,
) -> Response:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.request(method, f"/api/v1/projects/{path}", **kwargs)
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _save(db: AsyncSession, pid: UUID, fields: dict[str, Any]) -> None:
    page = await _request(db, "GET", f"{pid}/protocol")
    assert page.status_code == 200, page.text
    response = await _request(
        db,
        "PATCH",
        f"{pid}/protocol",
        json={"base_version": page.json()["data"]["base_version"], "fields": fields},
    )
    assert response.status_code == 200, response.text


async def _get(
    db: AsyncSession,
    pid: UUID,
    profile: UUID = SEED.primary_profile,
    **params: Any,
) -> Response:
    return await _request(db, "GET", f"{pid}/protocol/facts", profile=profile, params=params)


async def _facts(db: AsyncSession, pid: UUID, **params: Any) -> dict[str, Any]:
    response = await _get(db, pid, **params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _mark(db: AsyncSession, pid: UUID, kind: str) -> None:
    page = (await _request(db, "GET", f"{pid}/protocol")).json()["data"]
    response = await _request(
        db,
        "POST",
        f"{pid}/protocol/marks",
        json={
            "kind": kind,
            "base_version": page["base_version"],
            "last_mark": page["marks"]["last"],
        },
    )
    assert response.status_code == 200, response.text


def _inclusion(*texts: str) -> dict[str, Any]:
    return {"picots": {"population": {"inclusion": list(texts)}}}


def _included(facts: dict[str, Any]) -> list[str]:
    return [c["text"] for element in facts["elements"] for c in element["include"]]


async def _set_column(db: AsyncSession, pid: UUID, column: str, value: str) -> None:
    """A change made outside the versions."""
    await db.execute(
        text(f"UPDATE public.projects SET {column} = :v WHERE id = :pid"),
        {"v": value, "pid": str(pid)},
    )
    await db.flush()


@pytest.mark.asyncio
async def test_a_project_nobody_wrote_gives_empty_facts(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    facts = await _facts(db_session, pid)

    assert (facts["version"], facts["revision"], facts["final"]) == (None, 1, None)
    assert facts["review_type"] is None
    assert facts["elements"] == []
    assert facts["general"] == {"include": [], "exclude": [], "notes": None}
    assert (facts["criteria_hash"], facts["has_criteria"]) == (None, False)
    assert await versions_of(db_session, pid) == []


@pytest.mark.asyncio
async def test_the_latest_version_and_the_live_text_say_the_same(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(
        db_session,
        pid,
        {
            "review_title": "Lactate in sepsis",
            "review_type": "diagnostic",
            "picots": {"population": {"inclusion": ["Adults"]}},
            "protocol_metadata": {"databases": ["PubMed", "Embase"]},
        },
    )

    live = await _facts(db_session, pid)

    assert live == await _facts(db_session, pid, version=2)
    assert live["version"] == 2
    assert live["title"] == "Lactate in sepsis"
    assert live["databases"] == ["PubMed", "Embase"]
    assert live["has_criteria"] is True


@pytest.mark.asyncio
async def test_an_old_version_answers_as_it_stood(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(
        db_session,
        pid,
        {
            "picots": {
                "population": {"inclusion": ["Adults"]},
                "index_models": {"description": "Lactate"},
            }
        },
    )
    await _save(
        db_session,
        pid,
        {
            "review_type": "diagnostic",
            "picots": {"population": {"inclusion": ["Adults over 60"]}},
        },
    )

    start = await _facts(db_session, pid, version=1)
    old = await _facts(db_session, pid, version=2)
    new = await _facts(db_session, pid, version=3)

    assert (start["elements"], start["review_type"]) == ([], None)
    old_elements = {element["key"]: element for element in old["elements"]}
    new_elements = {element["key"]: element for element in new["elements"]}
    assert [c["text"] for c in old_elements["population"]["include"]] == ["Adults"]
    assert [c["text"] for c in new_elements["population"]["include"]] == ["Adults over 60"]
    assert (old["review_type"], new["review_type"]) == (None, "diagnostic")
    assert old_elements["index_models"]["label"] == "Intervention"
    assert new_elements["index_models"]["label"] == "Index test"
    assert old["version"] == 2
    assert old["revision"] == (await versions_of(db_session, pid))[1]["protocol_revision"]
    assert old["criteria_hash"] != new["criteria_hash"]


@pytest.mark.asyncio
async def test_a_change_outside_the_versions_keeps_the_latest_number(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _set_column(db_session, pid, "review_title", "B")

    live = await _facts(db_session, pid)

    assert (live["title"], live["version"]) == ("B", 2)
    assert (await _facts(db_session, pid, version=2))["title"] == "A"
    assert len(await versions_of(db_session, pid)) == 2


@pytest.mark.asyncio
async def test_a_type_set_outside_the_versions_counts_as_chosen(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _set_column(db_session, pid, "review_type", "predictive_model")
    await _set_column(db_session, pid, "review_type", "other")

    assert (await _facts(db_session, pid))["review_type"] == "other"
    assert (await _facts(db_session, pid, version=2))["review_type"] is None


@pytest.mark.asyncio
async def test_a_version_counts_its_own_choice_of_type(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_type": "other"})

    assert (await _facts(db_session, pid, version=2))["review_type"] == "other"
    assert (await _facts(db_session, pid, version=1))["review_type"] is None


@pytest.mark.asyncio
async def test_an_unknown_and_a_foreign_version_are_404_alike(db_session: AsyncSession) -> None:
    longer = await make_project(db_session)
    await _save(db_session, longer, {"review_title": "A"})
    await _save(db_session, longer, {"review_title": "B"})
    shorter = await make_project(db_session)
    await _save(db_session, shorter, {"review_title": "C"})

    foreign = await _get(db_session, shorter, version=3)
    nowhere = await _get(db_session, shorter, version=99)

    assert foreign.status_code == nowhere.status_code == 404
    assert foreign.json()["error"]["code"] == "NOT_FOUND"
    assert foreign.json()["error"] == nowhere.json()["error"]


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["x", "Final", "0", "-1", "", "2147483648"])
async def test_what_version_refuses(version: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    response = await _get(db_session, pid, version=version)

    assert response.status_code == 422, response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["manager", "reviewer", "consensus", "viewer"])
async def test_every_member_reads(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    member = await add_member(db_session, pid, role)

    response = await _get(db_session, pid, profile=member)

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_an_outsider_gets_403_and_no_data(
    db_session: AsyncSession, client_as_outsider: AsyncClient
) -> None:
    pid = await make_project(db_session)
    url = f"/api/v1/projects/{pid}/protocol/facts"

    responses = [
        await client_as_outsider.get(url),
        await client_as_outsider.get(url, params={"version": 1}),
        await client_as_outsider.get(f"/api/v1/projects/{uuid4()}/protocol/facts"),
    ]

    assert [response.status_code for response in responses] == [403, 403, 403]
    assert not any("criteria_hash" in response.text for response in responses)
    first, *rest = [response.json()["error"] for response in responses]
    assert rest == [first, first]


@pytest.mark.asyncio
async def test_the_live_facts_name_the_final_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    assert (await _facts(db_session, pid))["final"] is None
    await _mark(db_session, pid, "final")

    marked = (await _facts(db_session, pid))["final"]
    await _save(
        db_session,
        pid,
        {
            "review_title": "B",
            "condition_studied": "Sepsis",
            "protocol_metadata": {"registration_id": "CRD1"},
            "picots_enabled": False,
        },
    )
    later = await _facts(db_session, pid)

    assert marked == {
        "version": 2,
        "date": marked["date"],
        "amendment": None,
        "changed_since": 0,
    }
    assert datetime.fromisoformat(marked["date"]).tzinfo is not None
    assert later["version"] == 3
    assert later["final"] == {**marked, "changed_since": 2}


@pytest.mark.asyncio
async def test_version_final_reads_the_marked_text(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, _inclusion("Adults"))
    await _mark(db_session, pid, "final")
    await _save(db_session, pid, _inclusion("Adults over 60"))
    await _save(db_session, pid, _inclusion("Adults over 70"))

    final = await _facts(db_session, pid, version="final")
    marked = await _facts(db_session, pid, version=2)
    live = await _facts(db_session, pid)

    assert final == marked
    assert (final["version"], _included(final)) == (2, ["Adults"])
    assert (live["version"], _included(live)) == (4, ["Adults over 70"])
    assert final["criteria_hash"] == marked["criteria_hash"] != live["criteria_hash"]
    assert (final["final"]["version"], final["final"]["changed_since"]) == (2, 1)


@pytest.mark.asyncio
async def test_version_final_after_an_amendment(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, _inclusion("Adults"))
    await _mark(db_session, pid, "final")
    await _save(db_session, pid, _inclusion("Adults over 60"))
    await _mark(db_session, pid, "amendment")
    await _save(db_session, pid, _inclusion("Adults over 70"))

    final = await _facts(db_session, pid, version="final")

    assert (final["version"], _included(final)) == (3, ["Adults over 60"])
    assert (final["final"]["version"], final["final"]["amendment"]) == (3, 1)
    assert final["final"]["changed_since"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["never_saved", "never_marked", "withdrawn"])
async def test_version_final_when_nothing_is_final(state: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    if state != "never_saved":
        await _save(db_session, pid, {"review_title": "A"})
    if state == "withdrawn":
        await _mark(db_session, pid, "final")
        await _mark(db_session, pid, "withdrawn")

    response = await _get(db_session, pid, version="final")

    assert response.status_code == 404, response.text
    assert response.json()["error"]["code"] == "NOT_FOUND"
    assert (await _facts(db_session, pid))["final"] is None


@pytest.mark.asyncio
async def test_an_older_version_still_says_what_is_final_now(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _save(db_session, pid, {"review_title": "B"})
    await _mark(db_session, pid, "final")
    await _save(db_session, pid, {"condition_studied": "Sepsis"})

    old = await _facts(db_session, pid, version=2)

    assert old["title"] == "A"
    assert old["final"] == (await _facts(db_session, pid))["final"]
    assert (old["final"]["version"], old["final"]["changed_since"]) == (3, 1)


@pytest.mark.asyncio
async def test_a_mark_that_lands_during_a_facts_read_is_left_for_the_next_one(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    real = protocol_facts_service.live_state

    async def then_a_mark(db: AsyncSession, project: UUID) -> Any:
        state = await real(db, project)
        monkeypatch.setattr(protocol_facts_service, "live_state", real)
        await _mark(db, project, "final")
        return state

    monkeypatch.setattr(protocol_facts_service, "live_state", then_a_mark)
    during = await protocol_facts_service.protocol_facts(db_session, pid)
    after = await protocol_facts_service.protocol_facts(db_session, pid)

    assert during.final is None
    assert after.final is not None and after.final.version == 2


@pytest.mark.asyncio
async def test_a_reviewer_reads_the_final_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _mark(db_session, pid, "final")
    reviewer = await add_member(db_session, pid, "reviewer")

    response = await _get(db_session, pid, profile=reviewer, version="final")
    async with engine_setup.client_as(str(SEED.outsider_profile), db_session) as outsider:
        refused = await outsider.get(
            f"/api/v1/projects/{pid}/protocol/facts", params={"version": "final"}
        )
    engine_setup.app.dependency_overrides.clear()

    assert response.status_code == 200, response.text
    assert response.json()["data"]["title"] == "A"
    assert refused.status_code == 403


@contextmanager
def _version_reads(db: AsyncSession) -> Iterator[list[str]]:
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        if "FROM public.protocol_versions" in statement:
            seen.append(statement)

    engine = db.bind.sync_engine  # type: ignore[union-attr]
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("at", "reads"),
    # The marked row, the latest one and the history; one more row for another number.
    [(None, 3), ("final", 3), (2, 3), (1, 4)],
)
async def test_a_read_of_a_marked_protocol_reads_each_version_thing_once(
    at: int | str | None, reads: int, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _save(db_session, pid, {"review_title": "A"})
    await _mark(db_session, pid, "final")

    with _version_reads(db_session) as seen:
        await protocol_facts_service.protocol_facts(db_session, pid, at=at)

    assert len(seen) == reads, seen
