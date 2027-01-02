"""Settling a group of copies, taking it back and restoring a record, over HTTP on real Postgres.

A refusal must leave no partial write: it is asserted on the verdict rows, after a rollback, as
``get_db`` closing the session does.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import ArticleFile
from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.external_selection import ExternalSelection
from app.models.extraction import ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.models.screening import ScreeningAssignment
from app.models.study import Study, StudyReport
from app.schemas.duplicates import DuplicateAnswerRefusalResponse, MatchLabel
from app.services import duplicate_check_service, duplicate_read_service, duplicate_rules
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_rules import RULE_VERSION, Finding
from app.worker.tasks import duplicate_tasks
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.form_answers import extract_article
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project

BOSS = SEED.primary_profile
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
TITLE = "Machine learning for sepsis prediction in adults"
OTHER_TITLE = "Deep networks that forecast delirium after cardiac surgery"
PORTUGUESE = "Aprendizado de máquina para prever sepse em adultos"
SPANISH = "Aprendizaje automático y sepsis: estudio en hospitales"
FRENCH = "Apprentissage automatique et choc septique chez l'adulte"

Group = dict[str, Any]


# --- the project ------------------------------------------------------------------


async def _articles(db: AsyncSession, project_id: UUID, count: int, **fields: Any) -> list[UUID]:
    """Records created a day apart, all alike by title: the first is kept."""
    return [
        await make_screening_article(
            db,
            project_id,
            **{"title": TITLE, "created_at": JAN_1 + timedelta(days=n), **fields},
        )
        for n in range(count)
    ]


async def _wait(db: AsyncSession, project_id: UUID, *pairs: tuple[UUID, UUID]) -> None:
    """Store (copy, kept) pairs as a check leaves them."""
    db.add_all(
        [
            ArticleDuplicatePair(
                project_id=project_id,
                article_id=copy,
                kept_article_id=kept,
                certain=False,
                label="title",
                score=1.0,
            )
            for copy, kept in pairs
        ]
    )
    await db.flush()


async def _check(db: AsyncSession, project_id: UUID) -> None:
    service = DuplicateCheckService(db)
    await service.request(project_id)
    await db.commit()
    await service.run(project_id)


async def _chain(db: AsyncSession, project_id: UUID) -> tuple[UUID, UUID, UUID]:
    """a~b by DOI, b~c by title, a and c share nothing; a check has stored both."""
    a = await make_screening_article(
        db, project_id, title=TITLE, doi="10.1/x", abstract="Has one", created_at=JAN_1
    )
    b = await make_screening_article(
        db, project_id, title=OTHER_TITLE, doi="10.1/x", created_at=JAN_1 + timedelta(days=1)
    )
    c = await make_screening_article(
        db, project_id, title=OTHER_TITLE, created_at=JAN_1 + timedelta(days=2)
    )
    await _check(db, project_id)
    return a, b, c


async def _pair(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """(project, kept, copy) of one waiting pair."""
    project_id = await make_project(db)
    kept, copy = await _articles(db, project_id, 2)
    await _wait(db, project_id, (copy, kept))
    return project_id, kept, copy


async def _rule(
    db: AsyncSession, project_id: UUID, copy: UUID, kept: UUID, verdict: str, *, by: UUID | None
) -> None:
    """A verdict of January; without ``by`` the PMID rule wrote it."""
    author = {"decided_by": by} if by else {"rule": "pmid", "rule_version": 1, "score": 0.5}
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=copy,
            kept_article_id=kept,
            verdict=verdict,
            basis="pmid",
            created_at=JAN_1,
            **author,
        )
    )
    await db.flush()


async def _rows(db: AsyncSession, project_id: UUID) -> list[ArticleDuplicateVerdict]:
    stmt = (
        select(ArticleDuplicateVerdict)
        .where(ArticleDuplicateVerdict.project_id == project_id)
        .order_by(ArticleDuplicateVerdict.created_at, ArticleDuplicateVerdict.id)
    )
    return list((await db.execute(stmt)).scalars())


async def _verdicts(db: AsyncSession, project_id: UUID) -> list[tuple[UUID, UUID, str]]:
    return [
        (r.article_id, r.kept_article_id, r.verdict)
        for r in await _rows(db, project_id)
        if r.created_at > JAN_1
    ]


async def _give_work(db: AsyncSession, project_id: UUID, article_id: UUID, work: str) -> None:
    if work == "extraction":
        await extract_article(db, project_id, article_id)
        return
    phase = "title_abstract" if work.startswith("title_abstract") else "full_text"
    (assignment,) = await enroll_articles(db, project_id, [article_id], by=BOSS, phase=phase)
    if work.endswith("ruling"):
        await add_ruling(db, assignment, BOSS, "include")
    else:
        await add_decision(db, assignment, BOSS, "include")


async def _select(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    db.add(
        ExternalSelection(
            project_id=project_id,
            article_id=article_id,
            source="Elsewhere",
            created_by=BOSS,
            created_at=func.clock_timestamp(),
        )
    )
    await db.flush()


async def _link(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    study = Study(project_id=project_id, label=f"Study {uuid4()}", created_by=BOSS)
    db.add(study)
    await db.flush()
    db.add(
        StudyReport(
            project_id=project_id,
            study_id=study.id,
            article_id=article_id,
            role="primary",
            justification="Same trial",
            created_by=BOSS,
        )
    )
    await db.flush()


# --- the requests -----------------------------------------------------------------


async def _post(
    db: AsyncSession, project_id: UUID, what: str, body: dict[str, Any], *, user: UUID = BOSS
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(f"/api/v1/projects/{project_id}/duplicates/{what}", json=body)
    finally:
        app.dependency_overrides.clear()


async def _get(db: AsyncSession, project_id: UUID, path: str, **params: Any) -> Any:
    try:
        async with client_as(str(BOSS), db) as client:
            response = await client.get(f"/api/v1/projects/{project_id}/{path}", params=params)
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _groups(db: AsyncSession, project_id: UUID) -> list[Group]:
    return (await _get(db, project_id, "duplicates/groups"))["groups"]


async def _group(db: AsyncSession, project_id: UUID) -> Group:
    (group,) = await _groups(db, project_id)
    return group


async def _removed_ids(db: AsyncSession, project_id: UUID) -> set[UUID]:
    ids = (await _get(db, project_id, "duplicates/removed/ids"))["article_ids"]
    return {UUID(i) for i in ids}


def _ids(group: Group) -> list[UUID]:
    return [UUID(c["article_id"]) for c in group["copies"]]


def _body(
    group: Group,
    *,
    same: Sequence[UUID] = (),
    different: Sequence[UUID] = (),
    confirmed: Sequence[UUID] = (),
) -> dict[str, Any]:
    return {
        "version": group["version"],
        "kept_article_id": group["copies"][0]["article_id"],
        "same": [str(i) for i in same],
        "different": [str(i) for i in different],
        "confirmed": [str(i) for i in confirmed],
    }


async def _answer(
    db: AsyncSession, project_id: UUID, group: Group | None = None, **answer: Sequence[UUID]
) -> dict[str, Any]:
    group = group or await _group(db, project_id)
    return _ok(await _post(db, project_id, "answers", _body(group, **answer)))


async def _undo(
    db: AsyncSession, project_id: UUID, verdict_ids: Sequence[str], *, user: UUID = BOSS
) -> Response:
    return await _post(db, project_id, "undo", {"verdict_ids": list(verdict_ids)}, user=user)


async def _restore(db: AsyncSession, project_id: UUID, article_id: UUID) -> str:
    response = await _post(db, project_id, "restore", {"article_id": str(article_id)})
    return _ok(response)["verdict_id"]


def _ok(response: Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _refused(response: Response, code: str, status: int = 409) -> dict[str, Any]:
    assert (response.status_code, response.json()["error"]["code"]) == (status, code), response.text
    return response.json()["error"]


async def _everything(db: AsyncSession, project_id: UUID) -> dict[str, Any]:
    """What a person can see, but for the date and the name of a ruling that was put back."""
    groups = await _get(db, project_id, "duplicates/groups")
    for group in groups["groups"]:
        for copy in group["copies"]:
            copy["told_apart"] = copy["told_apart"] is not None
    removed = await _get(db, project_id, "duplicates/removed")
    for item in removed["items"]:
        del item["removed_at"], item["removed_by_name"]
    removed["items"].sort(key=lambda item: item["article_id"])
    return {
        "groups": groups,
        "removed": removed,
        "records": await _get(db, project_id, "screening/records"),
        "prisma": await _get(db, project_id, "prisma"),
        **{
            scope: await _get(db, project_id, "articles/scope", scope=scope)
            for scope in ("included", "external", "all")
        },
    }


# --- the answer -------------------------------------------------------------------


async def test_managers_only(db_session: AsyncSession) -> None:
    db = db_session
    project_id, _, copy = await _pair(db)
    callers = [
        await add_member(db, project_id, "reviewer"),
        await add_member(db, project_id, "viewer"),
        await add_member(db, await make_project(db), "manager"),
    ]
    bodies = {
        "answers": _body(await _group(db, project_id), same=[copy]),
        "undo": {"verdict_ids": [str(uuid4())]},
        "restore": {"article_id": str(copy)},
    }
    for what, body in bodies.items():
        for caller in callers:
            assert (await _post(db, project_id, what, body, user=caller)).status_code == 403


@pytest.mark.parametrize(
    ("answer", "verdict", "removed"), [("same", "duplicate", 1), ("different", "distinct", 0)]
)
async def test_a_pair_is_settled(
    db_session: AsyncSession, answer: str, verdict: str, removed: int
) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)

    result = await _answer(db, project_id, **{answer: [copy]})

    (row,) = await _rows(db, project_id)
    assert (row.article_id, row.kept_article_id, row.verdict) == (copy, kept, verdict)
    assert (row.basis, row.decided_by, row.rule) == ("title", BOSS, None)
    assert result == {
        "verdict_ids": [str(row.id)],
        "removed": removed,
        "remaining": [],
    }
    assert await _groups(db, project_id) == []
    status = await _get(db, project_id, "duplicates/check")
    assert (status["groups"], status["removed"]) == (0, removed)


async def test_an_untouched_copy_is_asked_next(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _chain(db, project_id)

    result = await _answer(db, project_id, same=[b])

    (left,) = result["remaining"]
    assert _ids(left) == [a, c]
    assert left["copies"][1]["direct"] is False
    assert left["copies"][1]["joined_through"] == {
        "article_id": str(b),
        "title": OTHER_TITLE,
        "removed": True,
    }
    assert [left] == await _groups(db, project_id)
    await _answer(db, project_id, left, same=[c])
    # Every copy goes into the kept one, never into another copy.
    assert await _verdicts(db, project_id) == [(b, a, "duplicate"), (c, a, "duplicate")]
    assert [r.basis for r in await _rows(db, project_id)] == ["doi", "manual"]


async def test_a_copy_unticked_by_hand_is_not_asked_again(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _chain(db, project_id)

    result = await _answer(db, project_id, same=[b], different=[c])

    assert (result["removed"], result["remaining"]) == (1, [])
    assert await _groups(db, project_id) == []
    assert await _verdicts(db, project_id) == [(b, a, "duplicate"), (c, a, "distinct")]


async def test_different_on_two_and_two_leaves_the_other_two(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, d = await _articles(db, project_id, 4)
    await _wait(db, project_id, (b, a), (d, c), (c, b))

    result = await _answer(db, project_id, different=[b, c, d])

    # b is no copy of a, but b, c and d still hold together.
    assert [_ids(g) for g in result["remaining"]] == [[b, c, d]]
    result = await _answer(db, project_id, same=[c], different=[d])
    assert result["remaining"] == []


async def test_what_is_left_leaves_other_groups_out(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, x, y = await _articles(db, project_id, 5)
    await _wait(db, project_id, (b, a), (c, a), (y, x))
    group = next(g for g in await _groups(db, project_id) if _ids(g)[0] == a)

    result = await _answer(db, project_id, group, same=[b])

    assert [_ids(g) for g in result["remaining"]] == [[a, c]]


async def test_the_same_different_again_writes_nothing(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, b), (c, a))
    await _answer(db, project_id, different=[c])
    before = await _rows(db, project_id)

    result = await _answer(db, project_id, different=[c])

    assert (result["verdict_ids"], result["removed"]) == ([], 0)
    assert await _rows(db, project_id) == before


@pytest.mark.parametrize("wrong", ["overlap", "twice", "kept", "outside", "empty", "twenty"])
async def test_an_answer_that_makes_no_sense_is_422(db_session: AsyncSession, wrong: str) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, *copies = await _articles(db, project_id, 22)
    await _wait(db, project_id, *((copy, kept) for copy in copies))
    outside = await make_screening_article(db, project_id)
    group = await _group(db, project_id)
    b = copies[0]
    answer = {
        "overlap": {"same": [b], "different": [b]},
        "twice": {"same": [b, b]},
        "kept": {"different": [kept, b]},
        "outside": {"same": [b, outside]},
        "empty": {},
        "twenty": {"same": copies[:10], "different": copies[10:20]},
    }[wrong]

    response = await _post(db, project_id, "answers", _body(group, **answer))

    _refused(response, "VALIDATION_ERROR", 422)
    assert await _rows(db, project_id) == []


async def test_a_full_card_is_answered_and_taken_back_at_once(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, *copies = await _articles(db, project_id, 26)
    await _wait(db, project_id, *((copy, kept) for copy in copies))
    group = await _group(db, project_id)
    assert (len(group["copies"]), group["more"]) == (20, 6)

    result = await _answer(db, project_id, group, same=copies[:10], different=copies[10:19])

    assert (len(result["verdict_ids"]), result["removed"]) == (19, 10)
    assert [_ids(g) for g in result["remaining"]] == [[kept, *copies[19:]]]
    too_many = [*result["verdict_ids"], str(uuid4())]
    _refused(await _undo(db, project_id, too_many), "VALIDATION_ERROR", 422)
    _refused(await _undo(db, project_id, []), "VALIDATION_ERROR", 422)
    assert _ok(await _undo(db, project_id, result["verdict_ids"])) == {"written": 19}
    assert await _group(db, project_id) == group


async def test_a_foreign_and_a_missing_record_are_one_404(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    other, foreign_kept, foreign = await _pair(db)
    group = await _group(db, project_id)

    for stranger in (foreign, uuid4()):
        body = _body(group, same=[copy], different=[stranger])
        as_kept = {**_body(group, same=[copy]), "kept_article_id": str(stranger)}
        for refused in (body, as_kept):
            response = await _post(db, project_id, "answers", refused)
            assert _refused(response, "HTTP_ERROR", 404)["message"] == "Article not found"
        response = await _post(db, project_id, "restore", {"article_id": str(stranger)})
        assert _refused(response, "HTTP_ERROR", 404)["message"] == "Article not found"
    assert await _rows(db, project_id) == []


async def test_a_group_that_changed_since_it_was_read_is_refused(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    boss = await add_member(db, project_id, "manager")
    group = await _group(db, project_id)
    body = _body(group, same=[copy])

    # The kept copy that was shown is part of the question.
    swapped = {**_body(group, same=[kept]), "kept_article_id": str(copy)}
    _refused(await _post(db, project_id, "answers", swapped), "DUPLICATE_GROUP_CHANGED")

    async with db.begin_nested() as imported:
        new = await make_screening_article(db, project_id, title=TITLE)
        await _wait(db, project_id, (new, kept))
        _refused(await _post(db, project_id, "answers", body), "DUPLICATE_GROUP_CHANGED")
        await imported.rollback()
    async with db.begin_nested() as answered:
        await _give_work(db, project_id, copy, "title_abstract")
        _refused(await _post(db, project_id, "answers", body), "DUPLICATE_GROUP_CHANGED")
        await answered.rollback()
    assert await _rows(db, project_id) == []

    _ok(await _post(db, project_id, "answers", body, user=boss))
    # Another manager settled it; the same answer sent twice reads the same.
    for user in (BOSS, boss):
        response = await _post(db, project_id, "answers", body, user=user)
        _refused(response, "DUPLICATE_GROUP_CHANGED")
    assert len(await _rows(db, project_id)) == 1


async def test_the_kept_record_is_already_in_screening(db_session: AsyncSession) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    assignments = (
        select(ScreeningAssignment.article_id, ScreeningAssignment.id)
        .where(ScreeningAssignment.project_id == project_id)
        .order_by(ScreeningAssignment.article_id)
    )
    before = (await db.execute(assignments)).all()
    assert {row.article_id for row in before} == {kept, copy}

    result = await _answer(db, project_id, same=[copy])

    assert "enrolled_kept" not in result
    assert (await db.execute(assignments)).all() == before


# --- what needs a yes -------------------------------------------------------------


def _asked(response: Response) -> tuple[list[UUID], bool]:
    DuplicateAnswerRefusalResponse.model_validate(response.json())  # what the client is told
    details = _refused(response, "DUPLICATE_CONFIRM_NEEDED")["details"]
    return [UUID(c["article_id"]) for c in details["copies"]], details["kept_may_leave"]


@pytest.mark.parametrize(
    ("work", "told"),
    [
        ("extraction", "extraction"),
        ("full_text", "full_text"),
        ("full_text_ruling", "full_text"),
    ],
)
async def test_removing_a_copy_with_work_needs_a_yes(
    db_session: AsyncSession, work: str, told: str
) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    await _give_work(db, project_id, copy, work)
    # The same work on both, so the older one stays the kept one.
    await _give_work(db, project_id, kept, work)
    group = await _group(db, project_id)
    assert _ids(group) == [kept, copy]

    response = await _post(db, project_id, "answers", _body(group, same=[copy]))

    assert _refused(response, "DUPLICATE_CONFIRM_NEEDED")["details"] == {
        "copies": [
            {
                "article_id": str(copy),
                "title": TITLE,
                "work": told,
                "selected": False,
                "in_study": False,
            }
        ],
        "kept_may_leave": False,
    }
    assert await _rows(db, project_id) == []
    assert (await _answer(db, project_id, same=[copy], confirmed=[copy]))["removed"] == 1
    # Nothing is deleted.
    fields = (await _get(db, project_id, "duplicates/removed"))["items"]
    assert [f["article_id"] for f in fields] == [str(copy)]
    if told == "extraction":
        assert await db.scalar(_extraction_rows(copy)) == 1


def _extraction_rows(article_id: UUID) -> Any:
    runs = select(func.count()).where(ExtractionRun.article_id == article_id).scalar_subquery()
    made = select(func.count()).where(ExtractionInstance.article_id == article_id).scalar_subquery()
    return select(func.least(runs + made, 1))


async def test_different_and_a_title_abstract_answer_need_no_yes(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, a))
    await _give_work(db, project_id, a, "extraction")
    await _give_work(db, project_id, b, "extraction")
    await _give_work(db, project_id, c, "title_abstract")

    result = await _answer(db, project_id, same=[c], different=[b])

    assert (len(result["verdict_ids"]), result["removed"]) == (2, 1)


async def test_a_full_text_place_without_an_answer_needs_no_yes(db_session: AsyncSession) -> None:
    db = db_session
    project_id, _, copy = await _pair(db)
    await enroll_articles(db, project_id, [copy], by=BOSS, phase="full_text")

    assert (await _answer(db, project_id, same=[copy]))["removed"] == 1


async def test_the_yes_is_for_the_exact_records(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, a))
    await _give_work(db, project_id, a, "extraction")
    await _give_work(db, project_id, b, "extraction")
    group = await _group(db, project_id)
    yes_to_b = _body(group, same=[b, c], confirmed=[b])

    async with db.begin_nested() as gained:
        # Meanwhile c gained data: the yes to b does not cover it.
        await _give_work(db, project_id, c, "extraction")
        assert _asked(await _post(db, project_id, "answers", yes_to_b)) == ([b, c], False)
        await gained.rollback()

    more = _body(group, same=[b, c], confirmed=[b, c])
    assert _asked(await _post(db, project_id, "answers", more)) == ([b], False)
    assert await _rows(db, project_id) == []
    _ok(await _post(db, project_id, "answers", yes_to_b))


@pytest.mark.parametrize("answer", ["include", "exclude", "maybe"])
@pytest.mark.parametrize("merged_earlier", [False, True])
async def test_a_kept_record_that_may_leave_the_included_ones_needs_a_yes(
    db_session: AsyncSession, answer: str, merged_earlier: bool
) -> None:
    """The question is the same whatever the colleague answered, so it tells nothing."""
    db = db_session
    project_id = await make_project(db)
    kept, copy, older = await _articles(db, project_id, 3)
    await _wait(db, project_id, (copy, kept))
    await set_policy(db, project_id, title_abstract="one_person")
    reviewer = await add_member(db, project_id, "reviewer")
    kept_queue, copy_queue, older_queue = await enroll_articles(
        db, project_id, [kept, copy, older], by=BOSS
    )
    await add_decision(db, kept_queue, BOSS, "include")
    await add_decision(db, older_queue if merged_earlier else copy_queue, reviewer, answer)
    if merged_earlier:
        await _rule(db, project_id, older, copy, "duplicate", by=BOSS)
    await _give_work(db, project_id, kept, "extraction")
    group = await _group(db, project_id)

    response = await _post(db, project_id, "answers", _body(group, same=[copy]))

    assert _refused(response, "DUPLICATE_CONFIRM_NEEDED")["details"] == {
        "copies": [
            {
                "article_id": str(kept),
                "title": TITLE,
                "work": "extraction",
                "selected": False,
                "in_study": False,
            }
        ],
        "kept_may_leave": True,
    }
    assert await _verdicts(db, project_id) == []
    await _answer(db, project_id, same=[copy], confirmed=[kept])


@pytest.mark.parametrize("missing", ["included", "extraction", "answer"])
async def test_a_kept_record_that_cannot_leave_needs_no_yes(
    db_session: AsyncSession, missing: str
) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    await set_policy(db, project_id, title_abstract="one_person")
    kept_queue, copy_queue = await enroll_articles(db, project_id, [kept, copy], by=BOSS)
    await add_decision(db, kept_queue, BOSS, "exclude" if missing == "included" else "include")
    gone = await add_decision(db, copy_queue, BOSS, "exclude")
    if missing == "answer":
        await withdraw_decision(db, copy_queue, BOSS, gone)
    if missing != "extraction":
        await _give_work(db, project_id, kept, "extraction")

    assert (await _answer(db, project_id, same=[copy]))["removed"] == 1


@pytest.mark.parametrize("what", ["selected", "in_study"])
async def test_a_copy_selected_elsewhere_or_in_a_study_needs_a_yes(
    db_session: AsyncSession, what: str
) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    put = {"selected": _select, "in_study": _link}[what]
    # Work on the kept one, or the marked copy would be kept.
    await _give_work(db, project_id, kept, "title_abstract")
    await put(db, project_id, copy)
    await set_policy(db, project_id, title_abstract="one_person")
    before = await _everything(db, project_id)
    group = await _group(db, project_id)

    response = await _post(db, project_id, "answers", _body(group, same=[copy]))

    (told,) = _refused(response, "DUPLICATE_CONFIRM_NEEDED")["details"]["copies"]
    assert (told["article_id"], told[what]) == (str(copy), True)
    assert await _everything(db, project_id) == before

    result = await _answer(db, project_id, same=[copy], confirmed=[copy])
    if what == "selected":
        assert (await _get(db, project_id, "articles/scope", scope="external"))["ids"] == []
    _ok(await _undo(db, project_id, result["verdict_ids"]))
    assert await _everything(db, project_id) == before


@pytest.mark.parametrize("put", [_select, _link])
async def test_no_yes_when_the_kept_record_is_selected_or_linked_too(
    db_session: AsyncSession, put: Callable[[AsyncSession, UUID, UUID], Awaitable[None]]
) -> None:
    db = db_session
    project_id, kept, copy = await _pair(db)
    await put(db, project_id, kept)
    await put(db, project_id, copy)

    assert (await _answer(db, project_id, same=[copy]))["removed"] == 1


# --- records a person chose -------------------------------------------------------


async def _read_chosen(
    db: AsyncSession, project_id: UUID, chosen: Sequence[UUID], *, user: UUID = BOSS
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(
                f"/api/v1/projects/{project_id}/duplicates/groups",
                params={"chosen": [str(i) for i in chosen]},
            )
    finally:
        app.dependency_overrides.clear()


async def _chosen(db: AsyncSession, project_id: UUID, *chosen: UUID) -> Group:
    read = _ok(await _read_chosen(db, project_id, chosen))
    (group,) = read["groups"]
    assert (read["total"], read["offset"], group["more"]) == (1, 0, 0)
    return group


def _chosen_body(group: Group, **answer: Sequence[UUID]) -> dict[str, Any]:
    return {**_body(group, **answer), "chosen": [str(i) for i in _ids(group)]}


async def _unlike(db: AsyncSession, project_id: UUID, count: int) -> list[UUID]:
    """Records that no rule pairs, created a day apart."""
    return [
        await make_screening_article(
            db, project_id, title=f"Report {n} {uuid4()}", created_at=JAN_1 + timedelta(days=n)
        )
        for n in range(count)
    ]


async def test_chosen_records_are_settled_as_a_found_group_is(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _unlike(db, project_id, 3)
    before = await _everything(db, project_id)

    group = await _chosen(db, project_id, c, b, a)

    assert _ids(group) == [a, b, c]
    assert [(copy["direct"], copy["match_label"]) for copy in group["copies"]] == [(True, None)] * 3
    # Asked, and nothing is written: nobody waits for it, and no queue holds a record back.
    assert await _everything(db, project_id) == before

    result = _ok(
        await _post(db, project_id, "answers", _chosen_body(group, same=[b], different=[c]))
    )

    assert (result["removed"], result["remaining"]) == (1, [])
    assert await _verdicts(db, project_id) == [(b, a, "duplicate"), (c, a, "distinct")]
    assert [(r.basis, r.decided_by) for r in await _rows(db, project_id)] == [("manual", BOSS)] * 2
    assert await _removed_ids(db, project_id) == {b}
    assert _ok(await _undo(db, project_id, result["verdict_ids"])) == {"written": 2}
    assert await _everything(db, project_id) == before
    assert (await _chosen(db, project_id, a, b, c))["version"] == group["version"]


async def test_chosen_records_keep_the_one_that_has_the_work(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b = await _unlike(db, project_id, 2)
    await _give_work(db, project_id, a, "full_text")
    await _give_work(db, project_id, b, "extraction")

    group = await _chosen(db, project_id, a, b)
    assert _ids(group) == [b, a]

    asked = await _post(db, project_id, "answers", _chosen_body(group, same=[a]))
    assert _asked(asked) == ([a], False)
    assert await _rows(db, project_id) == []
    _ok(await _post(db, project_id, "answers", _chosen_body(group, same=[a], confirmed=[a])))
    assert await _removed_ids(db, project_id) == {a}


@pytest.mark.parametrize("phase", ["title_abstract", "full_text"])
async def test_of_chosen_records_only_work_the_caller_may_know_of_is_told(
    db_session: AsyncSession, phase: str
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    first, second = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    untouched, blind, mine, decided, worked = await _unlike(db, project_id, 5)
    below = None
    if phase == "full_text":
        below = "title_abstract"
        for assignment in await enroll_articles(
            db, project_id, [untouched, blind, mine, decided, worked], by=BOSS
        ):
            await add_decision(db, assignment, first, "include")
            await add_decision(db, assignment, second, "include")
    _, on_blind, on_mine, on_decided, _ = await enroll_articles(
        db, project_id, [untouched, blind, mine, decided, worked], by=BOSS, phase=phase
    )
    await add_decision(db, on_blind, first, "include")
    await add_decision(db, on_mine, BOSS, "include")
    await add_decision(db, on_decided, first, "include")
    await add_decision(db, on_decided, second, "include")
    await _give_work(db, project_id, worked, "extraction")

    group = await _chosen(db, project_id, untouched, blind, mine, decided, worked)

    assert {UUID(copy["article_id"]): copy["work"] for copy in group["copies"]} == {
        untouched: below,
        blind: below,
        mine: phase,
        decided: phase,
        worked: "extraction",
    }


async def test_chosen_records_are_read_alike_whether_or_not_a_colleague_answered(
    db_session: AsyncSession,
) -> None:
    """The time of the read tells no more than what it says."""
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    colleague = await add_member(db, project_id, "reviewer")
    chosen = await _unlike(db, project_id, 2)

    async def statements() -> list[str]:
        sent: list[str] = []

        def record(_c: Any, _cur: Any, statement: str, *_: Any) -> None:
            sent.append(statement)

        connection = (await db.connection()).sync_connection
        event.listen(connection, "before_cursor_execute", record)
        try:
            group = await _chosen(db, project_id, *chosen)
        finally:
            event.remove(connection, "before_cursor_execute", record)
        assert [copy["work"] for copy in group["copies"]] == [None, None]
        return sent

    unanswered = await statements()
    for assignment in await enroll_articles(db, project_id, chosen, by=BOSS):
        await add_decision(db, assignment, colleague, "include")

    assert await statements() == unanswered


async def test_chosen_records_of_a_found_group_leave_the_rest_of_it(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, a))

    group = await _chosen(db, project_id, c, a)
    assert group["copies"][1]["match_label"] == "title"
    result = _ok(await _post(db, project_id, "answers", _chosen_body(group, same=[c])))

    assert result["remaining"] == []
    assert [row.basis for row in await _rows(db, project_id)] == ["title"]
    assert _ids(await _group(db, project_id)) == [a, b]


async def test_a_chosen_record_told_apart_says_so(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _unlike(db, project_id, 3)
    await _rule(db, project_id, b, a, "distinct", by=BOSS)

    group = await _chosen(db, project_id, a, b, c)

    assert _ids(group) == [a, c, b]
    assert [copy["told_apart"] is not None for copy in group["copies"]] == [False, False, True]


async def test_chosen_records_that_cannot_be_compared_are_refused(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, *others = await _unlike(db, project_id, 6)
    (foreign,) = await _unlike(db, await make_project(db), 1)
    group = await _chosen(db, project_id, a, b, c)
    viewer = await add_member(db, project_id, "reviewer")
    assert (await _read_chosen(db, project_id, [a, b], user=viewer)).status_code == 403
    for wrong in ([a], [a, a], [a, b, c, *others]):
        _refused(await _read_chosen(db, project_id, wrong), "VALIDATION_ERROR", 422)
    for missing in (foreign, uuid4()):
        response = await _read_chosen(db, project_id, [a, missing])
        assert (response.status_code, response.json()["error"]["message"]) == (
            404,
            "Article not found",
        )

    # Without its records named, the answer is to no group that waits.
    _refused(
        await _post(db, project_id, "answers", _body(group, same=[b])), "DUPLICATE_GROUP_CHANGED"
    )
    # A record of the group got work since, so another one is kept.
    await _give_work(db, project_id, b, "title_abstract")
    _refused(
        await _post(db, project_id, "answers", _chosen_body(group, same=[b])),
        "DUPLICATE_GROUP_CHANGED",
    )
    await _rule(db, project_id, c, a, "duplicate", by=None)
    before = await _rows(db, project_id)
    _refused(await _read_chosen(db, project_id, [b, c]), "ARTICLE_REMOVED_DUPLICATE")
    _refused(
        await _post(db, project_id, "answers", _chosen_body(group, same=[b])),
        "ARTICLE_REMOVED_DUPLICATE",
    )
    assert await _rows(db, project_id) == before


# --- undo -------------------------------------------------------------------------


@pytest.mark.parametrize("checked", [False, True])
@pytest.mark.parametrize("told_apart", [False, True])
@pytest.mark.parametrize("answer", ["same", "different", "mixed", "untouched"])
async def test_undo_gives_back_what_was_there(
    db_session: AsyncSession, answer: str, told_apart: bool, checked: bool
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    a, b, c = await _chain(db, project_id)
    if told_apart:  # c is no copy of a, but still hangs on b
        await _rule(db, project_id, c, a, "distinct", by=BOSS)
    queue = await enroll_articles(db, project_id, [a, b, c], by=BOSS)
    await add_decision(db, queue[0], BOSS, "include")
    await add_decision(db, queue[2], BOSS, "exclude")
    # a holds the work, so the check keeps it first.
    before = await _everything(db, project_id)
    group = await _group(db, project_id)
    assert _ids(group)[0] == a and set(_ids(group)) == {a, b, c}
    given = {
        "same": {"same": [b, c]},
        "different": {"different": [b, c]},
        "mixed": {"same": [c], "different": [b]},
        "untouched": {"same": [b]},
    }[answer]

    result = await _answer(db, project_id, group, **given)
    assert await _everything(db, project_id) != before
    if checked:
        await _check(db, project_id)
    written = _ok(await _undo(db, project_id, result["verdict_ids"]))

    assert written == {"written": len(result["verdict_ids"])}
    assert await _everything(db, project_id) == before
    # And a check that runs next finds the same.
    await _check(db, project_id)
    assert await _everything(db, project_id) == before
    # Taken back once: the rows sent are the latest of their pairs no more.
    again = await _undo(db, project_id, result["verdict_ids"])
    _refused(again, "DUPLICATE_UNDO_CLOSED")


@pytest.mark.parametrize("answer", ["same", "different"])
async def test_what_a_check_of_newer_rules_stored_is_read_and_answered(
    db_session: AsyncSession, answer: str
) -> None:
    """A worker on the next rule version wrote the pair; this process, still on older rules, serves it."""
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    (kept,) = await _articles(db, project_id, 1)
    copy = await make_screening_article(
        db, project_id, title=OTHER_TITLE, created_at=JAN_1 + timedelta(days=1)
    )
    await enroll_articles(db, project_id, [kept, copy], by=BOSS)
    now = datetime.now(UTC)
    db.add_all(
        [
            ArticleDuplicatePair(
                project_id=project_id,
                article_id=copy,
                kept_article_id=kept,
                certain=False,
                label="translated_title",
                score=0.1,
            ),
            ArticleDuplicateCheck(
                project_id=project_id,
                status="done",
                requested_at=now,
                started_at=now,
                finished_at=now,
                rule_version=RULE_VERSION + 1,
            ),
        ]
    )
    await db.flush()

    async def held() -> set[UUID]:
        rows = (await _get(db, project_id, "screening/records"))["rows"]
        return {UUID(row["article_id"]) for row in rows if row["held_as_duplicate"]}

    async def to_screen() -> int:
        cards = (await _get(db, project_id, "overview"))["screening"]
        return cards["title_abstract"]["personal"]["to_screen"]

    status = await _get(db, project_id, "duplicates/check")
    assert (status["groups"], status["check"]["status"]) == (1, "done")
    assert status["check"]["outdated"] is True
    group = await _group(db, project_id)
    assert _ids(group) == [kept, copy]
    assert [c["match_label"] for c in group["copies"]] == [None, "translated_title"]
    assert (await held(), await to_screen()) == ({copy}, 1)

    result = await _answer(db, project_id, group, **{answer: [copy]})

    assert result["remaining"] == []
    (verdict,) = await _rows(db, project_id)
    assert (verdict.basis, verdict.rule) == ("title", None)
    assert (await held(), await to_screen()) == (set(), 1 if answer == "same" else 2)

    _ok(await _undo(db, project_id, result["verdict_ids"]))
    assert await _group(db, project_id) == group
    assert (await held(), await to_screen()) == ({copy}, 1)

    # A check on this process's own rules does not know the match: the question goes.
    await _check(db, project_id)
    status = await _get(db, project_id, "duplicates/check")
    assert (status["groups"], status["check"]["outdated"]) == (0, False)
    assert await held() == set()


async def test_an_answer_to_a_label_this_process_does_not_know_is_by_hand(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The next new label. Patched in: the CHECK of this schema refuses to store one."""

    def of_later_rules(pair: ArticleDuplicatePair) -> Finding:
        return Finding(pair.certain, cast(MatchLabel, "isbn"), pair.score)

    monkeypatch.setattr(duplicate_read_service, "stored_finding", of_later_rules)
    db = db_session
    project_id, _, copy = await _pair(db)

    await _answer(db, project_id, same=[copy])

    (verdict,) = await _rows(db, project_id)
    assert (verdict.verdict, verdict.basis) == ("duplicate", "manual")


