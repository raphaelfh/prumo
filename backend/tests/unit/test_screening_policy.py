"""The history of who decides: how many answers a record needs, and a previewed change."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.schemas.screening import Decides, ScreeningPolicyChange
from app.services.screening_policy import PhasePolicy, PolicyChoice, ProjectPolicy

T0 = datetime(2026, 1, 1, tzinfo=UTC)
DAY = timedelta(days=1)


def _phase(*decides: Decides) -> PhasePolicy:
    """One row per choice, a day apart, the first at ``T0``."""
    return PhasePolicy(tuple(PolicyChoice(uuid4(), d, T0 + i * DAY) for i, d in enumerate(decides)))


# Each history with the answers needed for an answer given before the first row,
# then at and after each row.
@pytest.mark.parametrize(
    ("history", "needed"),
    [
        (("one_person",), [1, 1, 1]),
        (("two_people",), [2, 2, 2]),
        (("one_person", "two_people"), [1, 1, 1, 2, 2]),
        (("two_people", "one_person"), [1, 1, 1, 1, 1]),
        (("one_person", "two_people", "one_person"), [1, 1, 1, 1, 1, 1, 1]),
        (("two_people", "one_person", "two_people"), [1, 1, 1, 1, 1, 2, 2]),
        (("two_people", "none", "two_people"), [2, 2, 2, 2, 2, 2, 2]),
    ],
)
def test_needed_since(history: tuple[Decides, ...], needed: list[int]) -> None:
    phase = _phase(*history)
    moments = [T0 - DAY]
    for row in phase.history:
        moments += [row.created_at, row.created_at + DAY / 2]

    assert [phase.needed_since(moment) for moment in moments] == needed


def test_current_is_the_newest_choice() -> None:
    assert _phase().current is None
    assert _phase("two_people", "one_person").current == "one_person"


@pytest.mark.parametrize(
    ("title_abstract", "full_text", "configured", "has_full_text"),
    [
        ((), (), False, False),
        (("one_person",), (), True, False),
        (("one_person",), ("none",), True, False),
        (("one_person",), ("two_people",), True, True),
        (("one_person",), ("two_people", "none"), True, False),
    ],
)
def test_configured_and_has_full_text(
    title_abstract: tuple[Decides, ...],
    full_text: tuple[Decides, ...],
    configured: bool,
    has_full_text: bool,
) -> None:
    policy = ProjectPolicy(_phase(*title_abstract), _phase(*full_text))

    assert (policy.configured, policy.has_full_text) == (configured, has_full_text)


def test_changed_adds_a_row_only_to_a_phase_that_changes() -> None:
    policy = ProjectPolicy(_phase("one_person"), _phase("none"))

    changed = policy.changed(
        ScreeningPolicyChange(title_abstract="one_person", full_text="two_people"), T0 + DAY
    )

    assert changed.title_abstract == policy.title_abstract
    assert changed.phase("full_text").history == (
        *policy.full_text.history,
        PolicyChoice(None, "two_people", T0 + DAY),
    )


def test_title_abstract_cannot_be_none() -> None:
    with pytest.raises(ValidationError):
        ScreeningPolicyChange(title_abstract="none", full_text="none")
