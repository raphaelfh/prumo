"""The rows of the amendments table: pure, over histories and marks built here."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, cast

import pytest

from app.models.project import Project
from app.models.protocol_mark import ProtocolMark
from app.repositories.protocol_version_repository import VersionFacts
from app.services.protocol_amendments import Amendments, amendments, versions_compared
from app.services.protocol_page_service import LiveState


def _at(day: int) -> datetime:
    return datetime(2027, 1, day, 12, tzinfo=UTC)


def _snap(title: str = "", **over: Any) -> dict[str, Any]:
    return {"review_title": title, "review_type": "interventional", **over}


def _version(number: int, *changed: str, day: int | None = None) -> VersionFacts:
    return VersionFacts(number, "edit", None, list(changed), _at(day or number))


def _mark(
    number: int,
    version: int,
    kind: str = "final",
    *,
    begun: bool = False,
    reason: str | None = None,
    day: int | None = None,
) -> ProtocolMark:
    return ProtocolMark(
        number=number,
        kind=kind,
        version=version,
        reason=reason,
        screening_begun=begun,
        created_at=_at(day or 20 + number),
    )


def _rows(
    stored: dict[int, dict[str, Any]],
    history: Sequence[VersionFacts],
    marks: Sequence[ProtocolMark],
    *,
    began: datetime | None = None,
    live: dict[str, Any] | None = None,
    stale: Sequence[str] = (),
    history_from: datetime | None = None,
) -> Amendments:
    state = LiveState(
        project=cast("Project", None),
        snapshot=live if live is not None else stored[max(stored)],
        latest=None,
        history=list(history),
        stale=list(stale),
        base_version=1,
    )
    # Only what the module asks for is handed over: a version it did not name is missing.
    asked = versions_compared(history, marks, began)
    return amendments(
        state,
        marks,
        began=began,
        stored={number: stored[number] for number in asked},
        history_from=history_from,
    )


_TITLE = "review_title"
_WHY = "review_rationale"
_FUNDING = "protocol_metadata.funding"


def test_one_row_per_changed_field_against_the_mark_before() -> None:
    stored = {
        1: _snap("a"),
        2: _snap("b", review_rationale="why"),
        3: _snap(
            "c",
            review_rationale="why",
            protocol_metadata={"funding": "grant"},
            picots_enabled=True,
        ),
    }
    history = [_version(1, _TITLE), _version(2, _TITLE, _WHY), _version(3, _TITLE, _FUNDING)]
    marks = [
        _mark(1, 1),
        _mark(2, 2, "amendment", reason="New evidence", begun=False),
        _mark(3, 3, "amendment", begun=True),
    ]

    found = _rows(stored, history, marks)

    assert [
        (r.number, r.key, r.before, r.after, r.before_version, r.after_version, r.reason, r.date)
        for r in found.rows
    ] == [
        (1, _TITLE, "a", "b", 1, 2, "New evidence", _at(22)),
        (1, _WHY, None, "why", 1, 2, "New evidence", _at(22)),
        # Against amendment 1: the rationale did not change again.
        (2, _TITLE, "b", "c", 2, 3, None, _at(23)),
    ]
    assert [r.screening_begun for r in found.rows] == [False, False, True]
    assert (found.began, found.recorded_from, found.start_lost) == (None, None, False)


def test_a_value_nobody_had_chosen_at_that_version_is_none() -> None:
    living = "protocol_metadata.is_living_review"
    stored = {
        1: _snap("a"),
        2: _snap("a", review_type="scoping", protocol_metadata={"is_living_review": True}),
        3: _snap("a", protocol_metadata={"is_living_review": False}),
    }
    history = [_version(1, _TITLE), _version(2, "review_type", living), _version(3, living)]
    marks = [_mark(1, 1), _mark(2, 2, "amendment"), _mark(3, 3, "amendment")]

    found = _rows(stored, history, marks)

    # At version 1 nobody had chosen the type or the flag; later both were chosen, so the
    # stored default and "off" then count.
    assert [(r.number, r.key, r.before, r.after) for r in found.rows] == [
        (1, "review_type", None, "scoping"),
        (1, living, None, True),
        (2, "review_type", "scoping", "interventional"),
        (2, living, True, False),
    ]


def test_only_the_chain_in_force_counts() -> None:
    stored = {1: _snap("a"), 2: _snap("b"), 3: _snap("c")}
    history = [_version(n, _TITLE) for n in (1, 2, 3)]
    marks = [_mark(1, 1), _mark(2, 1, "withdrawn"), _mark(3, 2), _mark(4, 3, "amendment")]

    found = _rows(stored, history, marks)

    assert [(r.number, r.before, r.after) for r in found.rows] == [(1, "b", "c")]
    assert versions_compared(history, marks, None) == {2, 3}
    assert _rows(stored, history, marks[:2]).rows == ()  # withdrawn: no chain


@pytest.mark.parametrize(
    ("began", "start", "history_from", "recorded_from"),
    [
        pytest.param(_at(3), 2, _at(2), None, id="last-version-before"),
        pytest.param(_at(4), 4, _at(2), None, id="exactly-at"),
        pytest.param(_at(1), 2, _at(2), _at(2), id="none-that-old"),
        pytest.param(_at(1), 2, None, None, id="none-that-old-and-the-baseline-was-empty"),
    ],
)
def test_where_the_first_rows_start(
    began: datetime,
    start: int,
    history_from: datetime | None,
    recorded_from: datetime | None,
) -> None:
    stored = {n: _snap(f"t{n}") for n in (2, 4, 6, 8)}
    history = [_version(n, _TITLE) for n in (2, 4, 6, 8)]
    marks = [_mark(1, 8, begun=True)]

    found = _rows(stored, history, marks, began=began, history_from=history_from)

    assert [
        (r.number, r.before, r.after, r.before_version, r.after_version) for r in found.rows
    ] == [("before_final", f"t{start}", "t8", start, 8)]
    row = found.rows[0]
    assert (row.reason, row.screening_begun, row.date) == (None, True, _at(8))
    assert (found.began, found.recorded_from, found.start_lost) == (began, recorded_from, False)


def test_first_rows_are_net_and_dated_by_the_last_version_that_changed_the_field() -> None:
    stored = {
        1: _snap("a", review_rationale="why"),
        2: _snap("b", review_rationale="other"),
        3: _snap("c", review_rationale="other"),
        4: _snap("c", review_rationale="why"),  # changed and put back
        5: _snap("c", review_rationale="why", condition_studied="x"),
    }
    history = [
        _version(1, _TITLE),
        _version(2, _TITLE, _WHY),
        _version(3, _TITLE),
        _version(4, _WHY),
        _version(5, "condition_studied"),
    ]
    marks = [_mark(1, 5, begun=True)]

    found = _rows(stored, history, marks, began=_at(1))

    assert [(r.key, r.before, r.after, r.date) for r in found.rows] == [
        (_TITLE, "a", "c", _at(3)),
        ("condition_studied", None, "x", _at(5)),
    ]


def test_the_start_of_screening_is_gone_or_after_the_mark() -> None:
    stored = {1: _snap("a"), 2: _snap("b")}
    history = [_version(1, _TITLE), _version(2, _TITLE)]
    begun = [_mark(1, 2, begun=True, day=5)]

    for began in (None, _at(6)):
        found = _rows(stored, history, begun, began=began, history_from=_at(1))
        assert (found.rows, found.start_lost, found.began, found.recorded_from) == (
            (),
            True,
            None,
            None,
        )
    # The mark came before screening: nothing to look for, whatever began since.
    before = _rows(stored, history, [_mark(1, 2, day=5)], began=_at(6))
    assert before == Amendments((), None, None, False)


@pytest.mark.parametrize(
    "marks",
    [
        pytest.param([], id="never-marked"),
        pytest.param([_mark(1, 1), _mark(2, 1, "withdrawn")], id="withdrawn"),
    ],
)
def test_not_final_with_screening_begun_ends_at_the_live_text(marks: list[ProtocolMark]) -> None:
    stored = {1: _snap("a"), 2: _snap("b")}
    history = [_version(1, _TITLE), _version(2, _TITLE)]
    live = _snap("b", review_rationale="outside")

    found = _rows(stored, history, marks, began=_at(1), live=live, stale=[_WHY])

    assert [
        (r.number, r.key, r.before, r.after, r.date, r.after_version, r.screening_begun)
        for r in found.rows
    ] == [
        ("not_final", _TITLE, "a", "b", _at(2), 2, True),
        ("not_final", _WHY, None, "outside", None, None, True),
    ]
    assert [r.before_version for r in found.rows] == [1, 1]
    assert found.began == _at(1)
    assert _rows(stored, history, marks, began=None, live=live).rows == ()


def test_not_final_with_no_saved_version_has_no_rows() -> None:
    state = LiveState(cast("Project", None), _snap("a"), None, [], [], 1)

    assert versions_compared([], [], _at(1)) == set()
    assert amendments(state, [], began=_at(1), stored={}, history_from=None) == Amendments(
        (), _at(1), None, False
    )


def test_a_first_row_last_written_outside_prumo_has_no_date() -> None:
    stored = {
        1: _snap("a", review_rationale="why"),
        2: _snap("b", review_rationale="other"),
        3: _snap("c", review_rationale="more"),
    }
    history = [
        _version(1, _TITLE),
        VersionFacts(2, "external", None, [_TITLE, _WHY], _at(2)),
        _version(3, _WHY),  # a person wrote the rationale afterwards
    ]

    for marks in ([_mark(1, 3, begun=True)], []):
        found = _rows(stored, history, marks, began=_at(1))

        assert [(r.key, r.date, r.after_version) for r in found.rows] == [
            (_TITLE, None, 3),
            (_WHY, _at(3), 3),
        ]
    # An amendment is dated by its mark, whoever wrote the text.
    amended = _rows(stored, history, [_mark(1, 1), _mark(2, 2, "amendment")])
    assert [r.date for r in amended.rows] == [_at(22), _at(22)]


def test_a_first_row_blank_on_both_sides_is_left_out() -> None:
    stored = {1: _snap("a"), 2: _snap("a", review_rationale="   ")}
    history = [_version(1, _TITLE), _version(2, _WHY)]

    for marks in ([_mark(1, 2, begun=True)], []):
        assert _rows(stored, history, marks, began=_at(1)).rows == ()
    # A numbered amendment keeps its row.
    amended = _rows(stored, history, [_mark(1, 1), _mark(2, 2, "amendment")])
    assert [(r.number, r.key, r.before, r.after) for r in amended.rows] == [(1, _WHY, None, None)]