async def _waiting(db: AsyncSession, project_id: UUID) -> list[tuple[Any, ...]]:
    pair = ArticleDuplicatePair
    stmt = select(
        pair.article_id, pair.kept_article_id, pair.certain, pair.label, pair.score
    ).where(pair.project_id == project_id)
    return [tuple(row) for row in (await db.execute(stmt)).all()]


@pytest.mark.parametrize("checked", [False, True])
@pytest.mark.parametrize("answer", ["same", "different"])
async def test_a_translated_title_of_an_import_is_asked_answered_and_taken_back(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, answer: str, checked: bool
) -> None:
    db = db_session
    project_id = await make_project(db)
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", AsyncMock())
    records = [
        {
            "title": title,
            "authors": ["Silva, Ana"],
            "publication_year": 2020,
            "ris_fields": {"TI": [title], "TT": [other]},
        }
        for title, other in ((TITLE, PORTUGUESE), (PORTUGUESE, TITLE))
    ]
    file = {"name": "a.ris", "sha256": "a" * 64, "total_records": 2, "import_id": str(uuid4())}
    body = {"records": records, "first_index": 0, "file": file}
    try:
        async with client_as(str(BOSS), db) as client:
            url = f"/api/v1/projects/{project_id}/articles/import/ris"
            assert _ok(await client.post(url, json=body))["created"] == 2
    finally:
        app.dependency_overrides.clear()

    await _check(db, project_id)

    stored = await _waiting(db, project_id)
    ((copy, kept, certain, label, _score),) = stored
    assert (certain, label) == (False, "translated_title")
    group = await _group(db, project_id)
    assert _ids(group) == [kept, copy]
    assert [c["match_label"] for c in group["copies"]] == [None, "translated_title"]
    assert await _rows(db, project_id) == []  # no rule removed it

    result = await _answer(db, project_id, group, **{answer: [copy]})
    (verdict,) = await _rows(db, project_id)
    assert (verdict.basis, verdict.rule) == ("title", None)
    if checked:
        await _check(db, project_id)
        assert await _waiting(db, project_id) == []
    assert await _groups(db, project_id) == []

    _ok(await _undo(db, project_id, result["verdict_ids"]))

    assert await _waiting(db, project_id) == stored
    assert await _group(db, project_id) == group


