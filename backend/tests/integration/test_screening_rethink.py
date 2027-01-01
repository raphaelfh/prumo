"""Outcomes follow the choices in force, and a change of them is previewed blind."""

from __future__ import annotations

from time import perf_counter
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction_instance import ExtractionInstance
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.article_file_match import FileMatchItem
from app.schemas.screening import ScreeningPhase, ScreeningPolicyChange
from app.services.article_file_match_service import ArticleFileMatchService
from app.services.project_overview_service import build_overview
from app.services.screening_assignment_states import AssignmentSnapshot, assignment_states
from app.services.screening_policy import load_policy
from app.services.screening_policy_service import ScreeningPolicyService
from app.services.screening_review_service import ScreeningReviewService, included_article_ids
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import run_in_extract_at
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_identified_by_source import _statements
from tests.integration.test_screening_policy import _body, _call_as, _path, _save
from tests.integration.test_screening_review import _decide, _error_code

MANAGER = SEED.primary_profile

CHOICES = [
    (title_abstract, full_text)
    for title_abstract in ("one_person", "two_people")
    for full_text in ("none", "one_person", "two_people")
]
# Title/abstract answers per record: the first reviewer's, then the second's.
_TA: tuple[tuple[str, ...], ...] = (
    ("include",),
    ("include", "include"),
    ("include", "exclude"),
    ("maybe",),
    ("exclude",),
)
# Full-text answers of the records sent there, by record index.
_FT: dict[int, tuple[str, ...]] = {0: ("include", "exclude"), 1: ("include",), 3: ()}


def _change(title_abstract: str = "one_person", full_text: str = "none") -> dict[str, str]:
    return {"title_abstract": title_abstract, "full_text": full_text}


async def _extraction(db: AsyncSession, project_id: UUID, article_ids: list[UUID]) -> None:
    template_id = await TemplateFactory(db, project_id, MANAGER).create(name=f"t-{uuid4().hex}")
    for article_id in article_ids:
        await run_in_extract_at(
            db, project_id=project_id, article_id=article_id, template_id=template_id
        )


async def _answers(
    db: AsyncSession, assignment: UUID, reviewers: list[UUID], values: tuple[str, ...]
) -> None:
    for reviewer, value in zip(reviewers, values, strict=False):
        reason = "Wrong population" if value == "exclude" else None
        await add_decision(db, assignment, reviewer, value, reason=reason)


async def _states(
    db: AsyncSession, project_id: UUID, phase: ScreeningPhase
) -> dict[UUID, AssignmentSnapshot]:
    policy = await load_policy(db, project_id)
    return await assignment_states(db, project_id=project_id, phase=phase, policy=policy)


