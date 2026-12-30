"""The tick "AI also reads every record": the offer, the consent, and what a save keeps."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.llm_connection import UserProjectEngine
from app.models.screening import ScreeningPolicy
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.services import screening_ai_reading
from app.services.screening_policy import load_policy
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    CRITERIA,
    MANAGER,
    MODEL,
    OTHER_MODEL,
    code,
    consents,
    give_keys,
    match_project,
    offer_of,
    offer_read,
    ready_to_read,
    runs,
    save_choice,
    set_criteria,
    turn_on,
    url,
)
from tests.integration.helpers.engine_setup import make_host_connection
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import add_decision, add_member, set_policy
from tests.integration.helpers.shared_fixtures import throwaway_project

ON = {"match": True}


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    sent: list[UUID] = []
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock(side_effect=sent.append))
    return sent


async def _identity(db: AsyncSession, project_id: UUID) -> str | None:
    """Today's identity, as every read forms it."""
    return await screening_ai_reading.identity_now(db, project_id, "title_abstract")


async def _own_engine(
    db: AsyncSession, project_id: UUID, person: UUID, model: str, **values: Any
) -> None:
    db.add(
        UserProjectEngine(
            **{"provider": "openai", "model": model, "user_id": person, "project_id": project_id}
            | values
        )
    )
    await db.commit()