async def _translations(db: AsyncSession, project_id: UUID, *titles: tuple[str, str]) -> list[UUID]:
    """One record for each (title, translated title), created a day apart: the first is kept."""
    return [
        await make_screening_article(
            db,
            project_id,
            title=title,
            authors=["Silva, Ana"],
            publication_year=2020,
            source_payload={"ris_fields": {"TT": [other]}},
            created_at=JAN_1 + timedelta(days=n),
        )
        for n, (title, other) in enumerate(titles)
    ]


async def test_a_translated_title_is_restored_and_the_restore_taken_back(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _translations(db, project_id, (TITLE, PORTUGUESE), (PORTUGUESE, TITLE))
    await _check(db, project_id)
    await _answer(db, project_id, same=[copy])
    await _check(db, project_id)

    restored = await _restore(db, project_id, copy)

    for _ in range(2):
        assert await _removed_ids(db, project_id) == set()
        assert await _groups(db, project_id) == []
        await _check(db, project_id)
    _ok(await _undo(db, project_id, [restored]))
    await _check(db, project_id)
    assert await _removed_ids(db, project_id) == {copy}
    assert await _groups(db, project_id) == []


async def test_four_translations_are_one_group(db_session: AsyncSession) -> None:
    """The French one names the Portuguese title only, so it is asked against the kept one
    once the Portuguese one is gone."""
    db = db_session
    project_id = await make_project(db)
    english, portuguese, spanish, french = await _translations(
        db,
        project_id,
        (TITLE, "A title that no record has"),
        (PORTUGUESE, TITLE),
        (SPANISH, TITLE),
        (FRENCH, PORTUGUESE),
    )
    await _check(db, project_id)

    group = await _group(db, project_id)
    assert _ids(group) == [english, portuguese, spanish, french]
    label = "translated_title"
    assert [c["match_label"] for c in group["copies"]] == [None, label, label, None]
    assert group["copies"][3]["joined_through"]["article_id"] == str(portuguese)

    result = await _answer(db, project_id, group, same=[portuguese, spanish])
    assert [_ids(g) for g in result["remaining"]] == [[english, french]]
    _ok(await _undo(db, project_id, result["verdict_ids"]))
    assert await _group(db, project_id) == group

    await _answer(db, project_id, group, same=[portuguese, spanish])
    await _answer(db, project_id, different=[french])
    await _check(db, project_id)
    assert await _groups(db, project_id) == []


async def test_a_translated_title_is_the_reason_shown_when_a_removed_copy_had_the_title(
    db_session: AsyncSession,
) -> None:
    """The copy has the very title of a removed record, a better match than its own. The card
    shows the two that are left, whose titles differ, so it gives the reason of those two."""
    db = db_session
    project_id = await make_project(db)
    common = {"authors": ["Silva, Ana"], "publication_year": 2020}
    portuguese = await make_screening_article(
        db,
        project_id,
        title=PORTUGUESE,
        pmid="11",
        source_payload={"ris_fields": {"TT": [TITLE]}},
        **common,
    )
    db.add(
        ArticleFile(
            project_id=project_id,
            article_id=portuguese,
            file_type="pdf",
            storage_key=f"{project_id}/{portuguese}.pdf",
            file_role="MAIN",
        )
    )
    english = await make_screening_article(db, project_id, title=TITLE, pmid="11", **common)
    other = await make_screening_article(db, project_id, title=TITLE, **common)

    await _check(db, project_id)

    assert await _removed_ids(db, project_id) == {english}
    labels = {frozenset(row[:2]): row[3] for row in await _waiting(db, project_id)}
    assert labels == {
        frozenset({portuguese, other}): "translated_title",
        frozenset({english, other}): "title",
    }
    group = await _group(db, project_id)
    assert _ids(group) == [portuguese, other]
    assert [c["match_label"] for c in group["copies"]] == [None, "translated_title"]


async def test_a_project_checked_by_version_2_gets_the_new_question_and_keeps_its_answers(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _translations(db, project_id, (TITLE, PORTUGUESE), (PORTUGUESE, TITLE))
    same = await _articles(db, project_id, 2, title=OTHER_TITLE)
    apart = await _articles(db, project_id, 2, title="Fluid balance and kidney injury in shock")
    waits = await _articles(db, project_id, 2, title="Early antibiotics for septic children")
    with monkeypatch.context() as older:
        older.setattr(duplicate_rules, "_translated_match", lambda *_: False)
        older.setattr(duplicate_check_service, "RULE_VERSION", 2)
        await _check(db, project_id)
        groups = {_ids(g)[0]: g for g in await _groups(db, project_id)}
        assert groups.keys() == {same[0], apart[0], waits[0]}
        await _answer(db, project_id, groups[same[0]], same=[same[1]])
        await _answer(db, project_id, groups[apart[0]], different=[apart[1]])
    answers = await _rows(db, project_id)
    assert (await DuplicateCheckService(db).read(project_id)).outdated is True

    await _check(db, project_id)

    assert (await DuplicateCheckService(db).read(project_id)).outdated is False
    asked = await _groups(db, project_id)
    assert {frozenset(_ids(g)) for g in asked} == {frozenset(waits), frozenset({kept, copy})}
    assert await _rows(db, project_id) == answers
    assert await _removed_ids(db, project_id) == {same[1]}


async def test_undo_stores_no_likeness_that_never_was(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _chain(db, project_id)
    result = await _answer(db, project_id, same=[b, c])
    await _check(db, project_id)

    _ok(await _undo(db, project_id, result["verdict_ids"]))

    stored = await db.execute(
        select(ArticleDuplicatePair.article_id, ArticleDuplicatePair.kept_article_id).where(
            ArticleDuplicatePair.project_id == project_id
        )
    )
    assert {frozenset(row) for row in stored} == {frozenset({a, b}), frozenset({b, c})}


async def test_undo_stores_a_pair_that_a_rule_once_removed(db_session: AsyncSession) -> None:
    """Its records were corrected since and no longer look alike."""
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title=TITLE, created_at=JAN_1)
    b = await make_screening_article(db, project_id, title=OTHER_TITLE)
    await _rule(db, project_id, b, a, "duplicate", by=None)
    await _wait(db, project_id, (b, a))
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=b,
            kept_article_id=a,
            verdict="cleared",
            basis="pmid",
            decided_by=BOSS,
            created_at=JAN_1 + timedelta(days=1),
        )
    )
    await db.flush()
    group = await _group(db, project_id)
    result = await _answer(db, project_id, same=[b])
    await _check(db, project_id)

    _ok(await _undo(db, project_id, result["verdict_ids"]))

    # The label is the one of the rule that removed it: the records say nothing today.
    group["copies"][1]["match_label"] = "pmid"
    assert await _group(db, project_id) == group


