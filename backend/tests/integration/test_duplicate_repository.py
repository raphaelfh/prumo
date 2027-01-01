"""What the duplicate rules are told of each record, on real Postgres."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.external_selection import ExternalSelection
from app.models.extraction import ExtractionRun
from app.models.extraction_workflow import ExtractionProposalRecord, ExtractionPublishedState
from app.models.study import Study, StudyReport
from app.repositories.duplicate_repository import DuplicateRepository, extraction_work
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import run_in_extract_at
from tests.integration.helpers.form_answers import answer_form, extract_article, form_cell
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    move_article,
)
from tests.integration.helpers.shared_fixtures import make_project

JAN_3 = datetime(2026, 1, 3, tzinfo=UTC)
LONG_AGO, LATER = datetime(2020, 1, 1, tzinfo=UTC), datetime(2100, 1, 1, tzinfo=UTC)


async def _open_form(db: AsyncSession, project_id: UUID, article_id: UUID) -> ExtractionRun:
    factory = TemplateFactory(db, project_id, SEED.primary_profile)
    template_id = await factory.create()
    await factory.add_study_section(template_id, name="study")
    return await run_in_extract_at(
        db, project_id=project_id, article_id=article_id, template_id=template_id
    )


@pytest.mark.parametrize(
    ("written", "is_work"),
    [
        ("nothing", False),
        ("entry", False),
        ("system", False),
        ("ai", True),
        ("answer", True),
        ("published", True),
    ],
)
async def test_a_form_is_work_once_somebody_answers_the_ai_proposes_or_it_is_published(
    db_session: AsyncSession, written: str, is_work: bool
) -> None:
    """Opening a form, or an entry without an answer, is nobody's work, before and since."""
    db = db_session
    project_id = await make_project(db)
    article = await make_screening_article(db, project_id)
    run = await _open_form(db, project_id, article)
    if written != "nothing":
        entry, field = await form_cell(db, run)
        at = {"run_id": run.id, "instance_id": entry, "field_id": field}
        if written in ("ai", "system"):
            db.add(ExtractionProposalRecord(**at, source=written, proposed_value={"value": "x"}))
        elif written == "published":
            db.add(
                ExtractionPublishedState(
                    **at, value={"value": "x"}, published_by=SEED.primary_profile, version=1
                )
            )
        elif written == "answer":
            await answer_form(db, run)
        await db.flush()

    found = await db.scalar(
        select(Article.id).where(Article.id == article, extraction_work(Article))
    )
    assert (found == article) is is_work
    repo = DuplicateRepository(db)
    since = {
        at: await repo.gained_work_since(project_id=project_id, article_id=article, since=at)
        for at in (LONG_AGO, LATER)
    }
    assert since == {LONG_AGO: is_work, LATER: False}


async def test_extraction_work_is_bound_to_the_project(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, other = await make_project(db), await make_project(db)
    worked, screened, moved = [await make_screening_article(db, project_id) for _ in range(3)]
    (assignment,) = await enroll_articles(db, project_id, [screened], by=SEED.primary_profile)
    await add_decision(db, assignment, SEED.primary_profile, "include")
    await extract_article(db, project_id, worked)
    await extract_article(db, project_id, moved)
    await move_article(db, moved, other)

    stmt = select(Article.id).where(
        Article.id.in_([worked, screened, moved]), extraction_work(Article)
    )
    assert set((await db.execute(stmt)).scalars().all()) == {worked}


async def test_candidate_sources_carry_the_citation_and_what_a_rule_may_not_remove(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, other_project = await make_project(db), await make_project(db)
    by = SEED.primary_profile
    names = ("plain", "answered", "selected", "unselected", "linked", "unlinked", "moved")
    ids = {
        name: await make_screening_article(db, project_id, title=name)
        for name in names
        if name != "moved"
    }
    ids["moved"] = await make_screening_article(db, other_project, title="moved")
    ids["cited"] = await make_screening_article(
        db, project_id, title="cited", authors=["Smith J", "Li W"], volume="12", pages="123-30"
    )
    (assignment,) = await enroll_articles(db, project_id, [ids["answered"]], by=by)
    await add_decision(db, assignment, await add_member(db, project_id, "reviewer"), "include")

    async def select_and_link(
        project: UUID, selected: str, linked: str, *, removed: bool = False
    ) -> None:
        gone = {"removed_at": JAN_3, "removed_by": by} if removed else {}
        study = Study(project_id=project, label="Study", created_by=by)
        db.add(study)
        await db.flush()
        db.add(
            ExternalSelection(
                project_id=project,
                article_id=ids[selected],
                source="Elsewhere",
                created_by=by,
                **gone,
            )
        )
        db.add(
            StudyReport(
                project_id=project,
                study_id=study.id,
                article_id=ids[linked],
                role="primary",
                justification="Same trial",
                created_by=by,
                **gone,
            )
        )
        await db.flush()

    await select_and_link(project_id, "selected", "linked")
    await select_and_link(project_id, "unselected", "unlinked", removed=True)
    # Selected and linked in another project, then moved here: that use stays there.
    await select_and_link(other_project, "moved", "moved")
    await move_article(db, ids["moved"], project_id)

    sources = {
        s.title: s for s in await DuplicateRepository(db).article_sources(project_id=project_id)
    }

    assert set(sources) == set(ids)
    assert {title for title, source in sources.items() if source.protected} == {
        "answered",
        "selected",
        "linked",
    }
    cited, plain = sources["cited"], sources["plain"]
    assert (cited.authors, cited.volume, cited.pages) == (("Smith J", "Li W"), "12", "123-30")
    assert (plain.authors, plain.volume, plain.pages) == ((), None, None)


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ({"ris_fields": {"TT": ["One title", "Another title"], "TI": ["Own"]}}, 2),
        ({"ris_fields": {"TT": "One title"}}, 1),
        ({"ris_fields": {"TT": []}}, 0),
        ({"ris_fields": {"TI": ["Own"]}}, 0),
        ({"ris_fields": {}}, 0),
        ({"data": {"itemType": "journalArticle"}}, 0),
        (None, 0),
    ],
    ids=["list", "one_text", "empty", "no_tag", "no_tags", "zotero", "no_payload"],
)
async def test_a_source_carries_its_translated_titles(
    db_session: AsyncSession, payload: dict[str, Any] | None, expected: int
) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, source_payload=payload)

    (source,) = await DuplicateRepository(db_session).article_sources(project_id=project_id)

    assert source.translated_titles == ("One title", "Another title")[:expected]


async def test_translated_titles_are_read_up_to_a_count_and_a_length(
    db_session: AsyncSession,
) -> None:
    """One over the length is passed over, never cut: a part of a title would match another."""
    project_id = await make_project(db_session)
    longest = "x" * 5_000
    values = [longest + "x", longest, *(f"Title {n}" for n in range(2, 25))]
    await make_screening_article(
        db_session, project_id, source_payload={"ris_fields": {"TT": values}}
    )

    (source,) = await DuplicateRepository(db_session).article_sources(project_id=project_id)

    assert source.translated_titles == tuple(values[1:20])
