"""Adding, renaming and removing an entry never cross each other or a change of stage.

All take the run lock. Without it, the blank nested entry a colleague adds after the check of
``delete_entries`` goes with the cascade, and nobody is told.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.extraction import ExtractionEntityType, ExtractionField, ExtractionRun
from app.models.extraction_instance import ExtractionInstance
from app.services.entry_bulk_delete_service import EntryNotYoursToRemoveError, delete_entries
from app.services.entry_hierarchy_service import EntryHierarchyService, EntryTargetNotFoundError
from app.services.extraction_review_service import ExtractionReviewService
from app.services.extraction_run_write import EntriesClosedError, RunWriteError
from app.services.instance_identity_service import update_instance_identity
from tests.integration.conftest import SEED, clone_charms, open_session
from tests.integration.helpers import committed_project
from tests.integration.helpers.committed_project import race

project_id = committed_project.project_id
session_factory = committed_project.session_factory

pytestmark = pytest.mark.asyncio

ME = SEED.reviewer_profile
COLLEAGUE = SEED.primary_profile

Sessions = async_sessionmaker[AsyncSession]


@dataclass(frozen=True)
class _Form:
    coordinate: dict[str, UUID]
    nested_group: UUID
    #: The entry I added, with nothing in it.
    mine: UUID
    #: A question of that entry.
    field: UUID

    async def i_remove_mine(self, db: AsyncSession) -> None:
        await delete_entries(db, instance_ids=[self.mine], **self.coordinate, only_own_of=ME)

    async def colleague_adds_below(self, db: AsyncSession) -> None:
        await EntryHierarchyService(db).create_entry(
            **self.coordinate,
            entity_type_id=self.nested_group,
            parent_instance_id=self.mine,
            label="Age",
            entity_key=None,
            user_id=COLLEAGUE,
        )

    async def colleague_renames_mine(self, db: AsyncSession) -> None:
        await update_instance_identity(
            db,
            instance_id=self.mine,
            **self.coordinate,
            actor_id=COLLEAGUE,
            label="Age",
            entity_key=None,
        )

    async def a_manager_removes_mine(self, db: AsyncSession) -> None:
        await delete_entries(db, instance_ids=[self.mine], **self.coordinate, only_own_of=None)

    async def colleague_answers_in_mine(self, db: AsyncSession) -> None:
        run_id = await db.scalar(
            select(ExtractionRun.id).where(
                ExtractionRun.article_id == self.coordinate["article_id"]
            )
        )
        assert run_id is not None
        await ExtractionReviewService(db).record_decision(
            run_id=run_id,
            instance_id=self.mine,
            field_id=self.field,
            reviewer_id=COLLEAGUE,
            decision="edit",
            value={"value": "An answer"},
            enforce_contract=False,
        )

    async def answers_are_published(self, db: AsyncSession) -> None:
        await db.execute(
            update(ExtractionRun)
            .where(ExtractionRun.article_id == self.coordinate["article_id"])
            .values(stage="finalized")
        )


@pytest_asyncio.fixture
async def form(session_factory: Sessions, project_id: UUID) -> AsyncGenerator[_Form, None]:
    article_id = uuid4()
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO public.articles (id, project_id, title, row_version) "
                "VALUES (:id, :pid, 'Entry race', 1)"
            ),
            {"id": str(article_id), "pid": str(project_id)},
        )
        template_id = (await clone_charms(db, project_id, COLLEAGUE)).project_template_id
        groups = {
            group.name: group.id
            for group in (
                await db.execute(
                    select(ExtractionEntityType).where(
                        ExtractionEntityType.project_template_id == template_id
                    )
                )
            ).scalars()
        }
        nested = groups["final_predictors"]
        # A section without a key: adding to it records no answer, so nothing else locks the run.
        await db.execute(
            update(ExtractionField)
            .where(ExtractionField.entity_type_id == nested)
            .values(is_entity_key=False)
        )
        await open_session(
            db,
            project_id=project_id,
            article_id=article_id,
            template_id=template_id,
            user_id=COLLEAGUE,
        )
        coordinate = {
            "project_id": project_id,
            "article_id": article_id,
            "template_id": template_id,
        }
        mine = ExtractionInstance(
            **coordinate,
            entity_type_id=groups["prediction_models"],
            label="Mine",
            sort_order=0,
            created_by=ME,
        )
        db.add(mine)
        await db.commit()
        field = await db.scalar(
            select(ExtractionField.id)
            .where(ExtractionField.entity_type_id == groups["prediction_models"])
            .limit(1)
        )
    assert field is not None
    yield _Form(coordinate=coordinate, nested_group=nested, mine=mine.id, field=field)
    async with session_factory() as db:
        await db.execute(
            text("DELETE FROM public.extraction_instances WHERE project_id = :pid"),
            {"pid": str(project_id)},
        )
        await db.commit()


async def _labels(session_factory: Sessions, form: _Form) -> set[Any]:
    async with session_factory() as db:
        return set(
            (
                await db.execute(
                    select(ExtractionInstance.label).where(
                        ExtractionInstance.project_id == form.coordinate["project_id"],
                        ExtractionInstance.label.in_(["Mine", "Age"]),
                    )
                )
            ).scalars()
        )


async def test_an_entry_being_added_below_keeps_the_one_above(
    session_factory: Sessions, form: _Form
) -> None:
    with pytest.raises(EntryNotYoursToRemoveError):
        await race(session_factory, form.colleague_adds_below, form.i_remove_mine)

    assert await _labels(session_factory, form) == {"Mine", "Age"}


async def test_an_entry_being_removed_takes_no_new_one_below(
    session_factory: Sessions, form: _Form
) -> None:
    with pytest.raises(EntryTargetNotFoundError):
        await race(session_factory, form.i_remove_mine, form.colleague_adds_below)

    assert await _labels(session_factory, form) == set()


@pytest.mark.parametrize("write", ["colleague_adds_below", "colleague_renames_mine"])
async def test_answers_being_published_take_no_entry_change(
    session_factory: Sessions, form: _Form, write: str
) -> None:
    with pytest.raises(EntriesClosedError):
        await race(session_factory, form.answers_are_published, getattr(form, write))

    assert await _labels(session_factory, form) == {"Mine"}


async def test_an_answer_that_waited_for_a_removal_is_told_so(
    session_factory: Sessions, form: _Form
) -> None:
    with pytest.raises(RunWriteError) as refused:
        await race(session_factory, form.a_manager_removes_mine, form.colleague_answers_in_mine)

    assert refused.value.reason == "entry"
