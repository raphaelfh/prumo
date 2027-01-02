"""The Overview's next action: first matching rule, evaluated for the caller's roles (roadmap spec 5.7)."""

from __future__ import annotations

from dataclasses import replace
from typing import Any, get_args
from urllib.parse import parse_qs

import pytest

from app.schemas.project_overview import OverviewActionKey
from app.services.project_overview_actions import (
    HREFS,
    OverviewFacts,
    ReportFacts,
    StageFacts,
    choose_next_action,
)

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
_EXTRACTION_OUTSIDE = "?tab=extraction&scope=external"
_QUALITY_OUTSIDE = "?tab=quality&scope=external"
_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"
_SECOND_LOOK = "?tab=screening&screeningTab=second_look"
_MISSING = f"{_FT}&show=all&pdf=missing"
_EXTRACTION = "?tab=extraction&scope=included"
_QUALITY = "?tab=quality&scope=included"


def stage(
    templates: int = 1,
    published: int = 0,
    to_publish: int = 0,
    yours: int = 0,
    unpublished_form: bool = False,
    outside: ReportFacts | None = None,
) -> StageFacts:
    return StageFacts(
        templates=templates,
        unpublished_form=unpublished_form,
        included=reports(published, to_publish, yours),
        outside=outside or reports(),
    )


def reports(published: int = 0, to_publish: int = 0, yours: int = 0) -> ReportFacts:
    return ReportFacts(published=published, to_publish=to_publish, yours=yours)


def facts(**over: Any) -> OverviewFacts:
    """A set-up project where nothing needs anyone, seen by a manager who is also a reviewer."""
    base = OverviewFacts(
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        total_references=10,
        live_references=10,
        eligibility_planned=True,
        duplicate_groups=0,
        screening_configured=True,
        missing_pdfs=0,
        to_screen_title_abstract=0,
        to_screen_full_text=0,
        full_texts_without_pdf=0,
        conflicts=0,
        undecided=0,
        in_scope=0,
        outside=0,
        extraction=stage(),
        quality=stage(),
        checking_duplicates=False,
        quality_tool_fits=None,
    )
    return replace(base, **over)


def pick(f: OverviewFacts) -> tuple[str, str, int | None] | None:
    action = choose_next_action(f)
    return None if action is None else (action.label_key, action.href, action.count)


#: The project's life in order: each row opens when everything of the rows above it is done.
MANAGER_STEPS: list[tuple[dict[str, Any], tuple[str, str, int | None]]] = [
    ({"total_references": 0}, ("import_references", "?tab=articles", None)),
    (
        {"duplicate_groups": 7},
        ("compare_duplicates", "?tab=screening&screeningTab=duplicates", 7),
    ),
    ({"screening_configured": False}, ("set_up_screening", _TA, None)),
    ({"missing_pdfs": 2}, ("attach_missing_pdfs", _MISSING, 2)),
    (
        {"extraction": stage(templates=0)},
        ("set_up_extraction", "?tab=extraction&extractionTab=configuration", 5),
    ),
    (
        {"extraction": stage(templates=0, unpublished_form=True)},
        ("publish_form", "?tab=extraction&extractionTab=configuration", None),
    ),
    ({"extraction": stage(published=2, yours=2)}, ("extract_reports", _EXTRACTION, 2)),
    ({"extraction": stage(published=2, to_publish=3)}, ("publish_extraction", _EXTRACTION, 3)),
    (
        {"quality": stage(templates=0)},
        ("choose_quality_tool", "?tab=quality", 5),
    ),
    ({"quality": stage(published=2, yours=3)}, ("assess_reports", _QUALITY, 3)),
    ({"quality": stage(published=4, to_publish=1)}, ("publish_quality", _QUALITY, 1)),
    ({}, ("open_reporting", "?tab=prisma", 5)),
]
#: Five included reports, all published in both stages.
_DONE = {"in_scope": 5, "extraction": stage(published=5), "quality": stage(published=5)}


