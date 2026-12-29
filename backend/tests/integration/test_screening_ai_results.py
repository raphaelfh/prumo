"""Who is served an AI result, what the reply holds, and the mark that is stored before it."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

import app as app_package
from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    answer,
    ask_findings,
    code,
    findings,
    new_run,
    reading_project,
    ready_to_read,
    results,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
    views,
)
from tests.integration.helpers.ai_walk import OF_THE_AI, blanked, seen, walk, without_the_ai
from tests.integration.helpers.screening_ai_fixtures import (
    add_suggestion,
    add_view,
    make_run,
    request,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    move_article,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_identified_by_source import _statements

HIDDEN = {
    "state": "hidden",
    "why_not_scored": None,
    "outdated_by": None,
    "match": None,
    "above_line": None,
    "unfit": None,
}
QUOTE = {"source": "abstract", "start": 0, "end": 6, "text": "Adults"}


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _article(db: AsyncSession, assignment: UUID) -> UUID:
    stmt = select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == assignment)
    return (await db.execute(stmt)).scalar_one()


async def _undo(db: AsyncSession, who: UUID, project: UUID, read: dict[str, Any]) -> None:
    body = {"phase": "title_abstract", "decision_id": read["my_decision"]["id"]}
    response = await request(db, who, "POST", url(project, "undo"), body)
    assert response.status_code == 200, response.text


async def _state(db: AsyncSession, who: UUID, project: UUID, assignment: UUID) -> str:
    """Both requests say the same."""
    (listed,) = await results(db, who, project, assignment)
    opened = await findings(db, who, assignment)
    assert listed["state"] == opened["state"]
    return listed["state"]


# --- nothing tells before the answer ------------------------------------------------------

MARK_MATCH, MARK_QUOTE, MARK_SENTENCE = 37, "Zanzibar quote", "Zanzibar sentence"


async def _marked(db: AsyncSession, run: UUID, assignment: UUID, *, against: bool) -> None:
    quote = [{"source": "abstract", "start": 0, "end": 6, "text": MARK_QUOTE}]
    await store_reading(
        db,
        run,
        assignment,
        match=MARK_MATCH,
        verdicts=("not_met" if against else "met", "not_mentioned"),
        quotes=(quote, ()),
        sentence=MARK_SENTENCE,
    )


@pytest.mark.parametrize("decides", ["one_person", "two_people"])
async def test_no_response_holds_a_match_before_the_answer(
    db_session: AsyncSession, decides: str
) -> None:
    db = db_session
    project, (mine, theirs), run = await reading_project(db, [ABSTRACT, ABSTRACT], decides=decides)
    people = {role: await add_member(db, project, role) for role in ("reviewer", "viewer")}
    colleague = await add_member(db, project, "reviewer")
    people["manager"] = MANAGER
    await add_decision(db, theirs, colleague, "exclude")
    await db.commit()
    places = [
        {"project_id": project, "assignment_id": a, "article_id": await _article(db, a)}
        for a in (mine, theirs)
    ]

    async def replies() -> dict[tuple[str, int], dict[str, tuple[int, str]]]:
        return {
            (role, i): await walk(db, who, **place)
            for role, who in people.items()
            for i, place in enumerate(places)
        }

    await replies()  # what a first call stores (a key term of one's own) is there from now on
    before = await replies()
    await _marked(db, run, mine, against=True)
    await _marked(db, run, theirs, against=False)
    await db.commit()
    after = await replies()

    for who in before:
        was, is_now = without_the_ai(before[who]), without_the_ai(after[who])
        assert {r: (was[r], is_now[r]) for r in was if was[r] != is_now[r]} == {}, who
        for route, (_status, body) in after[who].items():
            assert "Zanzibar" not in body, (who, route)
            if route.startswith("POST") and route in OF_THE_AI and "reading" not in route:
                assert body == before[who][route][1], (who, route)


def _leaves(value: Any, key: str = "") -> list[tuple[str, Any]]:
    if isinstance(value, dict):
        return [leaf for k, v in value.items() for leaf in _leaves(v, k)]
    if isinstance(value, list):
        return [leaf for v in value for leaf in _leaves(v, key)]
    return [(key, value)]


@pytest.mark.parametrize("decides", ["one_person", "two_people"])
async def test_no_write_tells_that_the_ai_read_the_record(
    db_session: AsyncSession, decides: str
) -> None:
    """An answer, the same one again, another, a ruling and an undo, over twin projects."""
    db = db_session
    stories = []
    for with_ai in (False, True):
        project, (assignment,), run = await reading_project(db, [ABSTRACT], decides=decides)
        if with_ai:
            await _marked(db, run, assignment, against=False)
            await db.commit()
        record = f"/api/v1/screening/assignments/{assignment}"
        replies = []
        for body in (
            {"decision": "exclude"},
            {"decision": "exclude"},
            {"decision": "exclude", "exclusion_reason": "Not offered"},
        ):
            replies.append(await request(db, MANAGER, "POST", f"{record}/decisions", body))
        mine = replies[0].json()["data"]["my_decision"]["id"]
        ruling = {"ruled_on_decision_ids": [mine], "decision": "include", "seen_ruling_id": None}
        replies.append(await request(db, MANAGER, "POST", f"{record}/arbitration", ruling))
        undo = {"phase": "title_abstract", "decision_id": mine}
        replies.append(await request(db, MANAGER, "POST", url(project, "undo"), undo))
        replies.append(await request(db, MANAGER, "GET", record))
        stories.append([blanked(seen(r)) for r in replies])
    assert stories[0] == stories[1]
    assert [status for status, _ in stories[0]][:2] == [200, 200]


def test_the_result_rows_are_read_in_one_module() -> None:
    """So an export, a tool or a worker that wants one has to come through ``may_see``."""
    app = Path(app_package.__file__).parent
    names = re.compile(r"\b(ScreeningAiSuggestion|ScreeningAiView)\b")
    readers = {
        str(path.relative_to(app))
        for path in app.rglob("*.py")
        if "models" not in path.parts and names.search(path.read_text())
    }
    assert readers == {"repositories/screening_ai_repository.py"}
    askers = {
        read: {
            path.stem
            for path in (app / "services").rglob("*.py")
            if "ScreeningAiRepository" in path.read_text() and f".{read}(" in path.read_text()
        }
        for read in ("results", "words")
    }
    assert askers == {"results": {"screening_ai_results"}, "words": {"screening_ai_show"}}


# --- who may see --------------------------------------------------------------------------


async def test_who_may_see(db_session: AsyncSession) -> None:
    db = db_session
    one, records, run = await reading_project(db, [ABSTRACT] * 3)
    reviewer = await add_member(db, one, "reviewer")
    viewer = await add_member(db, one, "viewer")
    for record in records:
        await store_reading(db, run, record)
    answered, withdrawn, untouched = records
    await add_decision(db, answered, reviewer, "include")
    old = await add_decision(db, withdrawn, reviewer, "include")
    await withdraw_decision(db, withdrawn, reviewer, old)
    await db.commit()

    # One person: who ever answered it.
    table = {
        (reviewer, answered): "shown",
        (reviewer, withdrawn): "shown",
        (reviewer, untouched): "hidden",
        (MANAGER, answered): "hidden",
        (viewer, answered): "hidden",
    }
    for (who, record), state in table.items():
        assert await _state(db, who, one, record) == state

    # A viewer who answered while a reviewer.
    await db.execute(
        text("UPDATE public.project_members SET role='viewer' WHERE user_id=:u"), {"u": reviewer}
    )
    await db.commit()
    assert await _state(db, reviewer, one, answered) == "hidden"
    outsider = await request(
        db,
        await add_member(db, await make_project(db), "reviewer"),
        "POST",
        url(one, "ai/results"),
        {"phase": "title_abstract", "assignment_ids": [str(answered)]},
    )
    assert outsider.status_code == 403


async def test_two_people_see_it_once_their_row_is_decided_or_in_conflict(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 4, decides="two_people")
    first, second = [await add_member(db, project, "reviewer") for _ in range(2)]
    for record in records:
        await store_reading(db, run, record)
    agreed, differ, half, held = records
    for record, theirs in ((agreed, "include"), (differ, "exclude")):
        await add_decision(db, record, first, "include")
        await add_decision(db, record, second, theirs)
    await add_decision(db, half, first, "include")
    now = datetime.now(UTC)
    for who in (first, second):  # both answered just now
        await add_decision(db, held, who, "include", created_at=now)
    await db.commit()

    for who in (first, second):
        assert await _state(db, who, project, agreed) == "shown"
        assert await _state(db, who, project, differ) == "shown"
        assert await _state(db, who, project, half) == "hidden"
        assert await _state(db, who, project, held) == "hidden"
    # An arbitrator who never answered reads the conflict, and nothing of the AI.
    for record in records:
        assert await _state(db, MANAGER, project, record) == "hidden"

    # Both answered, and one person decides inside the five minutes: still held.
    assert (await save_choice(db, project, decides="one_person")).status_code == 200
    assert await _state(db, first, project, held) == "hidden"
    assert await _state(db, first, project, half) == "shown"
    assert await _state(db, second, project, half) == "hidden"


async def test_the_ai_turned_off_hides_every_result_and_keeps_the_marks(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    assert await _state(db, MANAGER, project, record) == "shown"
    marks = len(await views(db, project))
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    assert await _state(db, MANAGER, project, record) == "hidden"
    assert len(await views(db, project)) == marks == 2


async def test_hidden_not_read_and_waiting_read_the_same_for_an_unanswered_record(
    db_session: AsyncSession,
) -> None:
    db = db_session
    for decides in ("one_person", "two_people"):
        project, records, run = await reading_project(db, [ABSTRACT] * 3, decides=decides)
        me, colleague = [await add_member(db, project, "reviewer") for _ in range(2)]
        not_read, read, waits = records
        await store_reading(db, run, read)
        await store_reading(db, run, waits)
        if decides == "two_people":
            await add_decision(db, waits, colleague, "include")
        await db.commit()
        replies = []
        for record in (not_read, read, waits):
            for listed in (True, False):
                with _statements(db) as sent:
                    got = (
                        await results(db, me, project, record)
                        if listed
                        else await findings(db, me, record)
                    )
                replies.append((json.dumps(got).replace(str(record), "R"), len(sent)))
        assert len(set(replies[::2])) == 1
        assert len(set(replies[1::2])) == 1
        assert await results(db, me, project, read) == [{"assignment_id": str(read), **HIDDEN}]


async def test_the_colleague_side_of_two_people_never_changes_my_reply_before_my_row_does(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT], decides="two_people")
    me, colleague = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record)
    await db.commit()

    async def mine() -> tuple[Any, Any, str]:
        row = await request(db, me, "GET", f"/api/v1/screening/assignments/{record}")
        return (
            await results(db, me, project, record),
            await findings(db, me, record),
            row.json()["data"]["status"],
        )

    await answer(db, me, record, "include")
    alone = await mine()
    await answer(db, colleague, record, "exclude")
    assert await mine() == alone  # held
    assert alone[2] == "awaiting_others"
    assert await views(db, project) == []


# --- what the reply holds -------------------------------------------------------------------


async def test_the_findings_say_what_was_found_and_where(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    line = {"source": "language", "start": 0, "end": 13, "text": "Language: eng"}
    await store_reading(
        db,
        run,
        record,
        verdicts=("not_met", "unclear"),
        said=(None, "met"),
        quotes=([QUOTE, line], ()),
        sentence="Not about adults.",
        match=12,
    )
    await add_decision(db, record, MANAGER, "include")
    await db.commit()

    read = await findings(db, MANAGER, record)

    assert (read["state"], read["match"], read["sentence"]) == ("shown", 12, "Not about adults.")
    assert read["model"] == "GPT-5.6 Luna" and read["read_at"] is not None
    assert read["place"] is None  # one reading
    assert read["findings"] == [
        {
            "kind": "inclusion",
            "text": "Adults",
            "verdict": "not_met",
            "speaks_against": True,
            "quotes": [QUOTE, line | {"start": None, "end": None}],
        },
        {
            "kind": "exclusion",
            "text": "Animal study",
            "verdict": "unclear",
            "speaks_against": False,
            "quotes": [],
        },
    ]
    (listed,) = await results(db, MANAGER, project, record)
    assert listed == {
        "assignment_id": str(record),
        **HIDDEN,
        "state": "shown",
        "match": 12,
        "unfit": {"kind": "against", "criteria": ["Adults"]},
    }


@pytest.mark.parametrize(
    ("decision", "verdicts", "said", "unfit"),
    [
        ("exclude", ("met", "unclear"), (None, None), ("nothing_against", ["Animal study"])),
        ("exclude", ("met", "not_mentioned"), (None, None), ("nothing_against", [])),
        ("exclude", ("unclear", "not_mentioned"), ("not_met", None), None),
        ("exclude", ("unclear", "not_mentioned"), ("met", None), ("nothing_against", ["Adults"])),
        ("exclude", ("met", "met"), (None, None), None),
        ("maybe", ("met", "met"), (None, None), ("against", ["Animal study"])),
        ("include", ("met", "not_mentioned"), (None, None), None),
    ],
)
async def test_the_list_says_when_the_findings_do_not_fit_my_answer(
    db_session: AsyncSession,
    decision: str,
    verdicts: tuple[str, str],
    said: tuple[str | None, str | None],
    unfit: tuple[str, list[str]] | None,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record, verdicts=verdicts, said=said)
    await add_decision(db, record, MANAGER, decision)
    await db.commit()
    (listed,) = await results(db, MANAGER, project, record)
    assert listed["unfit"] == (unfit and {"kind": unfit[0], "criteria": unfit[1]})


async def test_a_record_not_read_or_not_scored_says_so_once_answered(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT, ABSTRACT, None])
    not_read, failed, empty = records
    await store_reading(db, run, failed, outcome="failed")
    await store_reading(db, run, empty, outcome="no_abstract")
    for record in records:
        await add_decision(db, record, MANAGER, "exclude")
    await db.commit()
    listed = await results(db, MANAGER, project, *records)
    assert [(r["state"], r["why_not_scored"]) for r in listed] == [
        ("not_read", None),
        ("not_scored", "failed"),
        ("not_scored", "no_abstract"),
    ]
    assert (await findings(db, MANAGER, empty))["why_not_scored"] == "no_abstract"
    assert await views(db, project) == []


async def test_an_outdated_reading_gives_its_words_and_no_number_in_the_list(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record, quotes=([QUOTE], ()), match=12, verdicts=("met", "met"))
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    article = await _article(db, record)
    await db.execute(
        text("UPDATE public.articles SET abstract = 'Now ' || abstract WHERE id = :a"),
        {"a": article},
    )
    await db.commit()

    (listed,) = await results(db, MANAGER, project, record)
    assert listed == {
        "assignment_id": str(record),
        **HIDDEN,
        "state": "outdated",
        "outdated_by": "text",
    }
    assert await views(db, project) == []
    opened = await findings(db, MANAGER, record)
    assert (opened["state"], opened["outdated_by"], opened["place"]) == ("outdated", "text", None)
    # The words stay; their place in the text of today is not known.
    assert opened["findings"][0]["quotes"] == [QUOTE | {"start": None, "end": None}]
    assert [v.what for v in await views(db, project)] == ["findings"]

    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    assert (await results(db, MANAGER, project, record))[0]["outdated_by"] == "criteria"
    # The words of then, not those of today.
    assert (await findings(db, MANAGER, record))["findings"][0]["text"] == "Adults"


async def test_new_criteria_alone_make_a_reading_outdated_and_the_newest_of_today_is_shown(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record, match=12)
    await store_reading(db, await new_run(db, project), record, match=34)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    (listed,) = await results(db, MANAGER, project, record)
    assert (listed["state"], listed["match"]) == ("shown", 34)

    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    (listed,) = await results(db, MANAGER, project, record)
    assert (listed["state"], listed["outdated_by"], listed["match"]) == (
        "outdated",
        "criteria",
        None,
    )


async def test_place_counts_the_lower_ones_from_twenty_readings_on(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 21)
    for i, record in enumerate(records[:19]):
        await store_reading(db, run, record, match=10 if i < 15 else 71)
    await store_reading(db, run, records[20], outcome="failed")  # no reading to be placed among
    await add_decision(db, records[18], MANAGER, "include")
    await db.commit()
    assert (await findings(db, MANAGER, records[18]))["place"] is None
    await store_reading(db, run, records[19], match=90)
    await db.commit()
    # 15 of 20 are lower; the ties are not.
    assert (await findings(db, MANAGER, records[18]))["place"] == {"percent": 75, "read": 20}


async def test_the_tick_never_serves_a_side(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    for reply in (
        await results(db, MANAGER, project, record),
        await findings(db, MANAGER, record),
    ):
        leaves = _leaves(reply)
        assert not {"suggestion", "confidence", "lost", "said"} & {key for key, _ in leaves}
        assert all(value is None for key, value in leaves if key == "side")


async def test_an_old_suggestion_is_never_served(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), _run = await reading_project(db, [ABSTRACT])
    old = await make_run(db, project, MANAGER, [record])
    await add_suggestion(db, old, record)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    assert await _state(db, MANAGER, project, record) == "not_read"
    path = f"/api/v1/screening/assignments/{record}"
    assert (await request(db, MANAGER, "GET", path)).json()["data"]["ai_suggestion"] is None


async def test_an_old_page_may_still_send_ai_suggestion_id(db_session: AsyncSession) -> None:
    db = db_session
    _project, (record,), _run = await reading_project(db, [ABSTRACT])
    read = await answer(db, MANAGER, record, "include", ai_suggestion_id=str(uuid4()))
    assert read["ai_suggestion"] is None
    row = (
        await db.execute(select(ScreeningDecision).where(ScreeningDecision.assignment_id == record))
    ).scalar_one()
    assert (row.ai_suggestion_id, row.ai_visible_at_decision) == (None, False)


async def test_a_foreign_other_phase_or_removed_record_reads_hidden(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (moved, kept), run = await reading_project(db, [ABSTRACT] * 2)
    other, (foreign,), other_run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, moved)
    await store_reading(db, other_run, foreign)
    for record in (moved, foreign, kept):
        await add_decision(db, record, MANAGER, "include")
    (full_text,) = await enroll_articles(
        db, project, [await _article(db, kept)], by=MANAGER, phase="full_text"
    )
    await move_article(db, await _article(db, moved), other)
    await db.commit()
    asked = [foreign, full_text, moved, uuid4()]
    assert await results(db, MANAGER, project, *asked) == [
        {"assignment_id": str(i), **HIDDEN} for i in asked
    ]
    refused = await ask_findings(db, MANAGER, full_text)
    assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")
    assert (await findings(db, MANAGER, moved))["state"] == "hidden"
    assert await views(db, project) == await views(db, other) == []


async def test_150_results_in_a_minute_are_not_refused(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), _run = await reading_project(db, [ABSTRACT])
    for _ in range(150):
        await results(db, MANAGER, project, record)
    many = {"phase": "title_abstract", "assignment_ids": [str(uuid4()) for _ in range(101)]}
    refused = await request(db, MANAGER, "POST", url(project, "ai/results"), many)
    assert refused.status_code == 422


async def test_one_record_hashes_only_its_own_text(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 3)
    for record in records:
        await store_reading(db, run, record)
        await add_decision(db, record, MANAGER, "include")
    await db.commit()
    for ask in (
        lambda: results(db, MANAGER, project, records[0]),
        lambda: findings(db, MANAGER, records[0]),
    ):
        with _statements(db) as sent:
            await ask()
        (hashed,) = [parameters for statement, parameters in sent if "sha256" in statement]
        assert [list(p) for p in hashed if isinstance(p, list)] == [[records[0]]] or [
            [str(i) for i in p] for p in hashed if isinstance(p, list)
        ] == [[str(records[0])]]


# --- the mark -----------------------------------------------------------------------------


async def test_the_view_is_stored_before_the_reply(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    steps: list[str] = []
    commit, store = db.commit, ScreeningAiRepository.store_views

    async def committing() -> None:
        await commit()
        steps.append("commit")

    async def storing(self: ScreeningAiRepository, **values: Any) -> None:
        await store(self, **values)
        steps.extend([values["what"]] if values["shown"] else [])

    monkeypatch.setattr(db, "commit", committing)
    monkeypatch.setattr(ScreeningAiRepository, "store_views", storing)
    # The reply is lost: the mark stands.
    from app.api.v1.endpoints import screening_ai as endpoint

    def lost(*_a: Any, **_k: Any) -> None:
        steps.append("reply")
        raise RuntimeError("the connection is gone")

    monkeypatch.setattr(endpoint.ApiResponse, "success", lost)
    for path, body in (
        (
            url(project, "ai/results"),
            {"phase": "title_abstract", "assignment_ids": [str(record)]},
        ),
        (f"/api/v1/screening/assignments/{record}/ai-findings", {"show_now": False}),
    ):
        with pytest.raises(RuntimeError, match="gone"):
            await request(db, MANAGER, "POST", path, body)
    assert steps == ["match", "commit", "reply", "findings", "commit", "reply"]
    assert [v.what for v in await views(db, project)] == ["match", "findings"]


async def test_a_view_that_cannot_be_stored_sends_nothing(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record, sentence="Zanzibar")
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    monkeypatch.setattr(db, "commit", AsyncMock(side_effect=RuntimeError("the database is gone")))
    body = {"phase": "title_abstract", "assignment_ids": [str(record)]}
    with pytest.raises(RuntimeError, match="database is gone"):
        await request(db, MANAGER, "POST", url(project, "ai/results"), body)
    with pytest.raises(RuntimeError, match="database is gone"):
        await ask_findings(db, MANAGER, record)


async def _first_mark(db: AsyncSession, project: UUID) -> tuple[Any, ...]:
    first = (await views(db, project))[0]
    return first.id, first.what, first.show_now, first.first_seen_at


async def test_undo_keeps_the_mark_and_a_repeat_changes_nothing(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await db.commit()
    read = await answer(db, MANAGER, record, "include")
    await results(db, MANAGER, project, record)
    mark = await _first_mark(db, project)

    await _undo(db, MANAGER, project, read)
    await results(db, MANAGER, project, record)

    assert await _first_mark(db, project) == mark
    assert len(await views(db, project)) == 1
    again = await answer(db, MANAGER, record, "exclude")
    assert mark[3] <= datetime.fromisoformat(again["my_decision"]["created_at"])


async def test_a_change_of_choice_and_a_new_reading_keep_the_mark(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await add_member(db, project, "reviewer")
    first = await store_reading(db, run, record)
    await add_decision(db, record, MANAGER, "include")
    await db.commit()
    await results(db, MANAGER, project, record)
    mark = await _first_mark(db, project)
    for decides in ("two_people", "one_person"):
        assert (await save_choice(db, project, decides=decides)).status_code == 200

    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": ["Animal study"]})
    await db.commit()
    await turn_on(db, project)
    second = await store_reading(db, await new_run(db, project), record, match=5)
    await db.commit()
    (listed,) = await results(db, MANAGER, project, record)

    assert listed["match"] == 5
    assert await _first_mark(db, project) == mark
    assert [v.suggestion_id for v in await views(db, project)] == [first, second]


# --- Show now -------------------------------------------------------------------------------


async def test_show_now_marks_the_answer_and_is_refused_with_two_people(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record, unread, later), run = await reading_project(db, [ABSTRACT] * 3)
    me = await add_member(db, project, "reviewer")
    colleague = await add_member(db, project, "reviewer")
    viewer = await add_member(db, project, "viewer")
    await store_reading(db, run, record)
    await store_reading(db, run, later)
    await db.commit()

    assert (await findings(db, me, record))["state"] == "hidden"
    assert (await findings(db, viewer, record, show_now=True))["state"] == "hidden"
    # Not read: says so, and is not marked.
    assert (await findings(db, me, unread, show_now=True))["state"] == "not_read"
    assert await views(db, project) == []

    assert (await findings(db, me, record, show_now=True))["state"] == "shown"
    (mark,) = await views(db, project)
    assert (mark.person_id, mark.what, mark.show_now) == (me, "findings", True)
    # Asked once, it stays for this person; the list shows nothing beside an unanswered record.
    assert (await findings(db, me, record))["state"] == "shown"
    assert (await results(db, me, project, record))[0]["state"] == "hidden"
    assert (await findings(db, colleague, record))["state"] == "hidden"
    read = await answer(db, me, record, "include")
    assert mark.first_seen_at <= datetime.fromisoformat(read["my_decision"]["created_at"])
    # Somebody else decided it: there is no answer left to mark.
    assert (await findings(db, colleague, record, show_now=True))["state"] == "hidden"

    assert (await findings(db, me, later, show_now=True))["state"] == "shown"
    assert (await save_choice(db, project, decides="two_people")).status_code == 200
    for target in (record, unread, later):
        refused = await ask_findings(db, me, target, show_now=True)
        assert (refused.status_code, code(refused)) == (409, "SCREENING_AI_NOT_IN_PHASE")
    # What was asked for under one person is not shown before the answer with two.
    assert (await findings(db, me, later))["state"] == "hidden"
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    assert (await ask_findings(db, me, later, show_now=True)).status_code == 409


async def test_only_a_view_that_was_asked_for_opens_an_unanswered_record(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    reading = await store_reading(db, run, record)
    await add_view(db, reading, record, MANAGER, what="match")
    await db.commit()
    assert (await findings(db, MANAGER, record))["state"] == "hidden"


async def test_a_view_after_my_answer_is_no_show_now(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await add_decision(db, record, MANAGER, "include", created_at=datetime.now(UTC) - timedelta(1))
    await db.commit()
    assert (await findings(db, MANAGER, record, show_now=True))["state"] == "shown"
    assert [v.show_now for v in await views(db, project)] == [False]
