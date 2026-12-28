"""A committed project with a protocol, records and two reviewers, for suggested key terms."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

from sqlalchemy import select, text

from app.models.screening_term import ScreeningTerm, ScreeningTermRun
from app.repositories.screening_term_repository import ScreeningTermRepository
from app.schemas.screening_terms import KeyTermAdd
from app.services.protocol_facts_service import criterion_id
from app.services.screening_term_service import add_term
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import enroll_articles, make_screening_article
from tests.integration.helpers.search_quota import committed_member
from tests.integration.helpers.shared_fixtures import throwaway_project

ADULTS = "Adults who had a stroke"
ADULTS_ID, RATS_ID = criterion_id("include", ADULTS), criterion_id("exclude", "Rats")
RECORDS = (
    ("Aphasia after a zztitle", "Speech therapy at home."),
    ("Speech therapies", None),
    ("Another", "Cost of care."),
)


class TermScene:
    def __init__(self, factory: Factory, project_id: UUID, ana: UUID, bia: UUID) -> None:
        self.factory, self.project_id, self.ana, self.bia = factory, project_id, ana, bia
        self.articles: list[UUID] = []
        self.records: list[UUID] = []

    async def sql(self, statement: str, **params: Any) -> None:
        async with self.factory() as db:
            await db.execute(text(statement), {"pid": str(self.project_id)} | params)
            await db.commit()

    async def criteria(self, *inclusion: str, exclusion: tuple[str, ...] = ("Rats",)) -> None:
        await self.sql(
            "UPDATE public.projects SET eligibility_criteria = CAST(:criteria AS jsonb), "
            "review_keywords = CAST(:keywords AS jsonb) WHERE id = :pid",
            criteria=json.dumps({"inclusion": inclusion, "exclusion": exclusion}),
            keywords=json.dumps(["telehealth"]),
        )

    async def switch_protocol_off(self) -> None:
        await self.sql(
            "UPDATE public.projects SET settings = settings || "
            """CAST('{"ai_context": {"picots": false}}' AS jsonb) WHERE id = :pid"""
        )

    async def set_role(self, person: UUID, role: str) -> None:
        await self.sql(
            "UPDATE public.project_members SET role = :role "
            "WHERE project_id = :pid AND user_id = :uid",
            role=role,
            uid=str(person),
        )

    async def add_word(self, person: UUID, word: str) -> None:
        async with self.factory() as db:
            await add_term(
                db,
                project_id=self.project_id,
                person_id=person,
                ref=None,
                body=KeyTermAdd(text=word),
            )
            await db.commit()

    async def rows(self) -> list[ScreeningTerm]:
        async with self.factory() as db:
            return await ScreeningTermRepository(db).rows(self.project_id)

    async def runs(self) -> list[ScreeningTermRun]:
        async with self.factory() as db:
            found = await db.scalars(
                select(ScreeningTermRun)
                .where(ScreeningTermRun.project_id == self.project_id)
                .order_by(ScreeningTermRun.created_at)
            )
            return list(found)


@asynccontextmanager
async def term_scene(factory: Factory) -> AsyncIterator[TermScene]:
    async with throwaway_project(factory) as pid:
        ana, bia = [await committed_member(factory, pid) for _ in range(2)]
        scene = TermScene(factory, pid, ana, bia)
        await scene.criteria(ADULTS)
        async with factory() as db:
            for title, abstract in RECORDS:
                scene.articles.append(
                    await make_screening_article(db, pid, title=title, abstract=abstract)
                )
            scene.records = await enroll_articles(db, pid, scene.articles, by=SEED.primary_profile)
            await db.commit()
        yield scene