async def test_the_offer_says_what_a_consent_would(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"] * 3 + [None, " \n"])

    response = await offer_read(db_session, project_id)

    read = response.json()["data"]
    assert response.status_code == 200, response.text
    assert read["offer"]["identity"]
    assert read["offer"] | {"identity": None} == {
        "model": "GPT-5.6 Luna",
        "key_owner": "user",
        "price_level": "$",
        "records": 3,
        "no_abstract": 2,
        "record_limit": 503,
        "tokens_in": 5100,
        "tokens_out": 1800,
        "identity": None,
    }
    assert (read["outdated"], read["not_read"]) == (0, 0)


@pytest.mark.parametrize(("records", "limit"), [(0, 500), (3, 503), (1000, 1500), (1648, 2472)])
def test_the_limit_is_half_as_many_again_and_at_least_500_more(records: int, limit: int) -> None:
    assert screening_ai_reading.record_limit(records) == limit


async def test_the_offer_gives_the_price_level_and_leaves_it_out_for_an_own_host(
    db_session: AsyncSession,
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    assert (await offer_of(db_session, project_id))["price_level"] == "$"

    host = await make_host_connection(db_session)
    await _own_engine(
        db_session,
        project_id,
        MANAGER,
        "endpoint-model-x",
        provider="openai_compatible",
        connection_id=host,
    )

    offer = await offer_of(db_session, project_id)
    assert (offer["price_level"], offer["model"], offer["key_owner"]) == (
        None,
        "endpoint-model-x",
        "user",
    )


async def test_the_tick_and_the_consent_are_saved_together(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x", "y"])
    offer = await offer_of(db_session, project_id)

    without = await save_choice(db_session, project_id, ON)
    assert without.status_code == 422
    assert not (await load_policy(db_session, project_id)).title_abstract.ai_match

    choice = await turn_on(db_session, project_id)

    assert (choice["ai_match"], choice["line"]) == (True, None)
    (consent,) = await consents(db_session, project_id)
    assert (consent.created_by, consent.key_owner, consent.record_limit) == (MANAGER, "user", 502)
    assert (consent.engine["model"], consent.identity) == (MODEL, offer["identity"])
    assert consent.ended_at is None
    config = (await request(db_session, MANAGER, "GET", url(project_id, "config"))).json()["data"]
    assert config["ai"] == {
        "title_abstract": {"match": True, "shows": "after", "checking": False, "accepted": False}
    }


@pytest.mark.parametrize(
    "lost", [(ScreeningPolicyRepository, "add"), (ScreeningAiRepository, "add_consent")]
)
async def test_the_tick_and_the_consent_are_saved_together_or_not_at_all(
    session_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    lost: tuple[type, str],
) -> None:
    """Sessions that really commit: whichever of the two rows cannot be stored, neither is."""
    async with throwaway_project(session_factory) as project_id:
        async with session_factory() as db:
            await set_criteria(db, project_id, CRITERIA)
            await set_policy(db, project_id, title_abstract="one_person")
            await db.commit()
            offer = await offer_of(db, project_id)
        with monkeypatch.context() as broken:
            broken.setattr(*lost, AsyncMock(side_effect=RuntimeError("not stored")))
            with pytest.raises(RuntimeError, match="not stored"):
                async with session_factory() as db:
                    await save_choice(db, project_id, {"match": True, "consent": offer})
        async with session_factory() as db:
            assert not (await load_policy(db, project_id)).title_abstract.ai_match
            assert await consents(db, project_id) == []


@pytest.mark.parametrize(
    "change",
    [{"records": 1}, {"no_abstract": 9}, {"key_owner": "project"}, {"identity": "other"}],
)
async def test_a_changed_offer_is_refused_and_starts_nothing(
    db_session: AsyncSession, kicks: list[UUID], change: dict[str, Any]
) -> None:
    project_id, _ = await match_project(db_session, ["x", "y"])
    offer = await offer_of(db_session, project_id)

    refused = await save_choice(db_session, project_id, {"match": True, "consent": offer | change})

    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_OFFER_CHANGED")
    assert refused.json()["error"]["details"] == {"offer": offer}
    await db_session.rollback()
    assert not (await load_policy(db_session, project_id)).title_abstract.ai_match
    assert (await consents(db_session, project_id), await runs(db_session, project_id)) == ([], [])
    assert kicks == []


async def test_another_estimate_of_the_tokens_is_no_other_offer(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    offer = await offer_of(db_session, project_id) | {"tokens_in": 1, "tokens_out": 1}

    saved = await save_choice(db_session, project_id, {"match": True, "consent": offer})

    assert saved.status_code == 200, saved.text


async def test_the_deployments_key_is_never_offered(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    offer = await offer_of(db_session, project_id)
    give_keys(monkeypatch, "global")

    refused = await offer_read(db_session, project_id)
    saved = await save_choice(db_session, project_id, {"match": True, "consent": offer})

    assert (refused.status_code, saved.status_code) == (409, 409)
    assert await consents(db_session, project_id) == []


async def test_a_reviewer_cannot_see_the_offer_or_start(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    offer = await offer_of(db_session, project_id)
    for role in ("reviewer", "viewer"):
        member = await add_member(db_session, project_id, role)
        answers = [
            await offer_read(db_session, project_id, who=member),
            await save_choice(
                db_session, project_id, {"match": True, "consent": offer}, who=member
            ),
        ]
        assert [answer.status_code for answer in answers] == [403, 403]
        assert not any("GPT" in answer.text for answer in answers)
    assert await consents(db_session, project_id) == [] and kicks == []


async def test_full_text_ai_is_refused(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])

    refused = await offer_read(db_session, project_id, phase="full_text")

    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")


@pytest.mark.parametrize("missing", ["criteria", "switch"])
async def test_there_is_no_offer_without_criteria_the_ai_may_read(
    db_session: AsyncSession, missing: str
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    if missing == "criteria":
        await set_criteria(db_session, project_id, {"inclusion": [], "exclusion": []})
    else:
        await db_session.execute(
            text(
                "UPDATE public.projects SET settings = "
                'CAST(\'{"ai_context": {"picots": false}}\' AS jsonb) WHERE id = :id'
            ),
            {"id": str(project_id)},
        )
    await db_session.commit()

    refused = await offer_read(db_session, project_id)

    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NO_PROTOCOL")


async def test_a_reviewer_with_another_model_and_one_after_the_manager_left_get_the_same_identity(
    db_session: AsyncSession,
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    second = await add_member(db_session, project_id, "manager")
    await turn_on(db_session, project_id, who=second)
    (consent,) = await consents(db_session, project_id)
    assert await _identity(db_session, project_id) == consent.identity

    await _own_engine(db_session, project_id, MANAGER, OTHER_MODEL)
    assert (await offer_of(db_session, project_id))["identity"] != consent.identity
    assert await _identity(db_session, project_id) == consent.identity

    await db_session.execute(
        text("DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u"),
        {"p": str(project_id), "u": str(second)},
    )
    await db_session.execute(
        text(
            "UPDATE public.screening_ai_consents SET ended_at = now(), ended_why = 'not_manager' "
            "WHERE project_id = :p"
        ),
        {"p": str(project_id)},
    )
    assert await _identity(db_session, project_id) == consent.identity


async def test_a_retired_engine_does_not_fail_a_read(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    await turn_on(db_session, project_id)
    (consent,) = await consents(db_session, project_id)
    monkeypatch.setattr("app.services.llm_engine_service.find_entry", lambda *_: None)
    monkeypatch.setattr("app.services.ai_start.find_entry", lambda *_: None)

    assert await _identity(db_session, project_id) == consent.identity
    config = await request(db_session, MANAGER, "GET", url(project_id, "config"))
    assert config.status_code == 200


async def test_an_old_policy_body_keeps_the_ai_choice(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    await turn_on(db_session, project_id)

    await add_member(db_session, project_id, "reviewer")

    same = await save_choice(db_session, project_id)
    other = await save_choice(db_session, project_id, decides="two_people")

    for saved in (same, other):
        assert saved.json()["data"]["title_abstract"]["ai_match"] is True, saved.text
    (consent,) = await consents(db_session, project_id)
    assert consent.ended_at is None


async def test_two_people_drop_the_line(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    await add_member(db_session, project_id, "reviewer")
    db_session.add(
        ScreeningPolicy(
            project_id=project_id,
            phase="title_abstract",
            decides="one_person",
            ai_match=True,
            line=45,
        )
    )
    await db_session.commit()

    kept = await save_choice(db_session, project_id)
    dropped = await save_choice(db_session, project_id, decides="two_people")

    assert kept.json()["data"]["title_abstract"]["line"] == 45
    choice = dropped.json()["data"]["title_abstract"]
    assert (choice["ai_match"], choice["line"]) == (True, None)


async def test_an_ai_only_change_reopens_nothing_and_is_not_a_change_of_who_decides(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment, _) = await match_project(db_session, ["x", "y"])
    await add_decision(db_session, assignment, MANAGER, "exclude")
    await db_session.commit()
    records = url(project_id, "records?phase=title_abstract")
    facts = f"/api/v1/projects/{project_id}/reporting/methods"
    before = (await request(db_session, MANAGER, "GET", records)).json()["data"]["rows"]
    first = (await load_policy(db_session, project_id)).title_abstract
    now = first.history[-1].created_at

    await turn_on(db_session, project_id)

    after = (await load_policy(db_session, project_id)).title_abstract
    assert len(after.history) == len(first.history) + 1
    assert after.needed_since(now) == first.needed_since(now)
    assert after.decided_anew == ()
    assert (await request(db_session, MANAGER, "GET", records)).json()["data"]["rows"] == before
    methods = await request(db_session, MANAGER, "GET", facts)
    assert methods.status_code == 200, methods.text
    assert methods.json()["data"]["title_abstract"]["choice_changes"] == []


async def test_turning_it_off_ends_the_consent(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    await turn_on(db_session, project_id)

    off = await save_choice(db_session, project_id, {"match": False})

    assert off.status_code == 200, off.text
    assert off.json()["data"]["title_abstract"]["ai_match"] is False
    (consent,) = await consents(db_session, project_id)
    assert consent.ended_why == "turned_off" and consent.ended_at is not None


async def test_a_new_consent_replaces_the_open_one(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"])
    await turn_on(db_session, project_id)
    await set_criteria(db_session, project_id, {"inclusion": ["Children"], "exclusion": []})
    await db_session.commit()

    await turn_on(db_session, project_id)

    first, second = await consents(db_session, project_id)
    assert (first.ended_why, second.ended_why) == ("replaced", None)
    assert first.identity != second.identity


async def test_the_first_save_can_turn_it_on(db_session: AsyncSession) -> None:
    project_id, _ = await match_project(db_session, ["x"], decides=None)

    choice = await turn_on(db_session, project_id)

    assert (choice["decides"], choice["ai_match"]) == ("one_person", True)
