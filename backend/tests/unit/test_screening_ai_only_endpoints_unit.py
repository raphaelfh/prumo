"""Letting the AI decide, by a direct call: the batches are asked for only after the commit."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, call
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.api.v1.endpoints import screening_ai_only as endpoints
from app.schemas.screening_ai_only import (
    ScreeningAiAccept,
    ScreeningAiCheckRead,
    ScreeningAiDecisionsRead,
    ScreeningAiDecisionsWrite,
    ScreeningAiExpected,
    ScreeningAiTakeBack,
)

NOTHING = ScreeningAiTakeBack(returned=0, answered=0, read_at_full_text=0)
STATE = ScreeningAiDecisionsRead(
    to_go=0,
    paused=False,
    stalled=False,
    excluded=0,
    kept=0,
    left_to_people=0,
    not_covered=0,
    take_back=NOTHING,
)

REQUEST = MagicMock(state=MagicMock(trace_id="trace"))


@pytest.fixture
def done(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    """Everything a route asks for, in the order it does."""
    done = MagicMock()
    for name, answer in (
        ("accept", None),
        ("take_back", None),
        ("check_state", ScreeningAiCheckRead(state="none")),
        ("decisions_state", STATE),
        ("commit", None),
        ("kick", None),
    ):
        done.attach_mock(AsyncMock(return_value=answer), name)
    for name in ("accept", "take_back", "check_state", "decisions_state"):
        monkeypatch.setattr(endpoints, name, getattr(done, name))
    monkeypatch.setattr(endpoints.screening_ai_tasks, "kick_ai_decisions", done.kick)
    return done


async def test_an_acceptance_is_committed_before_the_batches_are_asked_for(done: MagicMock) -> None:
    project, person, check = uuid4(), uuid4(), uuid4()
    figures = ScreeningAiExpected(dropped=0, exclude=1, include=2, person=3, affected=0)
    body = ScreeningAiAccept(check_id=check, expected=figures)
    route = endpoints.post_screening_ai_check_accept.__wrapped__
    await route(REQUEST, project, body, done, person)
    assert [made[0] for made in done.mock_calls] == ["accept", "commit", "kick", "check_state"]
    assert done.accept.await_args == call(
        done, project_id=project, person_id=person, check_id=check, expected=figures
    )


@pytest.mark.parametrize(
    ("body", "steps"),
    [
        ({"action": "continue"}, ["kick", "decisions_state"]),
        (
            {"action": "take_back", "expected": NOTHING},
            ["take_back", "commit", "decisions_state"],
        ),
    ],
)
async def test_continue_only_asks_for_the_batches_and_a_take_back_never(
    done: MagicMock, body: dict[str, object], steps: list[str]
) -> None:
    route = endpoints.post_screening_ai_decisions.__wrapped__
    await route(REQUEST, uuid4(), ScreeningAiDecisionsWrite(**body), done, uuid4())
    assert [made[0] for made in done.mock_calls] == steps


async def test_the_state_is_served_as_it_is(done: MagicMock) -> None:
    route = endpoints.get_screening_ai_decisions.__wrapped__
    assert (await route(REQUEST, uuid4(), done, uuid4())).data == STATE


@pytest.mark.parametrize("body", [{"action": "take_back"}, {"action": "continue", "expected": {}}])
def test_the_figures_go_with_a_take_back_and_only_with_it(body: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        ScreeningAiDecisionsWrite.model_validate(body)