@pytest.mark.parametrize(
    ("old", "new"),
    [(old, new) for old in CHOICES for new in CHOICES if old != new],
    ids=lambda choice: "+".join(choice),
)
async def test_the_preview_is_what_the_save_does(
    db_session: AsyncSession, old: tuple[str, str], new: tuple[str, str]
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewers = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract=old[0], full_text=old[1])
    articles = [
        await make_screening_article(db, project_id, title=f"Record {i}") for i in range(len(_TA))
    ]
    title_abstract = await enroll_articles(db, project_id, articles, by=MANAGER)
    for assignment, values in zip(title_abstract, _TA, strict=True):
        await _answers(db, assignment, reviewers, values)
    full_text = await enroll_articles(
        db, project_id, [articles[i] for i in _FT], by=MANAGER, phase=FULL_TEXT
    )
    if "none" not in (old[1], new[1]):  # a step with answers cannot be turned off
        for assignment, values in zip(full_text, _FT.values(), strict=True):
            await _answers(db, assignment, reviewers, values)
    await _extraction(db, project_id, articles)

    phases: tuple[ScreeningPhase, ...] = (TITLE_ABSTRACT, FULL_TEXT)
    before = {phase: await _states(db, project_id, phase) for phase in phases}
    included_before = set((await included_article_ids(db, project_id)).ids)
    seen = (await _call_as(db, MANAGER, "GET", _path(project_id))).json()["data"]
    body = _body(*new, seen=(seen["title_abstract"]["id"], seen["full_text"]["id"]))
    response = await _call_as(db, MANAGER, "POST", _path(project_id) + "/preview", _change(*new))
    assert response.status_code == 200, response.text
    preview = response.json()["data"]
    saved = await _call_as(
        db, MANAGER, "PUT", _path(project_id), body | {"confirmed_affected": preview["affected"]}
    )
    assert saved.status_code == 200, saved.text

    after = {phase: await _states(db, project_id, phase) for phase in phases}
    stop_waiting: dict[ScreeningPhase, set[UUID]] = {}
    for phase, old_decides, new_decides in zip(phases, old, new, strict=True):
        decided = {a for a, s in before[phase].items() if s.state.outcome}
        still = {a for a, s in after[phase].items() if s.state.outcome}
        two_to_one = (old_decides, new_decides) == ("two_people", "one_person")
        stop_waiting[phase] = {
            a
            for a, s in before[phase].items()
            if two_to_one and s.state.phase == "pending" and s.decisions
        }
        # none of them takes a second person afterwards
        assert all(
            after[phase][a].state.phase != "pending"
            for a in stop_waiting[phase] & set(after[phase])
        )
        assert preview[phase] == {
            "decided_stay": len(decided & still),
            "reopen": len(decided - still),
            "stop_waiting": len(stop_waiting[phase]),
        }, phase
    gives: ScreeningPhase = FULL_TEXT if new[1] != "none" else TITLE_ABSTRACT
    by_article = await ScreeningRepository(db).live_assignment_ids_by_article(
        project_id=project_id, phase=gives
    )
    moving = included_before ^ set((await included_article_ids(db, project_id)).ids)
    moving |= {a for a, assignment in by_article.items() if assignment in stop_waiting[gives]}
    titles = sorted(f"Record {i}" for i, article in enumerate(articles) if article in moving)
    assert (preview["affected"], preview["affected_titles"]) == (len(titles), titles)


async def _waiting_project(db: AsyncSession, full_text: str, answer: str) -> UUID:
    """Two people; a colleague's one ``answer`` on a record with extraction data, in each
    phase the project screens."""
    project_id = await make_project(db)
    colleague = await add_member(db, project_id, "reviewer")
    await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people", full_text=full_text)
    article = await make_screening_article(db, project_id, title="Waiting record")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await _answers(db, assignment, [colleague], (answer,))
    if full_text != "none":
        sent = await make_screening_article(db, project_id, title="Sent record")
        (ta, ft) = [
            (await enroll_articles(db, project_id, [sent], by=MANAGER, phase=phase))[0]
            for phase in (TITLE_ABSTRACT, FULL_TEXT)
        ]
        await add_ruling(db, ta, MANAGER, "include")
        await _answers(db, ft, [colleague], ("include" if answer == "maybe" else answer,))
        await _extraction(db, project_id, [article, sent])
    else:
        await _extraction(db, project_id, [article])
    return project_id


@pytest.mark.parametrize("full_text", ["none", "two_people"])
async def test_the_preview_and_the_refused_save_say_nothing_of_a_colleagues_answer(
    db_session: AsyncSession, full_text: str
) -> None:
    db = db_session
    new = ("one_person", "none" if full_text == "none" else "one_person")
    seen_by_the_manager: list[tuple[Any, Any]] = []
    for answer in ("include", "exclude", "maybe"):
        project_id = await _waiting_project(db, full_text, answer)
        rows = (await _call_as(db, MANAGER, "GET", _path(project_id))).json()["data"]
        body = _body(*new, seen=(rows["title_abstract"]["id"], rows["full_text"]["id"]))
        preview = await _call_as(db, MANAGER, "POST", _path(project_id) + "/preview", _change(*new))
        refused = await _call_as(db, MANAGER, "PUT", _path(project_id), body)
        assert (preview.status_code, refused.status_code) == (200, 409), refused.text
        seen_by_the_manager.append((preview.json()["data"], refused.json()["error"]))

    include, exclude, maybe = seen_by_the_manager
    assert include == exclude == maybe
    assert include[0]["title_abstract"]["stop_waiting"] == 1
    assert include[0]["affected"] >= 1


