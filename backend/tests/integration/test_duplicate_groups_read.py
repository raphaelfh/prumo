"""The groups that wait, the removed records and the state of the check, read by page over HTTP."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import ArticleFile
from app.models.article_duplicate import ArticleDuplicatePair, ArticleDuplicateVerdict
from app.models.external_selection import ExternalSelection
from app.models.study import Study, StudyReport
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.screening_repository import ScreeningRepository
from app.services.article_delete_service import delete_project_articles
from app.services.duplicate_read_service import waiting_group_count, waiting_groups
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as, run_in_extract_at
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    move_article,
)
from tests.integration.helpers.shared_fixtures import make_project

BOSS = SEED.primary_profile
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
READS = ("check", "groups", "removed", "removed/ids")


async def _get(
    db: AsyncSession, project_id: UUID, read: str, *, user: UUID = BOSS, **params: Any
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(
                f"/api/v1/projects/{project_id}/duplicates/{read}", params=params
            )
    finally:
        app.dependency_overrides.clear()


async def _read(db: AsyncSession, project_id: UUID, read: str, **params: Any) -> dict[str, Any]:
    response = await _get(db, project_id, read, **params)
    assert response.status_code == 200, response.text
    # The count is made without reading the records: whatever a test stored, it is the same.
    assert await waiting_group_count(db, project_id) == len(await waiting_groups(db, project_id))
    return response.json()["data"]


async def _articles(db: AsyncSession, project_id: UUID, count: int) -> list[UUID]:
    """Records created a day apart: with nothing else to tell them apart, the first is kept."""
    return [
        await make_screening_article(
            db, project_id, title=f"Record {n}", created_at=JAN_1 + timedelta(days=n)
        )
        for n in range(count)
    ]


async def _wait(
    db: AsyncSession, project_id: UUID, *pairs: tuple[UUID, UUID], score: float = 1.0
) -> None:
    """Store (copy, kept) pairs as a check leaves them."""
    db.add_all(
        [
            ArticleDuplicatePair(
                project_id=project_id,
                article_id=copy,
                kept_article_id=kept,
                certain=False,
                label="title",
                score=score,
            )
            for copy, kept in pairs
        ]
    )
    await db.flush()


async def _rule(
    db: AsyncSession,
    project_id: UUID,
    copy: UUID,
    kept: UUID,
    verdict: str = "duplicate",
    *,
    day: int = 0,
    by: UUID | None = BOSS,
) -> None:
    """One verdict; without ``by`` the PMID rule wrote it."""
    author = {"decided_by": by} if by else {"rule": "pmid", "rule_version": 2, "score": 1.0}
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=copy,
            kept_article_id=kept,
            verdict=verdict,
            basis="pmid",
            created_at=JAN_1 + timedelta(days=day),
            **author,
        )
    )
    await db.flush()


def _ids(group: dict[str, Any]) -> list[str]:
    return [c["article_id"] for c in group["copies"]]


async def test_managers_only(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    viewer = await add_member(db, project_id, "viewer")
    outsider = await add_member(db, await make_project(db), "manager")

    for read in READS:
        for caller in (reviewer, viewer, outsider):
            assert (await _get(db, project_id, read, user=caller)).status_code == 403
        assert (await _get(db, project_id, read)).status_code == 200


@pytest.mark.parametrize(
    ("read", "params"),
    [
        ("groups", {"limit": 0}),
        ("groups", {"limit": 51}),
        ("groups", {"offset": -1}),
        ("removed", {"limit": 0}),
        ("removed", {"limit": 101}),
        ("removed", {"offset": -1}),
    ],
)
async def test_a_page_out_of_bounds_is_422(
    db_session: AsyncSession, read: str, params: dict[str, int]
) -> None:
    project_id = await make_project(db_session)
    assert (await _get(db_session, project_id, read, **params)).status_code == 422


async def test_the_status_counts_groups_and_removals(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, d, e, f = await _articles(db, project_id, 6)
    await _wait(db, project_id, (b, a), (c, b), (e, d))
    await _rule(db, project_id, f, a)

    assert await _read(db, project_id, "check") == {
        "check": {"status": "never", "finished_at": None, "records": 6, "outdated": False},
        "groups": 2,
        "removed": 1,
    }


async def test_a_copy_carries_what_the_card_shows(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept = await make_screening_article(
        db,
        project_id,
        title="Kept",
        authors=["Ada", "Bob"],
        publication_year=2020,
        journal_title="Lancet",
        doi="https://doi.org/10.5/P",
        pmid="77",
        abstract="An abstract",
        ingestion_source="ris",
        created_at=JAN_1,
    )
    copy = await make_screening_article(db, project_id, title="Copy")
    await _wait(db, project_id, (copy, kept))
    db.add(
        ArticleFile(
            project_id=project_id,
            article_id=kept,
            file_type="pdf",
            storage_key=f"{project_id}/{kept}.pdf",
            file_role="MAIN",
        )
    )
    await db.flush()

    data = await _read(db, project_id, "groups")

    (expected,) = await waiting_groups(db, project_id)
    assert data == {
        "total": 1,
        "offset": 0,
        "groups": [
            {
                "version": expected.version,
                "more": 0,
                "copies": [
                    {
                        "article_id": str(kept),
                        "title": "Kept",
                        "authors": ["Ada", "Bob"],
                        "publication_year": 2020,
                        "journal_title": "Lancet",
                        "doi": "https://doi.org/10.5/P",
                        "pmid": "77",
                        "abstract": "An abstract",
                        "ingestion_source": "ris",
                        "has_pdf": True,
                        "work": None,
                        "selected": False,
                        "in_study": False,
                        "direct": True,
                        "match_label": None,
                        "joined_through": None,
                        "told_apart": None,
                    },
                    {
                        "article_id": str(copy),
                        "title": "Copy",
                        "authors": [],
                        "publication_year": None,
                        "journal_title": None,
                        "doi": None,
                        "pmid": None,
                        "abstract": None,
                        "ingestion_source": None,
                        "has_pdf": False,
                        "work": None,
                        "selected": False,
                        "in_study": False,
                        "direct": True,
                        "match_label": "title",
                        "joined_through": None,
                        "told_apart": None,
                    },
                ],
            }
        ],
    }


async def test_work_selection_and_study_are_told_and_order_the_kept_copy(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    plain, selected, linked, answered, read, extracted = await _articles(db, project_id, 6)
    await _wait(
        db, project_id, *((c, plain) for c in (selected, linked, answered, read, extracted))
    )
    reviewer = await add_member(db, project_id, "reviewer")
    (first,) = await enroll_articles(db, project_id, [answered], by=BOSS)
    (second,) = await enroll_articles(db, project_id, [read], by=BOSS, phase="full_text")
    for assignment in (first, second):
        await add_decision(db, assignment, reviewer, "include")
    template_id = await TemplateFactory(db, project_id, BOSS).create()
    await run_in_extract_at(
        db, project_id=project_id, article_id=extracted, template_id=template_id
    )
    study = Study(project_id=project_id, label="Study", created_by=BOSS)
    db.add(study)
    await db.flush()
    gone = {"removed_at": JAN_1, "removed_by": BOSS}
    # What was taken back on the plain record does not count.
    for article_id, fields in ((selected, {}), (plain, gone)):
        db.add(
            ExternalSelection(
                project_id=project_id,
                article_id=article_id,
                source="Elsewhere",
                created_by=BOSS,
                **fields,
            )
        )
    for article_id, fields in ((linked, {}), (plain, gone)):
        db.add(
            StudyReport(
                project_id=project_id,
                study_id=study.id,
                article_id=article_id,
                role="primary",
                justification="Same trial",
                created_by=BOSS,
                **fields,
            )
        )
    await db.flush()

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert _ids(group)[0] == str(extracted)
    told = {c["article_id"]: (c["work"], c["selected"], c["in_study"]) for c in group["copies"]}
    assert told == {
        str(extracted): ("extraction", False, False),
        str(read): ("full_text", False, False),
        str(answered): ("title_abstract", False, False),
        str(selected): (None, True, False),
        str(linked): (None, False, True),
        str(plain): (None, False, False),
    }


async def test_a_joined_through_copy_names_its_neighbour(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, b))

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert _ids(group) == [str(a), str(b), str(c)]
    assert [x["direct"] for x in group["copies"]] == [True, True, False]
    assert [x["match_label"] for x in group["copies"]] == [None, "title", None]
    assert [x["joined_through"] for x in group["copies"]] == [
        None,
        None,
        {"article_id": str(b), "title": "Record 1", "removed": False},
    ]


async def test_a_keeper_in_no_stored_pair_is_read_and_the_removed_record_named(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, top = await _articles(db, project_id, 4)
    await _wait(db, project_id, (c, b))
    # b went into a, and a into top: neither keeper is in a stored pair.
    await _rule(db, project_id, b, a, day=1)
    await _rule(db, project_id, a, top, day=2)

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert set(_ids(group)) == {str(top), str(c)}
    (copy,) = group["copies"][1:]
    assert copy["direct"] is False
    assert copy["joined_through"] == {"article_id": str(b), "title": "Record 1", "removed": True}


async def test_an_earlier_ruling_shows_who_and_when(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    boss = await add_member(db, project_id, "manager")
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, a), (c, b))
    await _rule(db, project_id, b, a, "distinct", day=4, by=boss)

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert _ids(group) == [str(a), str(c), str(b)]
    assert [x["told_apart"] for x in group["copies"]] == [
        None,
        None,
        {"at": "2026-01-05T00:00:00Z", "by_name": "Screening Test User"},
    ]


async def _groups_of_two(db: AsyncSession, project_id: UUID, count: int) -> None:
    ids = await _articles(db, project_id, 2 * count)
    for n in range(count):
        await _wait(db, project_id, (ids[2 * n + 1], ids[2 * n]), score=1 - n / 100)


async def test_pages_of_groups_do_not_overlap_and_cover_all(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await _groups_of_two(db, project_id, 7)
    every = [g.version for g in await waiting_groups(db, project_id)]

    seen: list[str] = []
    while len(seen) < 7:
        page = await _read(db, project_id, "groups", offset=len(seen), limit=3)
        assert (page["total"], page["offset"]) == (7, len(seen))
        assert len(page["groups"]) == min(3, 7 - len(seen))
        seen += [g["version"] for g in page["groups"]]

    assert seen == every
    assert len(set(seen)) == 7
    past = await _read(db, project_id, "groups", offset=7, limit=3)
    assert past == {"total": 7, "offset": 7, "groups": []}


async def test_a_page_starts_at_the_group_that_holds_an_article(db_session: AsyncSession) -> None:
    db = db_session
    project_id, other = await make_project(db), await make_project(db)
    await _groups_of_two(db, project_id, 7)
    alone = await make_screening_article(db, project_id)
    (foreign, foreign_copy) = await _articles(db, other, 2)
    await _wait(db, other, (foreign_copy, foreign))
    every = await waiting_groups(db, project_id)

    for copy in every[5].copies:
        page = await _read(db, project_id, "groups", limit=2, article=str(copy.article_id))
        assert (page["total"], page["offset"]) == (7, 5)
        assert [g["version"] for g in page["groups"]] == [g.version for g in every[5:7]]
    for nowhere in (alone, foreign, uuid4()):
        page = await _read(db, project_id, "groups", offset=3, limit=2, article=str(nowhere))
        assert (page["total"], page["offset"]) == (7, 0)
        assert [g["version"] for g in page["groups"]] == [g.version for g in every[:2]]


async def test_a_large_group_is_sent_in_part_until_told_apart(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    ids = await _articles(db, project_id, 30)
    await _wait(db, project_id, *((b, a) for n, a in enumerate(ids) for b in ids[n + 1 :]))

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    (whole,) = await waiting_groups(db, project_id)
    assert (len(whole.copies), group["version"]) == (30, whole.version)
    assert (_ids(group), group["more"]) == ([str(i) for i in ids[:20]], 10)

    # "Different" answers every copy that was sent: the ones not seen yet come next.
    for copy in ids[1:20]:
        await _rule(db, project_id, copy, ids[0], "distinct")
    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert (_ids(group)[:11], group["more"]) == ([str(i) for i in (ids[0], *ids[20:])], 10)
    assert [c["told_apart"] is None for c in group["copies"]] == [True] * 11 + [False] * 9

    for copy in ids[20:]:
        await _rule(db, project_id, copy, ids[0], "distinct")
    (group,) = (await _read(db, project_id, "groups"))["groups"]

    assert _ids(group)[0] == str(ids[1])


async def test_a_page_ends_after_sixty_copies(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    for size, score in ((25, 0.9), (25, 0.8), (19, 0.7), (2, 0.6), (2, 0.5)):
        kept, *copies = await _articles(db, project_id, size)
        await _wait(db, project_id, *((copy, kept) for copy in copies), score=score)

    first = await _read(db, project_id, "groups")
    second = await _read(db, project_id, "groups", offset=3)

    assert [(len(g["copies"]), g["more"]) for g in first["groups"]] == [(20, 5), (20, 5), (19, 0)]
    assert [len(g["copies"]) for g in second["groups"]] == [2, 2]


def _delete_before(
    monkeypatch: pytest.MonkeyPatch,
    owner: type[DuplicateRepository] | type[ScreeningRepository],
    read: str,
    project_id: UUID,
    article_ids: list[UUID],
) -> None:
    """Someone deletes the articles after the request began and before it runs ``read``."""
    real = getattr(owner, read)

    async def late(self: Any, **kwargs: Any) -> Any:
        await delete_project_articles(self.db, project_id=project_id, article_ids=article_ids)
        return await real(self, **kwargs)

    monkeypatch.setattr(owner, read, late)


async def test_a_record_deleted_while_the_groups_are_read_is_left_out(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, kept_gone, d, e, alone, copy_gone = await _articles(db, project_id, 8)
    await _wait(db, project_id, (b, a), (c, b), score=0.9)
    await _wait(db, project_id, (d, kept_gone), (e, kept_gone), score=0.8)
    await _wait(db, project_id, (copy_gone, alone), score=0.7)
    gone = [b, kept_gone, copy_gone]
    _delete_before(monkeypatch, DuplicateRepository, "group_fields", project_id, gone)

    (group,) = (await _read(db, project_id, "groups"))["groups"]

    # Its neighbour is gone, the kept copy of the second group too, and the third is one record.
    assert _ids(group) == [str(a), str(c)]
    assert (group["copies"][1]["direct"], group["copies"][1]["joined_through"]) == (False, None)
    assert group["more"] == 0


async def test_a_record_deleted_while_the_removals_are_read_is_no_error(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, d = await _articles(db, project_id, 4)
    await _rule(db, project_id, b, a, day=1)
    await _rule(db, project_id, d, c, day=2)
    _delete_before(monkeypatch, ScreeningRepository, "count_removed", project_id, [b, c])

    data = await _read(db, project_id, "removed")

    assert (data["total"], len(data["items"])) == (0, 2)
    monkeypatch.undo()
    assert await _read(db, project_id, "removed") == {"total": 0, "items": []}


@pytest.mark.parametrize("phase", ["title_abstract", "full_text"])
async def test_the_groups_never_say_what_a_colleague_answered(
    db_session: AsyncSession, phase: str
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    a, b, c = await _articles(db, project_id, 3)
    await _wait(db, project_id, (b, a), (c, b))
    (assignment,) = await enroll_articles(db, project_id, [b], by=BOSS, phase=phase)

    bodies = []
    for answer in ("include", "exclude", "maybe"):
        reason = "Not ML" if answer == "exclude" else None
        # Undone each time: an earlier answer would stand beside this one and hide a leak.
        async with db.begin_nested() as only_answer:
            await add_decision(db, assignment, reviewer, answer, reason=reason)
            bodies.append(await _read(db, project_id, "groups"))
            await only_answer.rollback()

    assert bodies[0] == bodies[1] == bodies[2]
    assert bodies[0]["groups"][0]["copies"][0]["work"] == phase


async def test_removals_by_rule_and_by_person_newest_first(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    boss = await add_member(db, project_id, "manager")
    a = await make_screening_article(db, project_id, title="Kept", created_at=JAN_1)
    low, high = sorted((uuid4(), uuid4()))  # the older removal has the lower id
    b = await make_screening_article(
        db, project_id, id=low, title="By rule", ingestion_source="ris"
    )
    c = await make_screening_article(db, project_id, id=high, title="By person")
    await _rule(db, project_id, b, a, day=1, by=None)
    await _rule(db, project_id, c, a, day=2, by=boss)

    assert await _read(db, project_id, "removed") == {
        "total": 2,
        "items": [
            {
                "article_id": str(c),
                "title": "By person",
                "ingestion_source": None,
                "kept_article_id": str(a),
                "kept_title": "Kept",
                "rule": None,
                "removed_by_name": "Screening Test User",
                "removed_at": "2026-01-03T00:00:00Z",
            },
            {
                "article_id": str(b),
                "title": "By rule",
                "ingestion_source": "ris",
                "kept_article_id": str(a),
                "kept_title": "Kept",
                "rule": "pmid",
                "removed_by_name": None,
                "removed_at": "2026-01-02T00:00:00Z",
            },
        ],
    }


async def test_pages_of_removals_do_not_overlap_and_cover_all(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, *copies = await _articles(db, project_id, 8)
    for copy in copies:  # all at one moment, as a check writes them
        await _rule(db, project_id, copy, kept, by=None)

    pages = [await _read(db, project_id, "removed", offset=n, limit=3) for n in (0, 3, 6, 9)]

    assert [(p["total"], len(p["items"])) for p in pages] == [(7, 3), (7, 3), (7, 1), (7, 0)]
    seen = [item["article_id"] for page in pages for item in page["items"]]
    assert sorted(seen) == sorted(str(i) for i in copies)
    ids = (await _read(db, project_id, "removed/ids"))["article_ids"]
    assert sorted(ids) == sorted(seen)


async def test_only_what_is_removed_now_and_here_is_listed(db_session: AsyncSession) -> None:
    db = db_session
    project_id, other = await make_project(db), await make_project(db)
    a, b, c, d, e, kept_gone, moved, restored = await _articles(db, project_id, 8)
    # Two current removals of b: it is one record, in the later one.
    await _rule(db, project_id, b, a, day=1)
    await _rule(db, project_id, b, c, day=2)
    await _rule(db, project_id, d, kept_gone, day=3)
    await _rule(db, project_id, moved, a, day=4)
    await _rule(db, project_id, restored, a, day=5)
    await _rule(db, project_id, restored, a, "distinct", day=6)
    await move_article(db, kept_gone, other)
    await move_article(db, moved, other)
    db.expire_all()

    data = await _read(db, project_id, "removed")

    assert data["total"] == 1
    assert [(i["article_id"], i["kept_article_id"]) for i in data["items"]] == [(str(b), str(c))]
    assert await _read(db, project_id, "removed/ids") == {"article_ids": [str(b)]}
    assert (await _read(db, project_id, "check"))["removed"] == 1
    for read in ("removed", "groups"):
        assert (await _read(db, other, read))["total"] == 0


async def test_a_pair_is_asked_only_while_both_records_are_here(db_session: AsyncSession) -> None:
    db = db_session
    project_id, other = await make_project(db), await make_project(db)
    a, b, moved, copy, kept_gone = await _articles(db, project_id, 5)
    (foreign,) = await _articles(db, other, 1)
    await _wait(db, project_id, (b, a), (moved, a), (copy, moved), (copy, kept_gone), (foreign, b))
    # Its keeper leaves, so the removed copy is a record again, with nothing to compare.
    await _rule(db, project_id, copy, kept_gone, day=1)
    await move_article(db, moved, other)
    await move_article(db, kept_gone, other)
    db.expire_all()

    data = await _read(db, project_id, "groups")

    assert [_ids(g) for g in data["groups"]] == [[str(a), str(b)]]
    assert (await _read(db, project_id, "check"))["removed"] == 0
    assert (await _read(db, other, "groups"))["total"] == 0
