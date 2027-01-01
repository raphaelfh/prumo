"""Whom a run waits for (``expected_on_run``): one rule for every figure and question."""

from uuid import UUID, uuid4

import pytest

from app.repositories.extraction_reviewer_ready_repository import MemberOnRun
from app.services.extraction_reviewer_ready_service import expected_on_run

RUN, ARTICLE = uuid4(), uuid4()


def _member(role: str, *, ready: bool = False, answered: bool = False) -> MemberOnRun:
    return MemberOnRun(RUN, ARTICLE, uuid4(), role, ready, answered)


def _ids(
    members: list[MemberOnRun], *, caller: UUID | None = None, peers: bool = True
) -> set[UUID]:
    expected = expected_on_run(members, caller_id=caller or uuid4(), include_peers=peers)
    return {member.user_id for member in expected}


def test_reviewers_are_expected_and_idle_managers_are_not() -> None:
    reviewers = [_member("reviewer"), _member("reviewer", ready=True)]
    others = [_member("manager"), _member("consensus"), _member("viewer", answered=True)]
    assert _ids(reviewers + others) == {r.user_id for r in reviewers}


@pytest.mark.parametrize("role", ["manager", "consensus"])
@pytest.mark.parametrize("did", ["ready", "answered"])
def test_somebody_else_counts_once_they_did_something(role: str, did: str) -> None:
    reviewer, other = _member("reviewer"), _member(role, **{did: True})
    assert _ids([reviewer, other]) == {reviewer.user_id, other.user_id}


def test_a_blinded_person_is_told_of_no_manager_but_themselves() -> None:
    reviewer = _member("reviewer")
    mine, theirs = _member("manager", answered=True), _member("manager", ready=True)
    team = [reviewer, mine, theirs]
    assert _ids(team, caller=reviewer.user_id, peers=False) == {reviewer.user_id}
    assert _ids(team, caller=mine.user_id, peers=False) == {reviewer.user_id, mine.user_id}


def test_with_no_reviewer_the_managers_are_expected() -> None:
    managers = [_member("manager"), _member("manager")]
    team = [*managers, _member("consensus"), _member("viewer")]
    assert _ids(team, peers=False) == {m.user_id for m in managers}
