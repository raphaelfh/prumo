"""The Overview's next action: first matching rule, evaluated for the caller's roles (roadmap spec 5.7)."""

from __future__ import annotations

from dataclasses import replace
from typing import Any, get_args
from urllib.parse import parse_qs

import pytest

from app.schemas.project_overview import OverviewActionKey
from app.services.project_overview_actions import HREFS, OverviewFacts, choose_next_action

_TABS = {
    "overview",
    "protocol",
    "articles",
    "screening",
    "extraction",
    "quality",
    "prisma",
    "settings",
}
_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"
_SECOND_LOOK = "?tab=screening&screeningTab=second_look"


def facts(**over: Any) -> OverviewFacts:
    """A set-up project where nothing needs anyone, seen by a manager who is also a reviewer."""
    base = OverviewFacts(
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        total_references=10,
        inclusion_criteria=2,
        screening_configured=True,
        full_text_enabled=True,
        missing_pdfs=0,
        to_screen_title_abstract=0,
        to_screen_full_text=0,
        conflicts_title_abstract=0,
        conflicts_full_text=0,
        in_scope=0,
        extraction_templates=1,
    )
    return replace(base, **over)


def pick(f: OverviewFacts) -> tuple[str, str] | None:
    action = choose_next_action(f)
    return None if action is None else (action.label_key, action.href)


MANAGER_STEPS = [
    ({"total_references": 0}, ("import_references", "?tab=articles")),
    ({"inclusion_criteria": 0}, ("plan_eligibility", "?tab=protocol&section=eligibility")),
    ({"screening_configured": False}, ("set_up_screening", _TA)),
    ({"missing_pdfs": 2}, ("attach_missing_pdfs", f"{_FT}&show=all&pdf=missing")),
    (
        {"in_scope": 5, "extraction_templates": 0},
        ("set_up_extraction", "?tab=extraction&extractionTab=configuration"),
    ),
    ({"in_scope": 5}, ("open_included_reports", "?tab=extraction&scope=included")),
    ({}, None),
]


@pytest.mark.parametrize(("over", "expected"), MANAGER_STEPS)
def test_a_manager_without_personal_work_gets_the_first_open_step(
    over: dict[str, Any], expected: tuple[str, str] | None
) -> None:
    # A pure manager: arbitration and screening roles off so only the manager table applies.
    assert pick(facts(can_review=False, can_arbitrate=False, **over)) == expected


def test_earlier_manager_steps_win_over_later_ones() -> None:
    everything = facts(
        can_review=False,
        can_arbitrate=False,
        total_references=0,
        inclusion_criteria=0,
        screening_configured=False,
        missing_pdfs=3,
        in_scope=3,
        extraction_templates=0,
    )
    assert pick(everything) == ("import_references", "?tab=articles")
    assert pick(replace(everything, total_references=5))[0] == "plan_eligibility"
    assert (
        pick(replace(everything, total_references=5, inclusion_criteria=1))[0] == "set_up_screening"
    )
    assert (
        pick(
            replace(everything, total_references=5, inclusion_criteria=1, screening_configured=True)
        )[0]
        == "attach_missing_pdfs"
    )


def test_a_reviewer_screens_full_text_before_title_abstract() -> None:
    reviewer = facts(
        can_manage=False, can_arbitrate=False, to_screen_title_abstract=3, to_screen_full_text=2
    )
    assert pick(reviewer) == ("screen_full_text", _FT)
    assert pick(replace(reviewer, to_screen_full_text=0)) == ("screen_title_abstract", _TA)


def test_a_reviewer_who_is_not_a_manager_never_gets_a_manager_step() -> None:
    reviewer = facts(
        can_manage=False,
        can_arbitrate=False,
        total_references=0,
        inclusion_criteria=0,
        missing_pdfs=4,
    )
    assert pick(reviewer) is None


def test_conflicts_come_before_the_callers_own_queue() -> None:
    consensus = facts(
        can_manage=False, can_arbitrate=True, conflicts_full_text=1, to_screen_title_abstract=5
    )
    assert pick(consensus) == ("resolve_conflicts", _SECOND_LOOK)
    only_ta = replace(consensus, conflicts_full_text=0, conflicts_title_abstract=2)
    assert pick(only_ta) == ("resolve_conflicts", _SECOND_LOOK)


def test_a_reviewer_with_a_conflict_of_their_own_is_sent_to_it() -> None:
    reviewer = facts(
        can_manage=False,
        can_arbitrate=False,
        conflicts_title_abstract=1,
        to_screen_title_abstract=5,
    )
    assert pick(reviewer) == ("resolve_conflicts", _SECOND_LOOK)


def test_personal_work_outranks_a_manager_step() -> None:
    manager = facts(can_arbitrate=False, missing_pdfs=4, to_screen_title_abstract=2)
    assert pick(manager) == ("screen_title_abstract", _TA)


def test_a_viewer_gets_no_action_whatever_the_project_needs() -> None:
    viewer = facts(
        can_manage=False,
        can_review=False,
        can_arbitrate=False,
        total_references=0,
        to_screen_title_abstract=5,
        conflicts_full_text=2,
    )
    assert pick(viewer) is None


def test_overview_links_point_to_the_full_text_views() -> None:
    assert HREFS["screen_full_text"] == _FT
    assert HREFS["attach_missing_pdfs"] == f"{_FT}&show=all&pdf=missing"
    for phase in ("title_abstract", "full_text"):
        conflict = facts(**{f"conflicts_{phase}": 1})
        assert pick(conflict) == ("resolve_conflicts", _SECOND_LOOK)


def test_overview_links_point_to_the_new_views() -> None:
    assert (HREFS["set_up_screening"], HREFS["screen_title_abstract"]) == (_TA, _TA)
    assert HREFS["resolve_conflicts"] == _SECOND_LOOK


def test_every_action_key_has_one_href_and_every_href_names_a_valid_tab() -> None:
    assert set(HREFS) == set(get_args(OverviewActionKey))
    for href in HREFS.values():
        assert href.startswith("?"), href
        assert parse_qs(href[1:])["tab"][0] in _TABS, href
    # Starting and going on with title and abstract open the same home.
    assert len(set(HREFS.values())) == len(HREFS) - 1


@pytest.mark.parametrize("phase", ["title_abstract", "full_text"])
def test_a_plain_reviewer_is_offered_their_own_conflict(phase: str) -> None:
    mine = facts(can_manage=False, can_arbitrate=False, **{f"conflicts_{phase}": 1})
    action = choose_next_action(mine)
    assert action is not None and action.label_key == "resolve_conflicts"