async def test_undo_asks_about_the_record_that_stands_for_the_kept_one(
    db_session: AsyncSession,
) -> None:
    """b went into a, and a into top since: b back waits against top."""
    db = db_session
    project_id = await make_project(db)
    top, a, b = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a))
    result = await _answer(db, project_id, same=[b])
    await _wait(db, project_id, (a, top))
    await _answer(db, project_id, same=[a])

    _ok(await _undo(db, project_id, result["verdict_ids"]))

    group = await _group(db, project_id)
    assert _ids(group) == [top, b]
    assert group["copies"][1]["joined_through"]["article_id"] == str(a)
    assert await _removed_ids(db, project_id) == {a}


async def test_undo_is_refused_after_another_ruling(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, a))
    boss = await add_member(db, project_id, "manager")
    result = await _answer(db, project_id, same=[b, c])
    response = await _post(db, project_id, "restore", {"article_id": str(b)}, user=boss)
    _ok(response)
    rows = await _rows(db, project_id)

    _refused(await _undo(db, project_id, result["verdict_ids"]), "DUPLICATE_UNDO_CLOSED")

    # Not even the one still standing.
    assert await _rows(db, project_id) == rows


async def test_only_your_own_rulings_here_are_undone(db_session: AsyncSession) -> None:
    db = db_session
    project_id, _, copy = await _pair(db)
    other, _, foreign_copy = await _pair(db)
    boss = await add_member(db, project_id, "manager")
    (mine,) = (await _answer(db, project_id, same=[copy]))["verdict_ids"]
    (elsewhere,) = (await _answer(db, other, same=[foreign_copy]))["verdict_ids"]

    messages = {
        _refused(response, "NOT_FOUND", 404)["message"]
        for response in (
            await _undo(db, project_id, [mine], user=boss),
            await _undo(db, project_id, [mine, elsewhere]),
            await _undo(db, project_id, [mine, str(uuid4())]),
        )
    }

    assert len(messages) == 1
    assert len(await _rows(db, project_id)) == 1
    # What an Undo wrote is not itself undone.
    _ok(await _undo(db, project_id, [mine]))
    cleared = (await _rows(db, project_id))[-1]
    assert cleared.verdict == "cleared"
    _refused(await _undo(db, project_id, [str(cleared.id)]), "NOT_FOUND", 404)


