"""Delete one or several entries of a repeating section in ONE transaction.

A batch is not N single deletes: deleting an entry cascades to its child
instances, its values and its reviewer decisions, so a loop that removes six
of eight and then hits a refusal leaves audit-bearing tables in a state no
reviewer asked for and no undo restores. Validating the whole set first and
then issuing one statement makes the batch all-or-nothing.

Who may: a manager, any entry. Anybody else who can review, only an entry
they added and nobody else has answered in (:func:`_assert_own_unanswered`):
an entry added by mistake is theirs to take back, a colleague's answers are
not theirs to destroy.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionEntityType, ExtractionRunStage
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionReviewerDecision,
)
from app.repositories.extraction_repository import ExtractionInstanceRepository
from app.services.extraction_run_write import lock_runs_at


class EntryNotFoundError(Exception):
    """One of the ids is missing, or sits outside the request coordinate.

    404-class, and deliberately ONE error for both cases: a distinct
    "exists but not yours" would make the endpoint an existence oracle for
    entries in projects the caller cannot see. The message names the id the
    caller already sent and nothing else about the row.
    """


class EntryNotRepeatingError(Exception):
    """One of the ids belongs to a section that does not repeat.

    422-class: a ``cardinality='one'`` instance is scaffolding the session
    seeds, not an entry a reviewer added. Deleting one through the entry
    control would empty a section the completion gate still counts, and no
    entry control offers it — so reaching here means a hand-made request.
    """


class EntryNotYoursToRemoveError(Exception):
    """A person who is not a manager may not remove one of these entries.

    403-class, and ONE message for every cause: added by somebody else, a
    colleague has answered in it, or the article is past extraction. For an
    entry the person added themselves, in an article still in extraction, the
    refusal tells that somebody else worked in it, as the count of finished
    reviewers tells too. That is accepted; who it was, and what they answered,
    is never told.
    """

    def __init__(self) -> None:
        super().__init__("You cannot remove this entry. Ask a manager to remove it.")


async def _assert_own_unanswered(
    db: AsyncSession,
    *,
    entries: list[ExtractionInstance],
    stages: Sequence[str],
    user_id: UUID,
) -> None:
    """``user_id`` added every entry and nobody else has put anything in them.

    Every answer is written, and every entry added, under the run's row lock
    (``open_run_for_write``, ``lock_runs_at``), which ``delete_entries`` holds,
    so nothing of a colleague's can land between this check and the delete.
    """
    open_for_answers = ExtractionRunStage.EXTRACT.value in stages
    if not open_for_answers or any(entry.created_by != user_id for entry in entries):
        raise EntryNotYoursToRemoveError

    # Everything the cascade takes: the entries and all that hangs below them.
    subtree = (
        select(ExtractionInstance.id)
        .where(ExtractionInstance.id.in_([entry.id for entry in entries]))
        .cte("subtree", recursive=True)
    )
    subtree = subtree.union_all(
        select(ExtractionInstance.id).where(ExtractionInstance.parent_instance_id == subtree.c.id)
    )
    inside = select(subtree.c.id)
    # A nested entry somebody else added. A singleton child is scaffolding,
    # created by whoever opened the form first: it says nothing.
    nested = (
        select(func.count())
        .select_from(ExtractionInstance)
        .join(ExtractionEntityType, ExtractionEntityType.id == ExtractionInstance.entity_type_id)
        .where(
            ExtractionInstance.id.in_(inside),
            ExtractionInstance.created_by != user_id,
            ExtractionEntityType.cardinality == "many",
        )
    )
    answers = (
        select(func.count())
        .select_from(ExtractionReviewerDecision)
        .where(
            ExtractionReviewerDecision.instance_id.in_(inside),
            ExtractionReviewerDecision.reviewer_id != user_id,
        )
    )
    # An AI proposal is nobody's answer, whoever started the run.
    proposals = (
        select(func.count())
        .select_from(ExtractionProposalRecord)
        .where(
            ExtractionProposalRecord.instance_id.in_(inside),
            ExtractionProposalRecord.source == "human",
            or_(
                ExtractionProposalRecord.source_user_id.is_(None),
                ExtractionProposalRecord.source_user_id != user_id,
            ),
        )
    )
    for count in (nested, answers, proposals):
        if (await db.execute(count)).scalar_one():
            raise EntryNotYoursToRemoveError


async def delete_entries(
    db: AsyncSession,
    *,
    instance_ids: list[UUID],
    project_id: UUID,
    article_id: UUID,
    template_id: UUID,
    only_own_of: UUID | None,
) -> int:
    """Delete every named entry, or none of them. Returns the count.

    ``only_own_of`` is the caller when they are not a manager, and limits the
    delete to entries they added and nobody else has answered in. ``None`` is
    a manager.

    Validation runs over the WHOLE set before the first row is touched, so a
    refusal is inert: the caller sees the same tree it saw before.
    """
    # For a manager too: an answer on its way in lands first and goes with the
    # entry, or waits and is told that the entry was removed.
    stages = await lock_runs_at(
        db, project_id=project_id, article_id=article_id, template_id=template_id
    )
    # The scoped read is the BOLA guard — `get_in_coordinate` holds the one
    # implementation of the instance-in-coordinate predicate, and it binds
    # the scope in the WHERE clause, so a foreign row is never loaded and
    # never locked.
    repo = ExtractionInstanceRepository(db)
    found: list[ExtractionInstance] = []
    for instance_id in instance_ids:
        instance = await repo.get_in_coordinate(
            instance_id,
            project_id=project_id,
            article_id=article_id,
            template_id=template_id,
        )
        if instance is None:
            raise EntryNotFoundError(f"Entry {instance_id} not found")
        found.append(instance)

    # One query for the whole set rather than one per entry: the sections
    # repeat by definition here, so the id list is short and distinct.
    repeating = set(
        (
            await db.execute(
                select(ExtractionEntityType.id).where(
                    ExtractionEntityType.id.in_({i.entity_type_id for i in found}),
                    ExtractionEntityType.cardinality == "many",
                )
            )
        )
        .scalars()
        .all()
    )
    for instance in found:
        if instance.entity_type_id not in repeating:
            raise EntryNotRepeatingError(
                f"Entry {instance.id} belongs to a section that does not repeat"
            )

    if only_own_of is not None:
        await _assert_own_unanswered(
            db,
            entries=found,
            stages=stages,
            user_id=only_own_of,
        )

    await db.execute(delete(ExtractionInstance).where(ExtractionInstance.id.in_(instance_ids)))
    await db.flush()
    return len(instance_ids)
