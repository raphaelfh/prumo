"""A kept record whose removed copies were answered differently gets a second look.

The state is derived, so each test asks the reads and the services that decide what may be
done, never a stored flag.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.screening_repository import ScreeningRepository
from app.services.prisma_service import prisma_counts
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    load_assignments,
)
from app.services.screening_merged_answers import load_merged_answers
from app.services.screening_policy import load_policy
from app.services.screening_review_service import included_article_ids
from tests.integration.conftest import SEED
from tests.integration.helpers.outdated_statistics import (
    a_few_rows_known,
    outdated_statistics,
    rereads,
)
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.statement_limit import read_within
from tests.integration.test_duplicate_answers import JAN_1, _ok, _restore, _undo, _wait
from tests.integration.test_duplicate_answers import _answer as _settle
from tests.integration.test_reporting_methods import _facts
from tests.integration.test_screening_rethink import CHOICES

BOSS = SEED.primary_profile
REASON = "Wrong population"
OTHER_REASON = "Not ML"
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

Answer = tuple[str, str | None]
INCLUDE: Answer = ("include", None)
MAYBE: Answer = ("maybe", None)
EXCLUDE: Answer = ("exclude", REASON)


class World:
    """A project whose first person is a reviewer, with a manager and an outsider to the record."""

    def __init__(self, project_id: UUID, people: list[UUID]) -> None:
        self.project_id, self.people, self.records = project_id, people, 0

    @property
    def one(self) -> UUID:
        return self.people[0]


async def _world(db: AsyncSession, ta: str = "one_person", ft: str = "none") -> World:
    project_id = await make_project(db)
    people = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    await set_policy(db, project_id, title_abstract=ta, full_text=ft)
    return World(project_id, people)


async def _record(
    db: AsyncSession,
    world: World,
    *title_abstract: Answer,
    full_text: Sequence[Answer] | None = None,
) -> UUID:
    """An enrolled record with one answer per person; ``full_text`` not None sends it there.

    Each is newer than the last, so the one made first is kept.
    """
    world.records += 1
    article = await make_screening_article(
        db,
        world.project_id,
        title="A record",
        abstract="A",
        created_at=JAN_1 + timedelta(days=world.records),
    )
    phases = [(TITLE_ABSTRACT, title_abstract)]
    if full_text is not None:
        phases.append((FULL_TEXT, tuple(full_text)))
    for phase, answers in phases:
        (assignment,) = await enroll_articles(db, world.project_id, [article], by=BOSS, phase=phase)
        for person, (decision, reason) in zip(world.people, answers, strict=False):
            await add_decision(db, assignment, person, decision, reason=reason)
    return article


async def _verdict(
    db: AsyncSession, world: World, copy: UUID, kept: UUID, verdict: str = "duplicate"
) -> None:
    db.add(
        ArticleDuplicateVerdict(
            project_id=world.project_id,
            article_id=copy,
            kept_article_id=kept,
            verdict=verdict,
            basis="manual",
            decided_by=BOSS,
        )
    )
    await db.flush()


async def _snapshot(
    db: AsyncSession, world: World, article: UUID, phase: str = TITLE_ABSTRACT
) -> AssignmentSnapshot:
    policy = await load_policy(db, world.project_id)
    states = await assignment_states(db, project_id=world.project_id, phase=phase, policy=policy)
    return next(s for s in states.values() if s.article_id == article)


async def _seen(
    db: AsyncSession, world: World, article: UUID, phase: str = TITLE_ABSTRACT
) -> tuple[str, str | None, bool]:
    s = await _snapshot(db, world, article, phase)
    return s.state.phase, s.state.outcome and s.state.outcome.decision, s.copies_differ


async def _read(
    db: AsyncSession, user: UUID, world: World, article: UUID, phase: str = TITLE_ABSTRACT
) -> dict[str, Any]:
    assignment = (await _snapshot(db, world, article, phase)).assignment_id
    return _ok(await request(db, user, "GET", f"/api/v1/screening/assignments/{assignment}"))


async def _rule(
    db: AsyncSession,
    user: UUID,
    world: World,
    article: UUID,
    decision: Answer,
    phase: str = TITLE_ABSTRACT,
) -> dict[str, Any]:
    snapshot = await _snapshot(db, world, article, phase)
    body = {
        "ruled_on_decision_ids": [str(d.id) for d in snapshot.decisions],
        "decision": decision[0],
        "exclusion_reason": None,
    }
    path = f"/api/v1/screening/assignments/{snapshot.assignment_id}/arbitration"
    return _ok(await request(db, user, "POST", path, body))


async def _merge(db: AsyncSession, world: World, copy: UUID, kept: UUID) -> list[str]:
    """``S`` on the pair, over HTTP: its verdict ids."""
    await _wait(db, world.project_id, (copy, kept))
    return (await _settle(db, world.project_id, same=[copy]))["verdict_ids"]


# --- which answers differ -----------------------------------------------------------


@pytest.mark.parametrize("full_text", ["none", "one_person"])
@pytest.mark.parametrize("copy", [INCLUDE, MAYBE, EXCLUDE, None], ids=str)
@pytest.mark.parametrize("kept", [INCLUDE, MAYBE, EXCLUDE], ids=str)
async def test_the_title_abstract_table(
    db_session: AsyncSession, kept: Answer, copy: Answer | None, full_text: str
) -> None:
    world = await _world(db_session, ft=full_text)
    kept_id = await _record(db_session, world, kept)
    copy_id = await _record(db_session, world, *([copy] if copy else []))
    await _verdict(db_session, world, copy_id, kept_id)

    seen = await _seen(db_session, world, kept_id)

    if kept == MAYBE and full_text == "none":
        assert seen == ("conflict", None, False)  # its own Maybe already asks
    elif copy and (kept == EXCLUDE) != (copy == EXCLUDE):
        assert seen == ("conflict", None, True)
    else:
        assert seen == ("decided", kept[0], False)
    # Somebody can settle whatever waits: the person who answered, and a manager.
    if seen[0] == "conflict":
        for user in (world.one, BOSS):
            read = await _read(db_session, user, world, kept_id)
            assert (read["can_resolve"], read["can_change"]) == (True, False) or (
                kept == MAYBE and read["can_resolve"]
            )
        ruled = await _rule(db_session, world.one, world, kept_id, INCLUDE)
        assert (ruled["status"], ruled["copies_differ"]) == ("decided", False)


FT_ANSWERS: list[Answer] = [
    INCLUDE,
    EXCLUDE,
    ("exclude", OTHER_REASON),
    ("not_retrieved", None),
]


@pytest.mark.parametrize("copy", FT_ANSWERS, ids=str)
@pytest.mark.parametrize("kept", FT_ANSWERS, ids=str)
async def test_the_full_text_table(db_session: AsyncSession, kept: Answer, copy: Answer) -> None:
    world = await _world(db_session, ft="one_person")
    kept_id = await _record(db_session, world, INCLUDE, full_text=[kept])
    copy_id = await _record(db_session, world, INCLUDE, full_text=[copy])
    await _verdict(db_session, world, copy_id, kept_id)

    seen = await _seen(db_session, world, kept_id, FULL_TEXT)

    if kept == copy:
        assert seen == ("decided", kept[0], False)
        return
    assert seen == ("conflict", None, True)
    assert kept_id not in (await included_article_ids(db_session, world.project_id)).ids
    assert (await _read(db_session, world.one, world, kept_id, FULL_TEXT))["can_resolve"]
    ruled = await _rule(db_session, world.one, world, kept_id, INCLUDE, FULL_TEXT)
    assert ruled["outcome"]["decision"] == "include"
    assert (await included_article_ids(db_session, world.project_id)).ids == (kept_id,)


async def test_a_title_abstract_difference_stops_counting_at_full_text(
    db_session: AsyncSession,
) -> None:
    db = db_session
    world = await _world(db, ft="one_person")
    kept = await _record(db, world, INCLUDE, full_text=[INCLUDE])
    copy = await _record(db, world, EXCLUDE)
    await _verdict(db, world, copy, kept)

    assert await _seen(db, world, kept) == ("decided", "include", False)
    assert await _seen(db, world, kept, FULL_TEXT) == ("decided", "include", False)


async def test_a_kept_record_nobody_answered_goes_to_the_queue(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world), await _record(db, world, EXCLUDE)
    await _verdict(db, world, copy, kept)

    snapshot = await _snapshot(db, world, kept)

    assert (snapshot.state.phase, snapshot.decisions) == ("pending", ())


async def test_a_copy_speaks_through_its_ruling(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db, "two_people")
    kept = await _record(db, world, INCLUDE, INCLUDE)
    copy = await _record(db, world, INCLUDE, EXCLUDE)
    await _verdict(db, world, copy, kept)
    assert (await _seen(db, world, kept))[2] is True  # one of its two answers is on the other side

    ruled = await _record(db, world, INCLUDE, INCLUDE)
    copy = await _record(db, world, INCLUDE, EXCLUDE)
    await add_ruling(db, (await _snapshot(db, world, copy)).assignment_id, BOSS, "include")
    await _verdict(db, world, copy, ruled)
    assert (await _seen(db, world, ruled))[2] is False


async def test_a_chain_of_copies_speaks_to_the_record_that_stands(
    db_session: AsyncSession,
) -> None:
    db = db_session
    world = await _world(db)
    a, b = await _record(db, world, INCLUDE), await _record(db, world)
    c = await _record(db, world, EXCLUDE)
    await _verdict(db, world, c, b)
    assert await _seen(db, world, a) == ("decided", "include", False)
    await _verdict(db, world, b, a)

    assert await _seen(db, world, a) == ("conflict", None, True)
    await _rule(db, world.one, world, a, INCLUDE)
    assert await _seen(db, world, a) == ("decided", "include", False)

    # One step of the way was open when the next ruling was made.
    await _verdict(db, world, b, a, "distinct")
    await add_ruling(db, (await _snapshot(db, world, a)).assignment_id, BOSS, "include")
    await _verdict(db, world, b, a)
    assert await _seen(db, world, a) == ("conflict", None, True)


# --- what settles a difference ------------------------------------------------------


async def test_undo_of_the_merge_returns_the_first_state(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    before = await _seen(db, world, kept), await _seen(db, world, copy)

    verdicts = await _merge(db, world, copy, kept)
    assert (await _seen(db, world, kept))[2] is True
    _ok(await _undo(db, world.project_id, verdicts))

    assert (await _seen(db, world, kept), await _seen(db, world, copy)) == before


async def test_a_second_copy_after_the_ruling_asks_again(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept = await _record(db, world, INCLUDE)
    first, second = await _record(db, world, EXCLUDE), await _record(db, world, EXCLUDE)
    await _merge(db, world, first, kept)
    await _rule(db, world.one, world, kept, INCLUDE)
    assert await _seen(db, world, kept) == ("decided", "include", False)

    await _merge(db, world, second, kept)

    assert await _seen(db, world, kept) == ("conflict", None, True)


async def test_a_difference_settled_before_the_kept_record_was_merged_stays_settled(
    db_session: AsyncSession,
) -> None:
    """The ruling on the middle record settled its copy; only what that ruling says goes on."""
    db = db_session
    world = await _world(db)
    agrees, differs = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    for last, expected in (
        (agrees, ("decided", "include", False)),
        (differs, ("conflict", None, True)),
    ):
        middle, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
        await _verdict(db, world, copy, middle)
        await _rule(db, world.one, world, middle, INCLUDE)
        await _verdict(db, world, middle, last)
        assert await _seen(db, world, last) == expected

    # Ruled while the copy was not merged into it: that settled nothing.
    middle, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    await add_ruling(db, (await _snapshot(db, world, middle)).assignment_id, BOSS, "include")
    await _verdict(db, world, copy, middle)
    await _verdict(db, world, middle, agrees)
    assert await _seen(db, world, agrees) == ("conflict", None, True)


async def test_a_restore_that_is_taken_back_does_not_ask_again(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    await _merge(db, world, copy, kept)
    await _rule(db, world.one, world, kept, INCLUDE)

    _ok(await _undo(db, world.project_id, [await _restore(db, world.project_id, copy)]))

    assert await _seen(db, world, kept) == ("decided", "include", False)


async def test_a_ruling_made_while_the_copy_was_out_does_not_settle(
    db_session: AsyncSession,
) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    verdicts = await _merge(db, world, copy, kept)
    _ok(await _undo(db, world.project_id, verdicts))
    await add_ruling(db, (await _snapshot(db, world, kept)).assignment_id, BOSS, "include")

    await _verdict(db, world, copy, kept)

    assert await _seen(db, world, kept) == ("conflict", None, True)


async def test_an_answer_newer_than_the_ruling_asks_again(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    await _merge(db, world, copy, kept)
    await _rule(db, world.one, world, kept, INCLUDE)
    await _verdict(db, world, copy, kept, "distinct")
    now: datetime = (await db.execute(select(func.clock_timestamp()))).scalar_one()
    copy_assignment = (await _snapshot(db, world, copy)).assignment_id
    await add_decision(db, copy_assignment, world.one, "exclude", reason=REASON, created_at=now)
    await _verdict(db, world, copy, kept)

    assert await _seen(db, world, kept) == ("conflict", None, True)


# --- who learns of it ---------------------------------------------------------------


async def _reads(
    db: AsyncSession, world: World, kept: UUID, phase: str
) -> dict[str, tuple[int, str]]:
    """The blindness table of who decides, as the first person and as a manager read it."""
    project = f"/api/v1/projects/{world.project_id}"
    snapshot = await _snapshot(db, world, kept, phase)
    record = f"/api/v1/screening/assignments/{snapshot.assignment_id}"
    ruling = {
        "ruled_on_decision_ids": [str(d.id) for d in snapshot.decisions]
        or [str(snapshot.assignment_id)],
        "decision": "include",
    }
    calls: list[tuple[str, str, dict[str, Any] | None]] = [
        ("GET", record, None),
        *[
            ("GET", f"{project}/{path}", None)
            for path in (
                "screening/records",
                "screening/records?phase=title_abstract",
                "screening/records?phase=full_text",
                "screening/config",
                "screening/calibration",
                "prisma",
                "overview",
                "articles/scope",
                "reporting/methods",
            )
        ],
        *[
            ("POST", f"{project}/screening/policy/preview", {"title_abstract": a, "full_text": b})
            for a, b in CHOICES
        ],
    ]
    if snapshot.state.phase == "held":
        calls.append(("POST", f"{record}/decisions", {"decision": "include"}))
        calls.append(("POST", f"{record}/arbitration", ruling))
    seen = {}
    for user in (world.one, BOSS):
        for method, path, body in calls:
            response = await request(db, user, method, path, body)
            assert response.status_code < 500, response.text
            payload = response.json()
            payload.pop("trace_id", None)
            what = path.replace(str(world.project_id), "P").replace(
                str(snapshot.assignment_id), "A"
            )
            order: dict[str, str] = {}  # ids by first appearance: two projects compare
            flat = _UUID.sub(
                lambda m, order=order: order.setdefault(m[0], f"id{len(order)}"),
                json.dumps(payload),
            )
            flat = re.sub(r"\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)", "T", flat)
            seen[f"{user == BOSS} {method} {what} {body and sorted(body)} {len(seen)}"] = (
                response.status_code,
                flat,
            )
    return seen


@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
@pytest.mark.parametrize("answers", [0, 1, 2])
async def test_a_copys_answer_shows_nothing_before_two_people_have_settled(
    db_session: AsyncSession, answers: int, phase: str
) -> None:
    db = db_session
    now: datetime = (await db.execute(select(func.clock_timestamp()))).scalar_one()
    seen = []
    for copy_answer in ([], [INCLUDE], [EXCLUDE]):
        if phase == TITLE_ABSTRACT:
            world = await _world(db, "two_people")
            kept, copy = await _record(db, world), await _record(db, world, *copy_answer)
        else:
            world = await _world(db, "two_people", "two_people")
            kept = await _record(db, world, INCLUDE, INCLUDE, full_text=[])
            copy = await _record(db, world, INCLUDE, INCLUDE, full_text=copy_answer)
        assignment = (await _snapshot(db, world, kept, phase)).assignment_id
        for person in world.people[:answers]:
            await add_decision(db, assignment, person, "include", created_at=now)
        await _verdict(db, world, copy, kept)
        await db.commit()
        state = (await _snapshot(db, world, kept, phase)).state
        assert state.phase == ("held" if answers == 2 else "pending")
        seen.append(await _reads(db, world, kept, phase))

    absent, include, exclude = seen
    assert include == absent
    assert exclude == absent


async def test_only_who_may_settle_it_is_told(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db, "two_people")
    viewer = await add_member(db, world.project_id, "viewer")
    consensus = await add_member(db, world.project_id, "consensus")
    merged, copy = (
        await _record(db, world, INCLUDE, INCLUDE),
        await _record(db, world, EXCLUDE),
    )
    ordinary = await _record(db, world, INCLUDE, EXCLUDE)
    await _verdict(db, world, copy, merged)
    outsider = world.people[2]

    for user in (outsider, viewer):
        read, usual = [await _read(db, user, world, a) for a in (merged, ordinary)]
        assert read["copies_differ"] is False
        for field in ("status", "peer_decisions", "outcome", "can_resolve", "can_change"):
            assert read[field] == usual[field], field
    for user in (world.people[0], world.people[1], BOSS, consensus):
        read = await _read(db, user, world, merged)
        assert (read["copies_differ"], read["status"]) == (True, "conflict")
        assert (read["can_resolve"], read["can_change"]) == (True, False)
        usual = await _read(db, user, world, ordinary)
        assert usual["copies_differ"] is False
        assert str(copy) not in json.dumps(read)
        assert "exclude" not in {d["decision"] for d in read["peer_decisions"]}


# --- one state, whatever is loaded --------------------------------------------------


@pytest.mark.parametrize("answered_at_full_text", [True, False])
async def test_every_load_gives_one_title_abstract_state(
    db_session: AsyncSession, answered_at_full_text: bool
) -> None:
    db = db_session
    world = await _world(db, ft="one_person")
    kept = await _record(db, world, INCLUDE, full_text=[INCLUDE] if answered_at_full_text else [])
    await _verdict(db, world, await _record(db, world, EXCLUDE), kept)
    policy = await load_policy(db, world.project_id)
    assignment = (await _snapshot(db, world, kept)).assignment_id
    loads: list[dict[str, Any]] = [
        {"phase": TITLE_ABSTRACT},
        {"phase": FULL_TEXT},
        {"phase": FULL_TEXT, "every_phase": True},
        {"phase": TITLE_ABSTRACT, "assignment_ids": [assignment]},
    ]

    states = []
    for load in loads:
        loaded = await load_assignments(db, project_id=world.project_id, **load)
        states.append(loaded.states(TITLE_ABSTRACT, policy)[assignment])

    assert all(s == states[0] for s in states)
    assert states[0].copies_differ is not answered_at_full_text
    at_full_text = await assignment_states(
        db, project_id=world.project_id, phase=FULL_TEXT, policy=policy
    )
    # In Second look or in full text, never both.
    assert (kept in {s.article_id for s in at_full_text.values()}) is answered_at_full_text


async def _many_copies(db: AsyncSession) -> UUID:
    """10,000 answered records, 1,000 of them copies that a person merged."""
    world = await _world(db)
    ids = {"p": world.project_id, "one": world.one, "boss": BOSS}
    for statement in (
        "CREATE TEMP TABLE many ON COMMIT DROP AS SELECT n, gen_random_uuid() AS article "
        "FROM generate_series(1, 10000) n",
        "INSERT INTO articles (id, project_id, title) SELECT article, :p, 'T' || n FROM many",
        "INSERT INTO screening_decisions (assignment_id, reviewer_id, decision) "
        "SELECT id, :one, 'include' FROM screening_assignments WHERE project_id = :p",
        "INSERT INTO article_duplicate_verdicts "
        "(project_id, article_id, kept_article_id, verdict, basis, decided_by) "
        "SELECT :p, c.article, k.article, 'duplicate', 'manual', :boss "
        "FROM many c JOIN many k ON k.n = c.n - 1000 WHERE c.n BETWEEN 1001 AND 2000",
    ):
        wanted = {name: value for name, value in ids.items() if f":{name}" in statement}
        await db.execute(text(statement), wanted)
    return world.project_id


async def test_the_copies_are_read_fast_before_the_tables_are_analyzed(
    _engine: AsyncEngine,
) -> None:
    """Every read of a record asks this. With statistics that know nothing of the new rows, a
    read that joins the answers to the records compares each with every other (30 s).

    The statistics are made so: left to autovacuum, they are that bad in one run of many.
    """
    async with outdated_statistics(_engine, _many_copies) as (db, project_id):
        merged = await read_within(db, "1s", lambda: load_merged_answers(db, project_id))
        async with a_few_rows_known(_engine):
            again = await rereads(db, lambda: load_merged_answers(db, project_id))

    assert len(merged) == 1000
    assert again == []


async def test_the_states_are_read_fast_when_a_few_answers_are_known(_engine: AsyncEngine) -> None:
    """With two to twenty answers known, a lookup of the answers of a record read all 10,000
    each time. One record is no better: which answers are settled is asked of the project."""
    async with outdated_statistics(_engine, _many_copies) as (db, project_id):
        policy = await load_policy(db, project_id)
        phase = {"project_id": project_id, "phase": TITLE_ABSTRACT}
        live = await ScreeningRepository(db).live_assignment_ids_by_article(**phase)
        one = [next(iter(live.values()))]

        async with a_few_rows_known(_engine):
            every = await read_within(
                db, "2s", lambda: assignment_states(db, **phase, policy=policy), pauses=()
            )
            of_one = await read_within(
                db,
                "2s",
                lambda: assignment_states(db, **phase, policy=policy, assignment_ids=one),
                pauses=(),
            )

    assert set(every) == set(live.values())
    assert list(of_one) == one


# --- PRISMA and Methods -------------------------------------------------------------


async def test_prisma_adds_up_all_the_way(db_session: AsyncSession) -> None:
    db = db_session
    world = await _world(db)
    kept, copy = await _record(db, world, INCLUDE), await _record(db, world, EXCLUDE)
    before = await prisma_counts(db, world.project_id)

    verdicts = await _merge(db, world, copy, kept)
    merged = await prisma_counts(db, world.project_id)
    await _rule(db, world.one, world, kept, INCLUDE)
    ruled = await prisma_counts(db, world.project_id)
    _ok(await _undo(db, world.project_id, verdicts))
    undone = await prisma_counts(db, world.project_id)

    counts = (before, merged, ruled, undone)
    assert [c.invariant_violations for c in counts] == [[], [], [], []]
    assert [c.duplicates_removed for c in counts] == [0, 1, 1, 0]
    assert [c.screened for c in counts] == [2, 1, 1, 2]
    assert [c.screened_decided for c in counts] == [2, 0, 1, 2]


@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_methods_counts_what_was_decided_again(db_session: AsyncSession, phase: str) -> None:
    db = db_session
    world = await _world(db, "two_people", "two_people")

    async def record(*answers: Answer) -> UUID:
        if phase == TITLE_ABSTRACT:
            return await _record(db, world, *answers)
        return await _record(db, world, INCLUDE, INCLUDE, full_text=answers)

    again = await record(INCLUDE, INCLUDE)
    own = await record(INCLUDE, EXCLUDE)
    for kept in (again, own):
        await _verdict(db, world, await record(EXCLUDE), kept)
    waiting = (await _facts(db, world.project_id))[1]["data"][phase]
    assert (waiting["waiting"], waiting["settled_after_merge"]) == (2, 0)

    for kept in (again, own):
        await _rule(db, world.one, world, kept, INCLUDE, phase)

    facts = (await _facts(db, world.project_id))[1]["data"][phase]
    assert facts["settled_after_merge"] == 1
    assert (facts["settled_by_pair"], facts["settled_by_other"]) == (1, 0)
