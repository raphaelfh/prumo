"""The AI stops at an article that was removed as a duplicate (ADR 0029).

The worker asks before it reads the PDF and before each paid step. The first refusal ends the
attempt, which then says why.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.models.extraction import ExtractionRun
from app.models.extraction_attempt import ExtractionAttempt
from app.models.extraction_workflow import ExtractionProposalRecord
from app.schemas.extraction_attempt import AttemptScope
from app.services.article_read_service import ArticleRemovedDuplicateError
from app.services.extraction_attempt_service import ExtractionAttemptService
from tests.fakes.recorded_llm import Call, RecordedLlm
from tests.integration.conftest import SEED
from tests.integration.helpers.ai_extraction import (
    attempt_on,
    extraction,
    request,
    seed_article_text,
)
from tests.integration.helpers.batch_fixtures import remove_as_duplicate
from tests.integration.helpers.form_answers import answer_form
from tests.integration.helpers.template_fixtures import add_field, add_section
from tests.integration.test_extraction_attempt_repository import graph as attempt_graph

pytestmark = pytest.mark.asyncio

graph = attempt_graph

REASON = "This article was removed as a duplicate. A manager can undo that in Duplicates."
CITED = {"value": "late", "evidence": [{"block_ref": "p1·b0", "quote": "late citation"}]}


@dataclass
class _Scene:
    db: AsyncSession
    scope: AttemptScope
    sessions: async_sessionmaker[AsyncSession]
    #: The two top-level sections with one value each, and an entry with two sections of its own.
    study: UUID
    entry: UUID

    async def remove(self, _call: Call | None = None) -> None:
        async with self.sessions() as other:
            await remove_as_duplicate(other, self.scope.project_id, self.scope.article_id)
            await other.commit()

    def payload(self, flow: str) -> Any:
        ids = {
            "section": {"entity_type_id": self.study},
            "entry": {"parent_instance_id": self.entry},
            "top_level": {},
            "full_pass": {"extract_all_sections": True},
        }[flow]
        return request(
            project_id=self.scope.project_id,
            article_id=self.scope.article_id,
            template_id=self.scope.template_id,
            run_id=self.scope.run_id,
            **ids,
        )

    async def run(self, fake: RecordedLlm, flow: str, **options: Any) -> Any:
        return await extraction(self.db, fake, owns_transactions=True, **options).run_from_request(
            self.payload(flow)
        )


@pytest_asyncio.fixture
async def scene(graph: Any, _engine: AsyncEngine) -> AsyncIterator[_Scene]:
    db, scope, iid, _ = graph
    study = await db.scalar(
        text("SELECT entity_type_id FROM extraction_instances WHERE id = :id"), {"id": iid}
    )
    second = await add_section(db, scope.template_id, "second")
    await add_field(db, second, "value")
    group = await add_section(
        db, scope.template_id, "group", cardinality="many", entry_label="entry", sort_order=100
    )
    for name in ("first_child", "second_child"):
        await add_field(
            db, await add_section(db, scope.template_id, name, parent_id=group), "value"
        )
    entry = uuid4()
    await db.execute(
        text(
            "INSERT INTO extraction_instances "
            "(id, project_id, template_id, entity_type_id, article_id, label, created_by) "
            "VALUES (:id, :pid, :tid, :et, :aid, 'Entry', :uid)"
        ),
        {
            "id": entry,
            "pid": scope.project_id,
            "tid": scope.template_id,
            "et": group,
            "aid": scope.article_id,
            "uid": SEED.primary_profile,
        },
    )
    await seed_article_text(
        db, "late citation", project_id=scope.project_id, article_id=scope.article_id
    )
    await db.commit()
    yield _Scene(db, scope, async_sessionmaker(_engine, expire_on_commit=False), study, entry)


FLOWS = ["section", "entry", "top_level", "full_pass"]


@pytest.mark.parametrize("flow", FLOWS)
async def test_nothing_is_read_or_asked_for_an_article_already_removed(
    scene: _Scene, flow: str
) -> None:
    class _Storage:
        async def download(self, *_a: Any, **_k: Any) -> bytes:
            raise AssertionError("the PDF was read")

    # Without text blocks the PDF itself would be read.
    await scene.db.execute(
        text(
            "DELETE FROM article_text_blocks WHERE article_file_id IN "
            "(SELECT id FROM article_files WHERE article_id = :aid)"
        ),
        {"aid": scene.scope.article_id},
    )
    await scene.db.commit()
    await scene.remove()
    fake = RecordedLlm()

    with pytest.raises(ArticleRemovedDuplicateError, match="removed as a duplicate"):
        await scene.run(fake, flow, storage=_Storage())

    assert fake.calls == []


@pytest.mark.parametrize("flow", FLOWS)
async def test_a_removal_while_the_model_answers_ends_the_attempt_at_that_call(
    scene: _Scene, flow: str
) -> None:
    fake = RecordedLlm(fields={"value": CITED}, during=scene.remove)

    with pytest.raises(ArticleRemovedDuplicateError):
        await scene.run(fake, flow)

    assert len(fake.calls) == 1
    await scene.db.rollback()
    assert not (
        await scene.db.scalars(
            select(ExtractionProposalRecord.id).where(
                ExtractionProposalRecord.run_id == scene.scope.run_id
            )
        )
    ).all()


async def test_a_long_section_stops_between_its_calls(scene: _Scene) -> None:
    for index in range(250):
        await add_field(scene.db, scene.study, f"f{index}")
    await scene.db.commit()

    whole = RecordedLlm()
    await scene.run(whole, "section")
    assert len(whole.calls) > 1

    # A value the AI proposed is work: take it back, so the article may be removed again.
    await scene.db.execute(
        text("DELETE FROM extraction_proposal_records WHERE run_id = :id"),
        {"id": scene.scope.run_id},
    )
    await scene.db.commit()
    stopped = RecordedLlm(during=scene.remove)
    with pytest.raises(ArticleRemovedDuplicateError):
        await scene.run(stopped, "section")
    assert len(stopped.calls) == 1


async def test_the_attempt_says_that_the_article_was_removed(scene: _Scene) -> None:
    run = await scene.db.get(ExtractionRun, scene.scope.run_id)
    assert run is not None
    # Verified mode: the second pass is a paid call too.
    attempt_id = (await attempt_on(scene.db, run, mode="verified")).id
    await scene.db.commit()
    fake = RecordedLlm(fields={"value": CITED}, during=scene.remove)

    async def operation(_attempt: ExtractionAttempt) -> dict[str, Any]:
        await scene.run(fake, "top_level", attempt_id=attempt_id)
        raise AssertionError("the attempt went on")

    async with scene.sessions() as ownership:
        with pytest.raises(ArticleRemovedDuplicateError):
            await ExtractionAttemptService(ownership).execute_attempt(attempt_id, operation)
    await scene.db.commit()  # as the worker does for a run it marked failed

    assert len(fake.calls) == 1
    async with scene.sessions() as read:
        attempt = await read.get(ExtractionAttempt, attempt_id)
        ended = await read.get(ExtractionRun, scene.scope.run_id)
    assert attempt is not None and ended is not None
    assert (attempt.status, attempt.error_code, attempt.error) == (
        "failed",
        "ARTICLE_REMOVED_DUPLICATE",
        REASON,
    )
    assert (ended.status, ended.error_message) == ("failed", REASON)


async def test_an_article_removed_with_work_in_its_form_is_still_read(scene: _Scene) -> None:
    run = await scene.db.get(ExtractionRun, scene.scope.run_id)
    assert run is not None
    await answer_form(scene.db, run)
    await scene.db.commit()
    await scene.remove()
    fake = RecordedLlm()

    await scene.run(fake, "section")

    assert len(fake.calls) == 1


async def test_nothing_is_open_while_the_model_answers(scene: _Scene) -> None:
    """The project is held for the question only: the next duplicate check does not wait."""
    seen: list[bool] = []

    async def during(_call: Call) -> None:
        seen.append(scene.db.in_transaction())
        async with scene.sessions() as other:
            await other.execute(
                text("SELECT 1 FROM projects WHERE id = :id FOR UPDATE NOWAIT"),
                {"id": scene.scope.project_id},
            )
            await other.rollback()

    run = await scene.db.get(ExtractionRun, scene.scope.run_id)
    assert run is not None
    attempt_id = (await attempt_on(scene.db, run, mode="verified")).id
    await scene.db.commit()
    fake = RecordedLlm(fields={"value": CITED}, during=during)
    await scene.run(fake, "section", attempt_id=attempt_id)

    # Extract, verify, and the judge of the one citation.
    assert len(fake.calls) == 3
    assert seen == [False] * 3