@pytest.mark.parametrize("step", range(len(MANAGER_STEPS)))
def test_a_manager_gets_the_first_open_step_and_earlier_ones_win(step: int) -> None:
    # Arbitration and screening roles off so only the manager table applies.
    over, expected = MANAGER_STEPS[step]
    alone = facts(can_review=False, can_arbitrate=False, **{**_DONE, **over})
    assert pick(alone) == expected
    with_later = {k: v for later, _ in reversed(MANAGER_STEPS[step:]) for k, v in later.items()}
    assert pick(replace(alone, **with_later)) == expected


def test_eligibility_is_planned_before_screening_and_never_after_it_began() -> None:
    manager = facts(eligibility_planned=False, screening_configured=False, duplicate_groups=3)
    assert pick(manager) == ("plan_eligibility", "?tab=protocol&section=eligibility", None)
    # Somebody chose who decides, or answered a record: the way on is not held up.
    assert pick(replace(manager, screening_configured=True)) == (
        "compare_duplicates",
        "?tab=screening&screeningTab=duplicates",
        3,
    )


def test_what_everybody_finished_is_published_before_a_manager_goes_on_extracting() -> None:
    manager = facts(in_scope=5, extraction=stage(published=1, to_publish=1, yours=2))
    assert pick(manager) == ("publish_extraction", _EXTRACTION, 1)
    manager = replace(manager, extraction=stage(published=1, yours=2))
    assert pick(manager) == ("extract_reports", _EXTRACTION, 2)


def test_what_waits_for_a_colleague_is_no_step_of_a_manager() -> None:
    waiting = facts(in_scope=5, extraction=stage(published=1), quality=stage(yours=5))
    assert pick(waiting) == ("assess_reports", _QUALITY, 5)
    # No tool is asked for while data is missing: its step says that all of it is published.
    assert pick(replace(waiting, quality=stage(templates=0))) is None


def test_reporting_is_offered_only_when_nothing_of_the_project_is_open() -> None:
    done = facts(**_DONE)
    assert pick(done) == ("open_reporting", "?tab=prisma", 5)
    # A record still waits for somebody else.
    assert pick(replace(done, undecided=1)) is None
    # Nothing was included: there is nothing that is published.
    assert pick(replace(done, in_scope=0)) is None


def test_a_reviewer_screens_titles_then_full_texts_then_asks_for_the_pdfs() -> None:
    reviewer = facts(
        can_manage=False,
        can_arbitrate=False,
        to_screen_title_abstract=3,
        to_screen_full_text=2,
        full_texts_without_pdf=1,
        missing_pdfs=4,
    )
    assert pick(reviewer) == ("screen_title_abstract", _TA, 3)
    reviewer = replace(reviewer, to_screen_title_abstract=0)
    assert pick(reviewer) == ("screen_full_text", _FT, 2)
    # The count is that of the list the link opens.
    reviewer = replace(reviewer, to_screen_full_text=0)
    assert pick(reviewer) == ("attach_missing_pdfs", _MISSING, 4)


def test_a_reviewer_goes_on_to_the_reports_left_for_them_then_to_reporting() -> None:
    reviewer = facts(
        can_manage=False,
        can_arbitrate=False,
        in_scope=5,
        undecided=3,
        extraction=stage(published=1, yours=3),
        quality=stage(yours=5),
    )
    assert pick(reviewer) == ("extract_reports", _EXTRACTION, 3)
    reviewer = replace(reviewer, extraction=stage(published=1))
    assert pick(reviewer) == ("assess_reports", _QUALITY, 5)
    # Theirs is finished, the project is not.
    reviewer = replace(reviewer, quality=stage())
    assert pick(reviewer) is None
    assert pick(replace(reviewer, undecided=0, **_DONE)) == ("open_reporting", "?tab=prisma", 5)