async def test_a_save_that_moves_extracted_articles_asks_for_confirmation(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await _waiting_project(db, "none", "include")
    rows = (await _call_as(db, MANAGER, "GET", _path(project_id))).json()["data"]
    body = _body("one_person", seen=(rows["title_abstract"]["id"], rows["full_text"]["id"]))

    async def put(confirmed: int | None):
        payload = body | {"confirmed_affected": confirmed}
        return await _call_as(db, MANAGER, "PUT", _path(project_id), payload)

    for confirmed in (None, 2):
        refused = await put(confirmed)
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "SCREENING_CONFIRM_NEEDED"
        assert refused.json()["error"]["details"] == {"affected": 1}
    assert (await put(1)).status_code == 200


async def test_only_a_manager_previews(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")

    response = await _call_as(
        db_session, reviewer, "POST", _path(project_id) + "/preview", _change()
    )

    assert response.status_code == 403


async def test_an_empty_full_text_assignment_follows_the_title_abstract_outcome(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    article = await make_screening_article(db, project_id)
    (title_abstract,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    (full_text,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)

    listed = []
    for ruling in ("include", "exclude", "include"):
        await add_ruling(db, title_abstract, MANAGER, ruling)
        listed.append(full_text in await _states(db, project_id, FULL_TEXT))

    assert listed == [True, False, True]


@pytest.mark.parametrize(("ruling", "listed"), [("exclude", 0), ("include", 1)])
async def test_the_missing_pdf_count_and_pdf_matching_skip_an_unkept_record(
    db_session: AsyncSession, ruling: str, listed: int
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    article = await make_screening_article(db, project_id, doi="10.1/kept")
    (title_abstract,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    await add_ruling(db, title_abstract, MANAGER, ruling)

    view = await build_overview(db, project_id=project_id, user_id=MANAGER)
    (match,) = (
        await ArticleFileMatchService(db).match(
            project_id, [FileMatchItem(filename="a.pdf", doi="10.1/kept")]
        )
    ).results

    assert view.full_text.missing_pdfs == listed
    assert match.status == ("matched" if listed else "unmatched")


@pytest.mark.parametrize("second", ["include", "exclude"], ids=["decided", "conflict"])
async def test_one_of_a_pair_cannot_redecide_after_the_choice_becomes_one_person(
    db_session: AsyncSession, second: str
) -> None:
    db = db_session
    project_id = await make_project(db)
    pair = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await _answers(db, assignment, pair, ("include", second))
    await _save(db, project_id, "one_person", "none")
    before = (await _states(db, project_id, TITLE_ABSTRACT))[assignment].state

    refused = await _decide(db, pair[0], assignment, "exclude")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_DECISION_FINAL"
    assert (await _states(db, project_id, TITLE_ABSTRACT))[assignment].state == before


async def test_the_reviewer_count_is_of_the_answers_not_of_the_choice(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    article = await make_screening_article(db, project_id)
    (title_abstract,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    await add_decision(db, title_abstract, reviewer, "include")
    await _save(db, project_id, "two_people", "two_people")

    records = await ScreeningReviewService(db).records(project_id, MANAGER, FULL_TEXT)

    assert [row.ta_reviewer_count for row in records.rows] == [1]


async def test_an_article_with_only_an_instance_is_affected(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    colleague = await add_member(db, project_id, "reviewer")
    await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id, title="Manual entry")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, assignment, colleague, "include")
    factory = TemplateFactory(db, project_id, MANAGER)
    template_id = await factory.create()
    section = await factory.add_study_section(template_id, name="study")
    db.add(
        ExtractionInstance(
            project_id=project_id,
            article_id=article,
            template_id=template_id,
            entity_type_id=section,
            label="Study",
            created_by=MANAGER,
        )
    )
    await db.flush()

    preview = await ScreeningPolicyService(db).preview(
        project_id, ScreeningPolicyChange(title_abstract="one_person", full_text="none")
    )

    assert (preview.affected, preview.affected_titles) == (1, ["Manual entry"])


#: ``preview``: the choices, the clock, two assignment reads, removals by a person, answers, rulings,
#: what the AI decided alone, titles; and the two of ``by_index`` around the assignment reads, the removals, the answers and
#: the rulings.
PREVIEW_STATEMENTS = 19
#: About 1 s on a laptop and up to 4 s on a CI runner, linear in the records. The budget is
#: for a read that grows faster than that, not for a slow runner.
PREVIEW_BUDGET_S = 10.0


@pytest.mark.parametrize("age", [3600, 0], ids=["settled", "in_the_hold"])
async def test_the_preview_of_a_large_project_loads_it_once(
    db_session: AsyncSession, age: int
) -> None:
    db = db_session
    project_id = await make_project(db)
    pair = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    await db.execute(
        text(
            "INSERT INTO public.articles (id, project_id, title)"
            " SELECT gen_random_uuid(), :p, 'Article ' || g FROM generate_series(1, 10000) AS g"
        ),
        {"p": project_id},
    )
    await db.execute(
        text(
            "INSERT INTO public.screening_assignments (id, project_id, article_id, phase)"
            " SELECT gen_random_uuid(), project_id, id, 'full_text' FROM public.articles"
            " WHERE project_id = :p"
        ),
        {"p": project_id},
    )
    await db.execute(
        text(
            "INSERT INTO public.screening_decisions"
            " (id, assignment_id, reviewer_id, decision, created_at)"
            " SELECT gen_random_uuid(), s.id, r.id, 'include',"
            " clock_timestamp() - make_interval(secs => :age)"
            " FROM public.screening_assignments s, unnest(CAST(:r AS uuid[])) AS r(id)"
            " WHERE s.project_id = :p"
        ),
        {"p": project_id, "r": pair, "age": age},
    )
    for table in ("articles", "screening_assignments", "screening_decisions"):
        await db.execute(text(f"ANALYZE public.{table}"))
    change = ScreeningPolicyChange(title_abstract="one_person", full_text="one_person")

    with _statements(db) as seen:
        started = perf_counter()
        preview = await ScreeningPolicyService(db).preview(project_id, change)
        elapsed = perf_counter() - started

    # In the hold, only each person's newest answer of a phase is still held.
    held = 2 if age == 0 else 0
    for phase in (preview.title_abstract, preview.full_text):
        assert 10_000 - 2 * held <= phase.decided_stay <= 10_000 - held // 2
    assert len(seen) == PREVIEW_STATEMENTS
    assert elapsed < PREVIEW_BUDGET_S


async def test_the_step_goes_off_and_on_with_only_empty_assignments(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    article = await make_screening_article(db, project_id)
    await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)

    for full_text in ("one_person", "none", "one_person"):
        saved = await _save(db, project_id, "one_person", full_text)
        assert saved["full_text"]["decides"] == full_text


@pytest.mark.parametrize("phase", [TITLE_ABSTRACT, FULL_TEXT])
async def test_a_record_one_person_decided_takes_no_second_answer_under_two_people(
    db_session: AsyncSession, phase: ScreeningPhase
) -> None:
    db = db_session
    project_id = await make_project(db)
    first, second = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    if phase == FULL_TEXT:
        await add_decision(db, assignment, first, "include")
        (assignment,) = await enroll_articles(
            db, project_id, [article], by=MANAGER, phase=FULL_TEXT
        )
    assert (await _decide(db, first, assignment, "include")).status_code == 200
    included = (await included_article_ids(db, project_id)).ids
    outcome = (await _states(db, project_id, phase))[assignment].state

    await _save(db, project_id, "two_people", "two_people")
    refused = await _decide(db, second, assignment, "include")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_REVIEWER_CAP"
    assert (await _states(db, project_id, phase))[assignment].state == outcome
    assert (await included_article_ids(db, project_id)).ids == included


async def test_a_conflict_takes_no_third_answer(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    people = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await _answers(db, assignment, people, ("include", "exclude"))

    refused = await _decide(db, people[2], assignment, "include")

    assert refused.status_code == 409
    assert _error_code(refused) == "SCREENING_REVIEWER_CAP"


async def test_the_readers_of_an_id_list_take_more_than_one_bind_each(
    db_session: AsyncSession,
) -> None:
    """PostgreSQL takes at most 32767 parameters in one statement."""
    project_id, ids = uuid4(), [uuid4() for _ in range(33_000)]
    screening = ScreeningRepository(db_session)

    assert (
        await screening.full_text_identity_rows(
            project_id=project_id, assignment_ids=ids, doi_keys=["10.1/x"], pmids=[]
        )
        == []
    )
    assert (
        await screening.full_text_without_main(project_id=project_id, assignment_ids=ids)
        == frozenset()
    )
    assert (
        await ScreeningPolicyRepository(db_session).titles_with_extraction(
            project_id=project_id, article_ids=ids
        )
        == []
    )