# --- restore ----------------------------------------------------------------------


@pytest.mark.parametrize("by", ["rule", "person"])
async def test_a_restored_record_stays(db_session: AsyncSession, by: str) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _articles(db, project_id, 2, pmid="77")
    if by == "rule":
        await _check(db, project_id)
    else:
        await _wait(db, project_id, (copy, kept))
        await _answer(db, project_id, same=[copy])
    assert (await _get(db, project_id, "duplicates/removed"))["total"] == 1

    verdict_id = await _restore(db, project_id, copy)

    last = (await _rows(db, project_id))[-1]
    assert (str(last.id), last.verdict, last.decided_by) == (verdict_id, "distinct", BOSS)
    assert (last.article_id, last.kept_article_id) == (copy, kept)
    for _ in range(2):
        assert (await _get(db, project_id, "duplicates/removed"))["total"] == 0
        assert await _groups(db, project_id) == []
        await _check(db, project_id)
    response = await _post(db, project_id, "restore", {"article_id": str(copy)})
    _refused(response, "DUPLICATE_NOT_REMOVED")


async def test_a_restored_record_takes_its_copies_back(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _chain(db, project_id)
    await _answer(db, project_id, same=[b])
    await _check(db, project_id)
    assert _ids(await _group(db, project_id)) == [a, c]

    await _restore(db, project_id, b)

    group = await _group(db, project_id)
    assert _ids(group) == [b, c]
    assert group["copies"][1]["direct"] is True


async def test_a_restored_record_keeps_its_own_removed_copy(db_session: AsyncSession) -> None:
    """b went into a, and a into top: a comes back, and b stays removed into it."""
    db = db_session
    project_id = await make_project(db)
    top, a, b = await _articles(db, project_id, 3)
    await _rule(db, project_id, b, a, "duplicate", by=BOSS)
    await _rule(db, project_id, a, top, "duplicate", by=BOSS)
    assert await _removed_ids(db, project_id) == {a, b}

    await _restore(db, project_id, a)

    assert await _removed_ids(db, project_id) == {b}


async def _removed_pair(db: AsyncSession, by: str) -> tuple[UUID, UUID, UUID]:
    """(project, kept, copy) of a removal of January, by the rule or by a person."""
    project_id = await make_project(db)
    kept, copy = await _articles(db, project_id, 2, pmid="77")
    await set_policy(db, project_id, title_abstract="one_person")
    await enroll_articles(db, project_id, [kept, copy], by=BOSS)
    author = BOSS if by == "person" else None
    await _rule(db, project_id, copy, kept, "duplicate", by=author)
    return project_id, kept, copy


@pytest.mark.parametrize("by", ["rule", "person"])
async def test_undo_of_a_restore_removes_the_record_again(
    db_session: AsyncSession, by: str
) -> None:
    db = db_session
    project_id, kept, copy = await _removed_pair(db, by)
    # An answer from before the removal closes nothing.
    queue = select(ScreeningAssignment.id).where(ScreeningAssignment.article_id == copy)
    assignment = (await db.execute(queue)).scalar_one()
    await add_decision(db, assignment, BOSS, "include", created_at=JAN_1 - timedelta(days=1))
    before = await _everything(db, project_id)
    methods = await _get(db, project_id, "reporting/methods")
    verdict_id = await _restore(db, project_id, copy)
    assert await _everything(db, project_id) != before

    assert _ok(await _undo(db, project_id, [verdict_id])) == {"written": 1}

    assert await _everything(db, project_id) == before
    assert await _get(db, project_id, "reporting/methods") == methods
    first, _, last = await _rows(db, project_id)
    for column in ("article_id", "kept_article_id", "verdict", "basis", "decided_by"):
        assert getattr(last, column) == getattr(first, column)
    for column in ("rule", "rule_version", "score"):
        assert getattr(last, column) == getattr(first, column)


GAINED = [
    "title_abstract",
    "title_abstract_ruling",
    "full_text",
    "extraction",
    "selected",
    "in_study",
]


@pytest.mark.parametrize("gained", [*GAINED, "kept_removed", "kept_moved", "removed_elsewhere"])
async def test_undo_of_a_restore_is_refused_once_the_records_moved_on(
    db_session: AsyncSession, gained: str
) -> None:
    db = db_session
    project_id, kept, copy = await _removed_pair(db, "rule")
    verdict_id = await _restore(db, project_id, copy)
    if gained == "kept_removed":
        top = await make_screening_article(db, project_id)
        await _rule(db, project_id, kept, top, "duplicate", by=BOSS)
    elif gained == "removed_elsewhere":
        (other,) = await _articles(db, project_id, 1, pmid="77")
        await _wait(db, project_id, (copy, other))
        await _answer(db, project_id, same=[copy])
    elif gained == "kept_moved":
        await move_article(db, kept, await make_project(db))
    elif gained in ("selected", "in_study"):
        await {"selected": _select, "in_study": _link}[gained](db, project_id, copy)
    elif gained.startswith("title_abstract"):
        queue = select(ScreeningAssignment.id).where(ScreeningAssignment.article_id == copy)
        assignment = (await db.execute(queue)).scalar_one()
        if gained == "title_abstract":
            await add_decision(db, assignment, BOSS, "include", created_at=datetime.now(UTC))
        else:
            await add_ruling(db, assignment, BOSS, "include")
    else:
        await _give_work(db, project_id, copy, gained)
    rows = len(await _rows(db, project_id))

    _refused(await _undo(db, project_id, [verdict_id]), "DUPLICATE_UNDO_CLOSED")

    assert len(await _rows(db, project_id)) == rows