def test_while_nobody_chose_who_decides_a_manager_starts_and_a_reviewer_screens() -> None:
    fresh = facts(screening_configured=False, to_screen_title_abstract=9, duplicate_groups=2)
    assert pick(fresh) == ("compare_duplicates", "?tab=screening&screeningTab=duplicates", 2)
    assert pick(replace(fresh, duplicate_groups=0)) == ("set_up_screening", _TA, None)
    reviewer = replace(fresh, can_manage=False, can_arbitrate=False, duplicate_groups=0)
    assert pick(reviewer) == ("screen_title_abstract", _TA, 9)


def test_a_reviewer_who_is_not_a_manager_never_gets_a_manager_step() -> None:
    reviewer = facts(
        can_manage=False,
        can_arbitrate=False,
        total_references=0,
        eligibility_planned=False,
        missing_pdfs=4,
    )
    assert pick(reviewer) is None


def test_who_may_compare_the_answers_publishes_without_being_a_manager() -> None:
    consensus = facts(
        can_manage=False,
        in_scope=5,
        extraction=stage(to_publish=3, yours=1),
        quality=stage(yours=2),
    )
    assert pick(consensus) == ("publish_extraction", _EXTRACTION, 3)
    assert pick(replace(consensus, extraction=stage())) == ("assess_reports", _QUALITY, 2)
    # A reviewer is told of the articles being compared, and cannot publish them.
    reviewer = replace(consensus, can_arbitrate=False)
    assert pick(reviewer) == ("extract_reports", _EXTRACTION, 1)
    assert pick(replace(reviewer, extraction=stage(to_publish=3), quality=stage())) is None


def test_conflicts_come_before_the_callers_own_queue() -> None:
    consensus = facts(can_manage=False, can_review=False, conflicts=3, to_screen_title_abstract=5)
    assert pick(consensus) == ("resolve_conflicts", _SECOND_LOOK, 3)
    reviewer = replace(consensus, can_review=True, can_arbitrate=False)
    assert pick(reviewer) == ("resolve_conflicts", _SECOND_LOOK, 3)


def test_personal_work_outranks_a_manager_step() -> None:
    manager = facts(
        can_arbitrate=False, missing_pdfs=4, duplicate_groups=3, to_screen_title_abstract=2
    )
    assert pick(manager) == ("screen_title_abstract", _TA, 2)


def test_a_viewer_gets_no_action_whatever_the_project_needs() -> None:
    viewer = facts(
        can_manage=False,
        can_review=False,
        can_arbitrate=False,
        total_references=0,
        to_screen_title_abstract=5,
        conflicts=2,
    )
    assert pick(viewer) is None
    assert pick(replace(viewer, total_references=10, conflicts=0, **_DONE)) is None


def test_every_action_key_has_one_href_and_every_href_names_a_valid_tab() -> None:
    assert set(HREFS) == set(get_args(OverviewActionKey))
    for href in HREFS.values():
        assert href.startswith("?"), href
        assert parse_qs(href[1:])["tab"][0] in _TABS, href


def test_nobody_is_sent_to_screening_while_duplicates_are_looked_for() -> None:
    fresh = facts(screening_configured=False, to_screen_title_abstract=9)
    assert pick(fresh) == ("set_up_screening", _TA, None)
    checking = replace(fresh, checking_duplicates=True)
    assert pick(checking) is None
    assert pick(replace(checking, duplicate_groups=2)) is None
    reviewer = replace(checking, can_manage=False, screening_configured=True)
    assert pick(reviewer) is None
    assert pick(replace(reviewer, to_screen_title_abstract=0, to_screen_full_text=1)) is None
    # What no duplicate can change goes on.
    assert pick(replace(checking, eligibility_planned=False)) == (
        "plan_eligibility",
        "?tab=protocol&section=eligibility",
        None,
    )
    assert pick(replace(reviewer, conflicts=1)) == ("resolve_conflicts", _SECOND_LOOK, 1)


