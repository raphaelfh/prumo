"""Key terms over HTTP, on real Postgres: whose words a person gets, and what they may change.

Ana and Bia are two reviewers. What Ana adds must not reach Bia, in any form, before the
record it was added beside is revealed to her.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import Engine, event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.main import app
from app.models.screening import FULL_TEXT
from app.repositories.screening_term_repository import ScreeningTermRepository
from app.schemas.screening_terms import KeyTermAdd, KeyTermUse
from app.services import screening_term_service as service
from app.services.protocol_facts_service import criterion_id
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    move_article,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
ADULTS, RATS = criterion_id("include", "Adults who had a stroke"), criterion_id("exclude", "Rats")


@dataclass
class _Scene:
    db: AsyncSession
    project_id: UUID
    ana: UUID
    bia: UUID
    articles: list[UUID]
    records: list[UUID]

    def url(self, record: UUID | None = None) -> str:
        if record is None:
            return f"/api/v1/projects/{self.project_id}/screening/terms"
        return f"/api/v1/screening/assignments/{record}/terms"

    async def ask(
        self, who: UUID, method: str, path: str, body: dict[str, Any] | None = None
    ) -> Response:
        try:
            async with client_as(str(who), self.db) as client:
                return await client.request(method, path, json=body)
        finally:
            app.dependency_overrides.clear()

    async def read(self, who: UUID, record: UUID | None = None) -> dict[str, Any]:
        answer = await self.ask(who, "GET", self.url(record))
        assert answer.status_code == 200, answer.text
        return answer.json()["data"]

    async def words(self, who: UUID, record: UUID | None = None) -> list[str]:
        return [term["text"] for term in (await self.read(who, record))["terms"]]

    async def add(
        self, who: UUID, word: str, record: UUID | None = None, **target: Any
    ) -> dict[str, Any]:
        answer = await self.ask(who, "POST", self.url(record), {"text": word, **target})
        assert answer.status_code == 200, answer.text
        return answer.json()["data"]

    async def change(self, who: UUID, record: UUID | None = None, **body: Any) -> Response:
        return await self.ask(who, "POST", self.url(record) + "/changes", body)

    async def answer(self, who: UUID, record: UUID, value: str = "include", **at: Any) -> None:
        await add_decision(self.db, record, who, value, **at)

    async def both_answer(self, record: UUID, **at: Any) -> None:
        await self.answer(self.ana, record, **at)
        await self.answer(self.bia, record, **at)

    async def end_the_hold(self) -> None:
        await self.db.execute(
            text(
                "UPDATE public.screening_decisions d SET created_at = d.created_at "
                "- interval '10 minutes' FROM public.screening_assignments a "
                "WHERE a.id = d.assignment_id AND a.project_id = :pid"
            ),
            {"pid": str(self.project_id)},
        )

    async def protocol(self, **columns: Any) -> None:
        from app.models.project import Project

        project = await self.db.get(Project, self.project_id, populate_existing=True)
        for name, value in columns.items():
            setattr(project, name, value)
        await self.db.flush()

    async def kinds(self) -> list[str]:
        return [row.kind for row in await ScreeningTermRepository(self.db).rows(self.project_id)]


def _now() -> datetime:
    return datetime.now(UTC)


@pytest.fixture
async def scene(db_session: AsyncSession) -> _Scene:
    project_id = await make_project(db_session)
    ana = await add_member(db_session, project_id, "reviewer")
    bia = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(3)]
    records = await enroll_articles(db_session, project_id, articles, by=MANAGER)
    made = _Scene(db_session, project_id, ana, bia, articles, records)
    await made.protocol(
        eligibility_criteria={"inclusion": ["Adults who had a stroke"], "exclusion": ["Rats"]},
        picots_config_ai_review={"outcomes": {"description": "Death in the year after a stroke"}},
        review_keywords=["telehealth"],
    )
    return made


@pytest.fixture
async def pair(scene: _Scene) -> _Scene:
    await set_policy(scene.db, scene.project_id, title_abstract="two_people")
    return scene


@pytest.fixture
async def single(scene: _Scene) -> _Scene:
    await set_policy(scene.db, scene.project_id, title_abstract="one_person")
    return scene


PROTOCOL = ["Rats", "telehealth"]


# --- the protocol -------------------------------------------------------------------


async def test_the_protocol_gives_its_terms_and_stores_nothing(single: _Scene) -> None:
    read = await single.read(single.ana)
    assert [(c["id"], c["side"], c["text"], c["element"]) for c in read["criteria"]] == [
        (ADULTS, "include", "Adults who had a stroke", None),
        (RATS, "exclude", "Rats", None),
    ]
    assert [e["key"] for e in read["elements"]] == ["outcomes"]
    assert read["terms"][0] == {
        "id": None,
        "text": "Rats",
        "origin": "protocol",
        "criterion_id": RATS,
        "criterion_text": "Rats",
        "element": None,
        "mine": False,
        "added_by": None,
    }
    assert (read["hidden"], read["can_add"], read["own_until_answered"]) == ([], True, False)

    await single.protocol(review_keywords=["e-health"])
    assert await single.words(single.ana) == ["Rats", "e-health"]
    assert await single.kinds() == []


async def test_the_criteria_are_the_texts_of_the_other_reads(single: _Scene) -> None:
    await single.protocol(
        eligibility_criteria={"inclusion": ["Adults", "adults"], "exclusion": ["Rats", "Mice"]},
        picots_config_ai_review={
            "population": {"inclusion": ["Adults", "Stroke"], "exclusion": ["Mice"]},
            "outcomes": {"inclusion": ["Stroke"]},
        },
    )
    criteria = (await single.read(single.ana))["criteria"]
    base = f"/api/v1/projects/{single.project_id}/screening"
    records = (await single.ask(single.ana, "GET", f"{base}/records?phase=title_abstract")).json()
    config = (await single.ask(single.ana, "GET", f"{base}/config")).json()
    include = [c["text"] for c in criteria if c["side"] == "include"]
    exclude = [c["text"] for c in criteria if c["side"] == "exclude"]
    assert include == records["data"]["inclusion_criteria"] == ["Adults", "Stroke", "adults"]
    assert exclude == config["data"]["exclusion_reasons"] == ["Mice", "Rats"]


# --- blind: two people decide -------------------------------------------------------


async def test_a_word_reaches_the_colleague_only_when_the_record_is_revealed(pair: _Scene) -> None:
    first, second, third = pair.records
    other = await add_member(pair.db, pair.project_id, "reviewer")
    before = {at: await pair.read(pair.bia, at) for at in (None, first, second)}
    await pair.add(pair.ana, "ischaemia", first, criterion_id=ADULTS)
    assert await pair.words(pair.ana, second) == ["ischaemia", *PROTOCOL]

    async def nothing_told() -> None:
        for at, read in before.items():
            assert await pair.read(pair.bia, at) == read
        for who in (other, MANAGER):
            for at in (None, first, second):
                assert await pair.words(who, at) == PROTOCOL

    await nothing_told()
    await pair.answer(pair.bia, first, created_at=_now())
    await nothing_told()
    await pair.answer(pair.ana, first, created_at=_now())
    await nothing_told()  # held
    await pair.both_answer(second)
    await pair.end_the_hold()

    assert await pair.words(pair.bia) == PROTOCOL
    assert await pair.words(pair.bia, third) == PROTOCOL
    told = (await pair.read(pair.bia, first))["terms"][-1]
    assert told == {
        "id": None,
        "text": "ischaemia",
        "origin": "person",
        "criterion_id": ADULTS,
        "criterion_text": "Adults who had a stroke",
        "element": None,
        "mine": False,
        "added_by": "Screening Test User",
    }
    assert await pair.words(pair.bia, second) == [*PROTOCOL, "ischaemia"]


async def test_a_word_beside_a_waiting_record_shows_beside_no_revealed_one(pair: _Scene) -> None:
    waiting, revealed, _ = pair.records
    await pair.both_answer(revealed)
    before = await pair.read(pair.bia, revealed)
    await pair.add(pair.ana, "ischaemia", waiting)
    assert await pair.read(pair.bia, revealed) == before
    await pair.answer(pair.ana, waiting, "exclude")
    assert await pair.read(pair.bia, revealed) == before
    await pair.answer(pair.bia, waiting)  # a conflict, which both read
    for at in (waiting, revealed):
        assert await pair.words(pair.bia, at) == [*PROTOCOL, "ischaemia"]
    # Whoever did not answer reads no conflict, so nothing beside it either.
    other = await add_member(pair.db, pair.project_id, "reviewer")
    assert await pair.words(other, revealed) == PROTOCOL


async def test_a_word_added_without_a_record_shows_beside_a_revealed_one(pair: _Scene) -> None:
    waiting, revealed, _ = pair.records
    await pair.add(pair.ana, "ischaemia")
    await pair.both_answer(revealed)
    assert await pair.words(pair.bia) == PROTOCOL
    assert await pair.words(pair.bia, waiting) == PROTOCOL
    assert await pair.words(pair.bia, revealed) == [*PROTOCOL, "ischaemia"]


async def test_a_removal_and_a_restore_wait_like_an_add(pair: _Scene) -> None:
    waiting, revealed, _ = pair.records
    await pair.both_answer(revealed)
    seen = await pair.add(pair.ana, "ischaemia", revealed)
    gone = await pair.add(pair.ana, "infarct", revealed)
    await pair.change(pair.ana, revealed, kind="removed", term_id=gone["id"])
    before = await pair.read(pair.bia, revealed)
    assert [t["text"] for t in before["terms"]] == [*PROTOCOL, "ischaemia"]

    await pair.change(pair.ana, waiting, kind="removed", term_id=seen["id"])
    await pair.change(pair.ana, waiting, kind="restored", term_id=gone["id"])
    assert await pair.words(pair.ana, waiting) == ["infarct", *PROTOCOL]
    assert await pair.read(pair.bia, revealed) == before
    await pair.both_answer(waiting)
    assert await pair.words(pair.bia, revealed) == [*PROTOCOL, "infarct"]


async def test_a_term_in_sight_stays_when_it_is_added_again_beside_a_waiting_record(
    pair: _Scene,
) -> None:
    waiting, revealed, _ = pair.records
    await pair.both_answer(revealed)
    first = await pair.add(pair.ana, "ischaemia", revealed)
    assert await pair.add(pair.ana, "Ischemia", waiting) != first  # another spelling is a term
    assert await pair.add(pair.ana, "Ischaemia", waiting) == first
    assert await pair.words(pair.bia, revealed) == [*PROTOCOL, "ischaemia"]


async def test_the_colleague_adds_the_same_word_without_learning_of_it(pair: _Scene) -> None:
    first = pair.records[0]
    await pair.add(pair.ana, "ischaemia", first)
    mine = await pair.add(pair.bia, "ischaemia", first)
    assert (mine["mine"], mine["added_by"]) == (True, None)
    assert await pair.words(pair.bia, first) == ["ischaemia", *PROTOCOL]
    await pair.both_answer(first)
    assert await pair.words(pair.bia, first) == ["ischaemia", *PROTOCOL]  # once, their own


@contextmanager
def _statements() -> Iterator[list[str]]:
    seen: list[str] = []

    def note(_conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        seen.append(statement)

    event.listen(Engine, "before_cursor_execute", note)
    try:
        yield seen
    finally:
        event.remove(Engine, "before_cursor_execute", note)


async def test_the_read_runs_the_same_queries_with_and_without_a_colleagues_word(
    pair: _Scene,
) -> None:
    first = pair.records[0]
    for at in (None, first):
        with _statements() as without:
            await service.visible_terms(
                pair.db,
                project_id=pair.project_id,
                person_id=pair.bia,
                ref=await _ref(pair, at),
            )
        await pair.add(pair.ana, f"ischaemia {uuid4().hex[:8]}", first)
        with _statements() as with_it:
            await service.visible_terms(
                pair.db,
                project_id=pair.project_id,
                person_id=pair.bia,
                ref=await _ref(pair, at),
            )
        assert len(with_it) == len(without) > 5


async def _ref(scene: _Scene, record: UUID | None) -> Any:
    from app.services.screening_review_service import get_assignment_ref

    return None if record is None else await get_assignment_ref(scene.db, record)


async def test_a_conflict_shows_the_words_to_those_who_may_rule_on_it(pair: _Scene) -> None:
    record = pair.records[0]
    await pair.add(pair.ana, "ischaemia", record)
    await pair.answer(pair.ana, record, "include")
    await pair.answer(pair.bia, record, "exclude")
    arbitrator = await add_member(pair.db, pair.project_id, "consensus")
    third = await add_member(pair.db, pair.project_id, "reviewer")
    for who in (arbitrator, pair.bia):
        assert await pair.words(who, record) == [*PROTOCOL, "ischaemia"]
    assert await pair.words(third, record) == PROTOCOL

    # Who answered and may no longer review reads a conflict as any other waiting record.
    await pair.db.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(pair.bia)},
    )
    assert await pair.words(pair.bia, record) == PROTOCOL


async def test_a_record_that_left_hides_its_words_until_it_is_back(pair: _Scene) -> None:
    first, second, _ = pair.records
    await pair.add(pair.ana, "ischaemia", first)
    await pair.both_answer(first)
    await pair.both_answer(second)
    assert await pair.words(pair.bia, second) == [*PROTOCOL, "ischaemia"]

    elsewhere = await make_project(pair.db)
    await move_article(pair.db, pair.articles[0], elsewhere)
    assert await pair.words(pair.bia, second) == PROTOCOL
    await move_article(pair.db, pair.articles[0], pair.project_id)
    assert await pair.words(pair.bia, second) == [*PROTOCOL, "ischaemia"]
    await remove_duplicate(pair.db, pair.project_id, pair.articles[0], pair.articles[2])
    assert await pair.words(pair.bia, second) == PROTOCOL


async def test_a_word_beside_a_full_text_record_leaves_and_returns_with_it(scene: _Scene) -> None:
    await set_policy(
        scene.db, scene.project_id, title_abstract="two_people", full_text="two_people"
    )
    first, second, _ = scene.records
    await scene.both_answer(first)
    await scene.both_answer(second)
    (report,) = await enroll_articles(
        scene.db, scene.project_id, scene.articles[:1], by=MANAGER, phase=FULL_TEXT
    )
    await scene.add(scene.ana, "ischaemia", report)
    assert await scene.words(scene.bia, report) == PROTOCOL
    assert await scene.words(scene.bia, second) == PROTOCOL
    await scene.both_answer(report)
    assert await scene.words(scene.bia, report) == [*PROTOCOL, "ischaemia"]
    assert await scene.words(scene.bia, second) == [*PROTOCOL, "ischaemia"]

    await set_policy(scene.db, scene.project_id, title_abstract="two_people", at=_now())
    assert (await scene.ask(scene.bia, "GET", scene.url(report))).status_code == 404
    assert await scene.words(scene.bia, second) == PROTOCOL


async def test_a_deleted_record_leaves_its_word_as_one_without_a_record(pair: _Scene) -> None:
    first, second, _ = pair.records
    await pair.add(pair.ana, "ischaemia", first)
    await pair.both_answer(second)
    assert await pair.words(pair.bia, second) == PROTOCOL
    await pair.db.execute(
        text("DELETE FROM public.articles WHERE id = :id"), {"id": str(pair.articles[0])}
    )
    assert await pair.words(pair.bia, second) == [*PROTOCOL, "ischaemia"]


# --- one person decides, and changes ------------------------------------------------


async def test_one_person_decides_and_the_team_shares(single: _Scene) -> None:
    await single.add(single.ana, "ischaemia", single.records[0])
    viewer = await add_member(single.db, single.project_id, "viewer")
    for who in (single.bia, MANAGER, viewer):
        for at in (None, single.records[0], single.records[1]):
            assert await single.words(who, at) == [*PROTOCOL, "ischaemia"]


async def test_one_person_decides_and_a_record_that_left_keeps_its_words(single: _Scene) -> None:
    await single.add(single.ana, "ischaemia", single.records[0])
    await move_article(single.db, single.articles[0], await make_project(single.db))
    assert await single.words(single.bia) == [*PROTOCOL, "ischaemia"]


async def test_a_change_of_who_decides_counts_at_the_next_read(single: _Scene) -> None:
    first, second, _ = single.records
    await single.add(single.ana, "ischaemia", second)
    await set_policy(single.db, single.project_id, title_abstract="two_people", at=_now())
    read = await single.read(single.bia, first)
    assert [t["text"] for t in read["terms"]] == PROTOCOL and read["own_until_answered"]
    assert await single.words(single.bia) == PROTOCOL

    await single.add(single.ana, "infarct", first)
    await single.both_answer(first, created_at=_now())
    await set_policy(single.db, single.project_id, title_abstract="one_person", at=_now())
    # The answers may still be taken back, so what was done beside them waits.
    for at in (None, first, second):
        assert await single.words(single.bia, at) == [*PROTOCOL, "ischaemia"]
    await single.end_the_hold()
    assert await single.words(single.bia) == [*PROTOCOL, "ischaemia", "infarct"]


async def test_nobody_chose_yet_reads_as_two_people(scene: _Scene) -> None:
    await scene.add(scene.ana, "ischaemia")
    read = await scene.read(scene.bia, scene.records[0])
    assert [t["text"] for t in read["terms"]] == PROTOCOL and read["own_until_answered"]


async def test_two_people_in_one_phase_blind_both(scene: _Scene) -> None:
    await set_policy(
        scene.db, scene.project_id, title_abstract="one_person", full_text="two_people"
    )
    await scene.add(scene.ana, "ischaemia")
    assert await scene.words(scene.bia) == PROTOCOL


# --- who may, and what is refused ---------------------------------------------------


async def test_a_viewer_reads_and_writes_nothing(single: _Scene) -> None:
    viewer = await add_member(single.db, single.project_id, "viewer")
    mine = await single.add(single.ana, "ischaemia")
    record = single.records[0]
    assert (await single.read(viewer))["can_add"] is False
    for at in (None, record):
        added = await single.ask(viewer, "POST", single.url(at), {"text": "word"})
        changed = await single.change(viewer, at, kind="removed", term_id=mine["id"])
        assert (added.status_code, changed.status_code) == (403, 403)
    outsider = SEED.outsider_profile
    for at in (None, record):
        assert (await single.ask(outsider, "GET", single.url(at))).status_code == 403


async def test_a_lost_role_ends_the_writes_and_keeps_the_words(single: _Scene) -> None:
    mine = await single.add(single.ana, "ischaemia")
    await single.db.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(single.ana)},
    )
    refused = await single.change(single.ana, kind="removed", term_id=mine["id"])
    assert refused.status_code == 403
    read = await single.read(single.ana)
    assert (read["terms"][0]["mine"], read["can_add"]) == (True, False)


async def test_missing_foreign_and_a_colleagues_term_are_one_404(single: _Scene) -> None:
    theirs = await single.add(single.ana, "ischaemia")
    other_project = await make_project(single.db, manager=single.bia)
    path = f"/api/v1/projects/{other_project}/screening/terms"
    foreign = (await single.ask(single.bia, "POST", path, {"text": "elsewhere"})).json()["data"]
    answers = [
        await single.change(single.bia, kind=kind, term_id=term_id)
        for kind in ("removed", "restored")
        for term_id in (str(uuid4()), theirs["id"], foreign["id"])
    ]
    assert {a.status_code for a in answers} == {404}
    assert len({str(a.json()["error"]) for a in answers}) == 1


async def test_one_word_is_one_term(single: _Scene) -> None:
    first = await single.add(single.ana, "Usual care", criterion_id=ADULTS)
    assert await single.add(single.ana, "  usual-care, ", criterion_id=ADULTS) == first
    assert (await single.add(single.ana, "usual care"))["id"] != first["id"]
    assert (await single.add(single.ana, "usual care", criterion_id=RATS))["id"] != first["id"]
    by_element = await single.add(single.ana, "usual care", element="outcomes")
    assert (by_element["element"], by_element["criterion_id"]) == ("outcomes", None)
    assert by_element["criterion_text"]
    assert await single.kinds() == ["added"] * 4


async def test_requests_at_the_same_moment_are_stored_once(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    async with throwaway_project(session_factory) as project_id:

        async def add() -> UUID | None:
            async with session_factory() as db:
                term = await service.add_term(
                    db,
                    project_id=project_id,
                    person_id=MANAGER,
                    ref=None,
                    body=KeyTermAdd(text="usual care"),
                )
                await db.commit()
                return term.id

        ids = await asyncio.gather(*(add() for _ in range(4)))
        assert len(set(ids)) == 1
        async with session_factory() as db:
            assert len(await ScreeningTermRepository(db).rows(project_id)) == 1

        async def remove() -> None:
            async with session_factory() as db:
                await service.change_term(
                    db,
                    project_id=project_id,
                    person_id=MANAGER,
                    ref=None,
                    change=KeyTermUse(kind="removed", term_id=ids[0]),
                )
                await db.commit()

        await asyncio.gather(*(remove() for _ in range(4)))
        async with session_factory() as db:
            rows = await ScreeningTermRepository(db).rows(project_id)
        assert [row.kind for row in rows] == ["added", "removed"]


@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        ({"text": "word", "criterion_id": ADULTS, "element": "outcomes"}, 422, None),
        ({"text": "word", "element": "no such element"}, 422, None),
        ({"text": "word", "more": 1}, 422, None),
        ({"text": "nul\x00"}, 422, None),
        ({"text": "x"}, 422, "VALIDATION_ERROR"),
        ({"text": " -- "}, 422, "VALIDATION_ERROR"),
        ({"text": "+/-"}, 422, "VALIDATION_ERROR"),
        ({"text": "\u0e34\u0e35"}, 422, "VALIDATION_ERROR"),  # vowel signs without a letter
        ({"text": "one two three four five six seven eight nine"}, 422, "VALIDATION_ERROR"),
        ({"text": "word " * 17}, 422, "VALIDATION_ERROR"),
        ({"text": "word", "criterion_id": "1-0000000000000000"}, 409, "CRITERION_CHANGED"),
        ({"text": "word", "element": "timing"}, 409, "CRITERION_CHANGED"),
    ],
)
async def test_what_cannot_be_added(
    single: _Scene, body: dict[str, Any], status: int, code: str | None
) -> None:
    for at in (None, single.records[0]):
        answer = await single.ask(single.ana, "POST", single.url(at), body)
        assert answer.status_code == status, answer.text
        if code:
            assert answer.json()["error"]["code"] == code
    assert await single.kinds() == []


async def test_a_word_is_kept_as_it_reads(single: _Scene) -> None:
    added = await single.add(single.ana, ' "usual\u00ad\n  care\u202e", ')
    assert added["text"] == "usual care"
    # A vowel sign at the end is part of the word.
    assert (await single.add(single.ana, "\u0915\u0940."))["text"] == "\u0915\u0940"
    # One that lost its letter is not.
    assert (await single.add(single.ana, "\u0e34\u0e14\u0e35"))["text"] == "\u0e14\u0e35"


async def test_punctuation_between_the_words_makes_another_term(single: _Scene) -> None:
    dose = await single.add(single.ana, "2.5 mg.")
    assert dose["text"] == "2.5 mg"
    assert await single.add(single.ana, "2.5-MG") == dose
    kept = [dose["id"]]
    for other in ("2 5 mg", "2. 5 mg", "diabetes, type 2", "diabetes type 2"):
        kept.append((await single.add(single.ana, other))["id"])
    assert await single.add(single.ana, "Diabetes,type 2")  # the space beside it does not count
    assert len(set(kept)) == 5
    assert await single.kinds() == ["added"] * 5


async def test_a_record_that_is_not_live_is_404(single: _Scene) -> None:
    record = single.records[0]
    mine = await single.add(single.ana, "ischaemia")
    await move_article(single.db, single.articles[0], await make_project(single.db))
    answers = [
        await single.ask(single.ana, "GET", single.url(record)),
        await single.ask(single.ana, "POST", single.url(record), {"text": "word"}),
        await single.change(single.ana, record, kind="removed", term_id=mine["id"]),
        await single.ask(single.ana, "GET", single.url(uuid4())),
    ]
    assert {a.status_code for a in answers} == {404}
    assert await single.kinds() == ["added"]


# --- removing and hiding ------------------------------------------------------------


async def test_a_removed_term_comes_back_as_the_same_one(single: _Scene) -> None:
    mine = await single.add(single.ana, "ischaemia", criterion_id=ADULTS)
    for _ in range(2):
        gone = await single.change(single.ana, kind="removed", term_id=mine["id"])
        assert [t["text"] for t in gone.json()["data"]["terms"]] == PROTOCOL
    assert await single.words(single.bia) == PROTOCOL
    for _ in range(2):
        back = await single.change(single.ana, kind="restored", term_id=mine["id"])
        assert back.json()["data"]["terms"][0] == mine
    await single.change(single.ana, kind="removed", term_id=mine["id"])
    assert await single.add(single.ana, "ischaemia", criterion_id=ADULTS) == mine
    assert await single.kinds() == ["added", "removed", "restored", "removed", "restored"]


async def test_hiding_is_for_the_person_alone(single: _Scene) -> None:
    await single.add(single.ana, "ischaemia", criterion_id=ADULTS)
    rats = {"text": "rats", "criterion_id": RATS}
    for _ in range(2):
        answer = await single.change(single.bia, kind="hidden", **rats)
        assert answer.status_code == 200, answer.text
    hidden = await single.change(single.bia, kind="hidden", text="ischaemia", criterion_id=ADULTS)
    read = hidden.json()["data"]
    assert [t["text"] for t in read["terms"]] == ["telehealth"]
    assert [(h["text"], h["criterion_id"], h["criterion_text"]) for h in read["hidden"]] == [
        ("Rats", RATS, "Rats"),
        ("ischaemia", ADULTS, "Adults who had a stroke"),
    ]
    assert await single.words(single.ana) == ["ischaemia", *PROTOCOL]
    for _ in range(2):
        shown = await single.change(single.bia, kind="shown", **rats)
        assert [t["text"] for t in shown.json()["data"]["terms"]] == PROTOCOL
    assert await single.kinds() == ["added", "hidden", "hidden", "shown"]


async def test_only_what_is_shown_can_be_hidden(pair: _Scene) -> None:
    first = pair.records[0]
    await pair.add(pair.ana, "ischaemia", first)
    refused = [
        await pair.change(pair.bia, at, kind=kind, text=word)
        for at in (None, first)
        for kind in ("hidden", "shown")
        for word in ("ischaemia", "never added", "rats", "--")
    ]
    assert {a.status_code for a in refused} == {404}
    assert len({str(a.json()["error"]) for a in refused}) == 1


async def test_hiding_an_abbreviation_leaves_the_word(single: _Scene) -> None:
    await single.protocol(review_keywords=["AIDS", "aids"])
    hidden = await single.change(single.ana, kind="hidden", text="aids")
    assert [t["text"] for t in hidden.json()["data"]["terms"]] == ["Rats", "AIDS"]


async def test_a_reworded_criterion_keeps_its_terms_with_the_old_words(single: _Scene) -> None:
    mine = await single.add(single.ana, "ischaemia", criterion_id=ADULTS)
    outcome = await single.add(single.ana, "mortality", element="outcomes")
    await single.protocol(
        eligibility_criteria={"inclusion": ["Adults after a stroke"]}, picots_config_ai_review={}
    )
    read = await single.read(single.ana)
    assert [mine, outcome] == read["terms"][:2]
    assert mine["criterion_text"] == "Adults who had a stroke"
    assert mine["criterion_id"] not in [c["id"] for c in read["criteria"]]
    # Undo still works for a term whose criterion is gone.
    await single.change(single.ana, kind="removed", term_id=mine["id"])
    back = await single.change(single.ana, kind="restored", term_id=mine["id"])
    assert back.json()["data"]["terms"][0] == mine


async def test_a_person_has_at_most_200_terms(single: _Scene) -> None:
    repository = ScreeningTermRepository(single.db)
    ids = [uuid4() for _ in range(200)]
    for at, term_id in enumerate(ids):
        await repository.add(
            project_id=single.project_id,
            person_id=single.ana,
            kind="added",
            term_id=term_id,
            term=f"word{at}",
            term_key=f"word{at}",
        )
    refused = await single.ask(single.ana, "POST", single.url(), {"text": "one more"})
    assert (refused.status_code, refused.json()["error"]["code"]) == (422, "VALIDATION_ERROR")
    assert "200" in refused.json()["error"]["message"]
    assert (await single.add(single.ana, "word0"))["id"] == str(ids[0])
    await single.change(single.ana, kind="removed", term_id=str(ids[0]))
    await single.add(single.ana, "one more")
    back = await single.change(single.ana, kind="restored", term_id=str(ids[0]))
    assert back.status_code == 422
    await single.add(single.bia, "her own")


async def test_a_deleted_colleague_leaves_a_term_without_a_name(single: _Scene) -> None:
    await single.add(single.ana, "ischaemia")
    await single.db.execute(
        text("DELETE FROM public.profiles WHERE id = :id"), {"id": str(single.ana)}
    )
    left = (await single.read(single.bia))["terms"][-1]
    assert (left["text"], left["mine"], left["added_by"]) == ("ischaemia", False, None)
