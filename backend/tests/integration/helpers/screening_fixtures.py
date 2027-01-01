"""Screening integration builders: members, articles, assignments, decisions.

Later screening suites extend this file. ``make_project`` lives in
``shared_fixtures.py``. Timestamp trap: ``db_session`` is one outer
transaction, so a default ``enrolled_at`` (``now()``) ties; ``created_at`` is
``clock_timestamp()`` and does not. A test that needs "latest" still seeds the
earlier row with an explicit past ``created_at``; the queue's order is ``queue_order``.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.screening import (
    FULL_TEXT,
    TITLE_ABSTRACT,
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningPolicy,
)
from tests.integration.conftest import SEED


async def add_member(db: AsyncSession, project_id: UUID, role: str) -> UUID:
    """A brand-new user (auth.users + profile) joined to ``project_id`` as ``role``."""
    user_id = uuid4()
    email = f"{user_id}@integration-test.prumo.local"
    await db.execute(
        text(
            "INSERT INTO auth.users (id, email, instance_id, aud, role) "
            "VALUES (:id, :email, '00000000-0000-0000-0000-000000000000', "
            "'authenticated', 'authenticated')"
        ),
        {"id": str(user_id), "email": email},
    )
    await db.execute(
        text(
            "INSERT INTO public.profiles (id, email, full_name) "
            "VALUES (:id, :email, 'Screening Test User') "
            "ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name"
        ),
        {"id": str(user_id), "email": email},
    )
    await db.execute(
        text(
            "INSERT INTO public.project_members (id, project_id, user_id, role) "
            "VALUES (gen_random_uuid(), :pid, :uid, :role)"
        ),
        {"pid": str(project_id), "uid": str(user_id), "role": role},
    )
    await db.flush()
    return user_id


async def make_screening_article(db: AsyncSession, project_id: UUID, **fields: Any) -> UUID:
    """An ORM ``Article`` in ``project_id``; flush only."""
    fields.setdefault("title", "Screening article")
    article = Article(project_id=project_id, **fields)
    db.add(article)
    await db.flush()
    return article.id


async def enroll_articles(
    db: AsyncSession,
    project_id: UUID,
    article_ids: Sequence[UUID],
    *,
    by: UUID,
    enrolled_at: datetime | None = None,
    phase: str = TITLE_ABSTRACT,
) -> list[UUID]:
    """The articles' assignments, in input order: the ones the triggers made, else new.

    ``by`` and ``enrolled_at`` replace what is stored; ``None`` is the SQL default ``now()``.
    """
    if not article_ids:
        return []
    values = {"project_id": project_id, "phase": phase, "enrolled_by": by}
    if enrolled_at is not None:
        values["enrolled_at"] = enrolled_at
    stmt = insert(ScreeningAssignment).values([{**values, "article_id": a} for a in article_ids])
    rows = await db.execute(
        stmt.on_conflict_do_update(
            constraint="uq_screening_assignments_article_phase",
            set_={
                "enrolled_by": stmt.excluded.enrolled_by,
                "enrolled_at": stmt.excluded.enrolled_at,
            },
        ).returning(ScreeningAssignment.article_id, ScreeningAssignment.id)
    )
    ids = dict(rows.tuples().all())
    return [ids[article_id] for article_id in article_ids]


def queue_order(assignment_ids: Sequence[UUID]) -> list[UUID]:
    """The ids as the queue lists them: by ``md5(assignment id)``."""
    return sorted(assignment_ids, key=lambda i: hashlib.md5(str(i).encode()).hexdigest())


async def add_decision(
    db: AsyncSession,
    assignment_id: UUID,
    reviewer_id: UUID,
    decision: str,
    *,
    reason: str | None = None,
    rationale: str | None = None,
    created_at: datetime | None = None,
    ai_suggestion_id: UUID | None = None,
    sorting_version: int | None = None,
) -> UUID:
    """One decision row; ``None`` dates it an hour back, so the hold never applies to it."""
    row = ScreeningDecision(
        assignment_id=assignment_id,
        reviewer_id=reviewer_id,
        decision=decision,
        exclusion_reason=reason,
        rationale=rationale,
        ai_suggestion_id=ai_suggestion_id,
        ai_visible_at_decision=ai_suggestion_id is not None,
        sorting_version=sorting_version,
        created_at=func.clock_timestamp() - timedelta(hours=1)
        if created_at is None
        else created_at,
    )
    db.add(row)
    await db.flush()
    return row.id


async def add_ruling(
    db: AsyncSession,
    assignment_id: UUID,
    decided_by: UUID,
    decision: str,
    *,
    reason: str | None = None,
    selected: UUID | None = None,
    created_at: datetime | None = None,
    ai_suggestion_id: UUID | None = None,
) -> UUID:
    """One arbitration row, for setup; ``None`` keeps the SQL default ``clock_timestamp()``."""
    row = ScreeningArbitration(
        assignment_id=assignment_id,
        decided_by=decided_by,
        decision=decision,
        exclusion_reason=reason,
        selected_decision_id=selected,
        ai_suggestion_id=ai_suggestion_id,
        ai_visible_at_decision=ai_suggestion_id is not None,
        **({} if created_at is None else {"created_at": created_at}),
    )
    db.add(row)
    await db.flush()
    return row.id


async def remove_duplicate(
    db: AsyncSession, project_id: UUID, article_id: UUID, kept_article_id: UUID
) -> None:
    """A manual ``duplicate`` verdict removing ``article_id`` in favour of ``kept_article_id``."""
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=article_id,
            kept_article_id=kept_article_id,
            verdict="duplicate",
            basis="manual",
            decided_by=SEED.primary_profile,
        )
    )
    await db.flush()


async def withdraw_decision(
    db: AsyncSession, assignment_id: UUID, reviewer_id: UUID, decision_id: UUID
) -> None:
    """The row an undo appends."""
    db.add(
        ScreeningDecision(
            assignment_id=assignment_id,
            reviewer_id=reviewer_id,
            decision="withdrawn",
            withdraws_id=decision_id,
        )
    )
    await db.flush()


async def move_article(db: AsyncSession, article_id: UUID, to_project: UUID) -> None:
    """An article that changed project, its assignment left behind: rows from before 0127 stand so.

    The rule of 0127 is set aside for the change; the save after it enters the article.
    """
    to = {"to": str(to_project), "aid": str(article_id)}
    change = text("UPDATE public.articles SET project_id = :to WHERE id = :aid")
    await db.execute(text("SET LOCAL session_replication_role = replica"))
    await db.execute(change, to)
    await db.execute(text("SET LOCAL session_replication_role = origin"))
    await db.execute(change, to)


async def set_policy(
    db: AsyncSession,
    project_id: UUID,
    *,
    title_abstract: str,
    full_text: str = "none",
    at: datetime | None = None,
) -> None:
    """Store who decides in both phases; ``None`` dates them two hours back, so every later
    answer falls under them."""
    for phase, decides in ((TITLE_ABSTRACT, title_abstract), (FULL_TEXT, full_text)):
        db.add(
            ScreeningPolicy(
                project_id=project_id,
                phase=phase,
                decides=decides,
                created_at=at or func.clock_timestamp() - timedelta(hours=2),
            )
        )
        await db.flush()
