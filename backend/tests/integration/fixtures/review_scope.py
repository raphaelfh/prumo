"""The eight-report review project every scope slice tests against.

Title/abstract has ONE reviewer, full text has TWO. Reports (all in one fresh project):
inclusion_a / inclusion_b  title/abstract include; full text decided include by both
full_text_exclusion        title/abstract include; full text excluded by both
not_retrieved              title/abstract include; full text not_retrieved by both
awaiting_full_text         title/abstract include; not enrolled in full text
unresolved                 title/abstract include; full text conflict (include vs exclude)
removed_duplicate          title/abstract include; removed as a duplicate of inclusion_a
never_enrolled             in no phase
Full text on: the included set is {inclusion_a, inclusion_b}. Full text off it is the six
live title/abstract includes (``title_abstract_includes``).
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT
from app.repositories.project_repository import ProjectRepository
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    set_reviewer_count,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


@dataclass(frozen=True)
class ReviewScope:
    project_id: UUID
    reviewer_1: UUID
    reviewer_2: UUID
    viewer: UUID
    inclusion_a: UUID
    inclusion_b: UUID
    full_text_exclusion: UUID
    not_retrieved: UUID
    awaiting_full_text: UUID
    unresolved: UUID
    removed_duplicate: UUID
    never_enrolled: UUID
    ta_assignments: dict[UUID, UUID]  # article id -> title/abstract assignment id
    ft_assignments: dict[UUID, UUID]  # article id -> full-text assignment id

    @property
    def included(self) -> set[UUID]:
        return {self.inclusion_a, self.inclusion_b}

    @property
    def title_abstract_includes(self) -> set[UUID]:
        return self.included | {
            self.full_text_exclusion,
            self.not_retrieved,
            self.awaiting_full_text,
            self.unresolved,
        }

    @property
    def non_removed(self) -> set[UUID]:
        return self.title_abstract_includes | {self.never_enrolled}


async def turn_full_text_off(db: AsyncSession, project_id: UUID) -> None:
    """Drop ``full_text_reviewer_count``; the full-text assignments stay as rows."""
    await ProjectRepository(db).update_settings_key(
        project_id,
        "screening",
        lambda old: {k: v for k, v in (old or {}).items() if k != "full_text_reviewer_count"},
    )


async def build_review_scope(db: AsyncSession) -> ReviewScope:
    project_id = await make_project(db)
    r1 = await add_member(db, project_id, "reviewer")
    r2 = await add_member(db, project_id, "reviewer")
    viewer = await add_member(db, project_id, "viewer")
    await set_reviewer_count(db, project_id, 1)
    await set_reviewer_count(db, project_id, 2, key="full_text_reviewer_count")
    titles = [
        "Inclusion A",
        "Inclusion B",
        "Full-text exclusion",
        "Not retrieved",
        "Awaiting full text",
        "Unresolved",
        "Removed duplicate",
        "Never enrolled",
    ]
    a, b, fte, nr, awaiting, unresolved, removed, never = [
        await make_screening_article(db, project_id, title=t) for t in titles
    ]
    enrolled = [a, b, fte, nr, awaiting, unresolved, removed]
    ta = dict(
        zip(enrolled, await enroll_articles(db, project_id, enrolled, by=MANAGER), strict=True)
    )
    for article_id in enrolled:
        await add_decision(db, ta[article_id], r1, "include")
    in_full_text = [a, b, fte, nr, unresolved]
    ft = dict(
        zip(
            in_full_text,
            await enroll_articles(db, project_id, in_full_text, by=MANAGER, phase=FULL_TEXT),
            strict=True,
        )
    )
    for article_id in (a, b):
        await add_decision(db, ft[article_id], r1, "include")
        await add_decision(db, ft[article_id], r2, "include")
    for reviewer in (r1, r2):
        await add_decision(db, ft[fte], reviewer, "exclude", reason="Wrong population")
        await add_decision(db, ft[nr], reviewer, "not_retrieved")
    await add_decision(db, ft[unresolved], r1, "include")
    await add_decision(db, ft[unresolved], r2, "exclude", reason="Not ML")
    await remove_duplicate(db, project_id, removed, a)
    return ReviewScope(
        project_id, r1, r2, viewer, a, b, fte, nr, awaiting, unresolved, removed, never, ta, ft
    )