def test_without_a_quality_tool_for_the_type_of_review_the_next_step_is_reporting() -> None:
    extracted = facts(in_scope=5, extraction=stage(published=5), quality=stage(templates=0))
    assert pick(extracted) == ("choose_quality_tool", "?tab=quality", 5)
    assert pick(replace(extracted, quality_tool_fits=True)) == (
        "choose_quality_tool",
        "?tab=quality",
        5,
    )
    none_fits = replace(extracted, quality_tool_fits=False)
    assert pick(none_fits) == ("open_reporting", "?tab=prisma", 5)
    assert pick(replace(none_fits, extraction=stage(published=4))) is None
    # A tool was chosen all the same: its articles are assessed first.
    chosen = replace(none_fits, quality=stage(yours=5))
    assert pick(chosen) == ("assess_reports", _QUALITY, 5)
    assert pick(replace(chosen, quality=stage())) is None


def test_what_was_selected_outside_prumo_comes_after_the_included_ones_of_each_stage() -> None:
    f = facts(
        in_scope=5,
        outside=2,
        extraction=stage(published=4, yours=1, outside=reports(yours=1, to_publish=1)),
        quality=stage(templates=0),
    )
    assert pick(f) == ("extract_reports", _EXTRACTION, 1)
    f = replace(f, extraction=stage(published=5, outside=reports(yours=1, to_publish=1)))
    assert pick(f) == ("publish_extraction", _EXTRACTION_OUTSIDE, 1)
    action = choose_next_action(f)
    assert action is not None and action.outside
    # Who may not compare the answers still has one to answer.
    reviewer = replace(f, can_manage=False, can_arbitrate=False)
    assert pick(reviewer) == ("extract_reports", _EXTRACTION_OUTSIDE, 1)
    # One waits for somebody else: no tool is asked for, and Reporting is not next.
    waiting = replace(f, extraction=stage(published=5, outside=reports(published=1)))
    assert pick(waiting) is None
    assert pick(replace(waiting, quality_tool_fits=False)) is None
    f = replace(f, extraction=stage(published=5, outside=reports(published=2)))
    assert pick(f) == ("choose_quality_tool", "?tab=quality", 7)
    f = replace(f, quality=stage(published=5, outside=reports(published=1, yours=1)))
    assert pick(f) == ("assess_reports", _QUALITY_OUTSIDE, 1)
    f = replace(f, quality=stage(published=5, outside=reports(published=2)))
    assert pick(f) == ("open_reporting", "?tab=prisma", 7)


def test_with_every_article_selected_outside_prumo_nobody_is_asked_to_start_screening() -> None:
    f = facts(
        screening_configured=False,
        eligibility_planned=False,
        outside=10,
        extraction=stage(templates=0),
    )
    action = choose_next_action(f)
    assert action is not None
    assert (action.label_key, action.count, action.outside) == ("set_up_extraction", 10, True)
    # One record more, and it is to be screened.
    f = replace(f, live_references=11)
    assert pick(f) == ("plan_eligibility", "?tab=protocol&section=eligibility", None)
    assert pick(replace(f, eligibility_planned=True)) == ("set_up_screening", _TA, None)


def test_reporting_waits_for_screening_to_start_while_an_article_is_still_to_be_screened() -> None:
    """Until somebody chose who decides, a project with such an article has records without an
    outcome, also where ``undecided`` counts none for the caller."""
    done = reports(published=2)
    f = facts(
        can_manage=False,
        screening_configured=False,
        live_references=7,
        outside=2,
        extraction=stage(outside=done),
        quality=stage(outside=done),
    )
    assert pick(f) is None
    assert pick(replace(f, can_review=False)) is None
    assert pick(replace(f, can_manage=True)) == ("set_up_screening", _TA, None)
    reporting = ("open_reporting", "?tab=prisma", 2)
    assert pick(replace(f, screening_configured=True)) == reporting
    assert pick(replace(f, live_references=2)) == reporting
