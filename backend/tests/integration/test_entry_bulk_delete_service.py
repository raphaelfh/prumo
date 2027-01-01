"""``delete_entries`` — the all-or-nothing property, proved where it shows.

Its endpoint sibling cannot assert this: the error branches call
``db.rollback()``, which unwinds the savepoint the fixture rows were written
in, so a "nothing was deleted" assertion there would pass whether the service
deleted the rows or not. Calling the service directly leaves the rows exactly
as it found them, so the assertion means what it says.

One child FK does NOT cascade: `extraction_published_states.instance_id` is
NO ACTION, DEFERRABLE INITIALLY DEFERRED (verified by SQL against production).
It therefore fires at COMMIT, which this SAVEPOINT-isolated session never
reaches — a savepoint release is not a commit. The endpoint's translation of
that late failure into a 409 is covered where it can be: the direct-call unit
test in `tests/unit/test_entry_bulk_delete_endpoint_unit.py`.

The all-or-nothing property is worth this much care because deleting an entry
otherwise cascades:
``extraction_instances.parent_instance_id`` is ON DELETE CASCADE and four of
the five work tables cascade from ``instance_id``, so a batch that removes six
of eight destroys six entries' reviewer decisions and leaves the reviewer
looking at a tree they did not ask for.
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRunStage
from app.services.entry_bulk_delete_service import (
    EntryNotFoundError,
    EntryNotRepeatingError,
    EntryNotYoursToRemoveError,
    delete_entries,
)
from app.services.extraction_review_service import ExtractionReviewService
from tests.integration.conftest import SEED
from tests.integration.test_entry_group_extraction import _group, _instance, _run_in_extract

pytestmark = pytest.mark.asyncio

COORD = {
    "project_id": SEED.primary_project,
    "article_id": SEED.primary_article,
    "template_id": SEED.primary_template,
    "only_own_of": None,
}


async def _surviving(db: AsyncSession, ids: list[UUID]) -> int:
    return (
        await db.execute(
            text("SELECT count(*) FROM public.extraction_instances WHERE id = ANY(:ids)"),
            {"ids": [str(i) for i in ids]},
        )
    ).scalar_one()


async def _entries(db: AsyncSession, count: int) -> list[UUID]:
    entity_type_id, _key_id, _value_id = await _group(db)
    return [await _instance(db, entity_type_id, f"Entry {i}") for i in range(count)]


async def test_it_deletes_every_named_entry(db_session: AsyncSession) -> None:
    ids = await _entries(db_session, 3)

    deleted = await delete_entries(db_session, instance_ids=ids, **COORD)

    assert deleted == 3
    assert await _surviving(db_session, ids) == 0


async def test_an_unknown_id_leaves_EVERY_other_entry_alone(db_session: AsyncSession) -> None:
    """The reason this endpoint exists rather than a loop of browser deletes:
    a loop would have removed the first two before it hit the third."""
    ids = await _entries(db_session, 2)

    with pytest.raises(EntryNotFoundError):
        await delete_entries(db_session, instance_ids=[*ids, uuid4()], **COORD)

    assert await _surviving(db_session, ids) == 2


async def test_the_unknown_id_is_checked_even_when_it_comes_FIRST(
    db_session: AsyncSession,
) -> None:
    """Order-independence, so the test above cannot pass by accident: with the
    refusal first, a validate-as-you-go loop would also delete nothing. Both
    orders must leave the set whole."""
    ids = await _entries(db_session, 2)

    with pytest.raises(EntryNotFoundError):
        await delete_entries(db_session, instance_ids=[uuid4(), *ids], **COORD)

    assert await _surviving(db_session, ids) == 2


async def test_an_entry_outside_the_coordinate_leaves_the_batch_whole(
    db_session: AsyncSession,
) -> None:
    """BOLA, and the same all-or-nothing rule. The entry really exists — only
    the article in the request differs — and it answers exactly like a missing
    one, so the endpoint is no existence oracle."""
    ids = await _entries(db_session, 2)

    with pytest.raises(EntryNotFoundError):
        await delete_entries(
            db_session,
            instance_ids=ids,
            project_id=SEED.primary_project,
            article_id=uuid4(),
            template_id=SEED.primary_template,
            only_own_of=None,
        )

    assert await _surviving(db_session, ids) == 2


async def test_a_singleton_refuses_and_takes_no_entry_with_it(
    db_session: AsyncSession,
) -> None:
    """A ``cardinality='one'`` instance is scaffolding the session seeds, not
    an entry a reviewer added — and the refusal must not cost the real entries
    named alongside it."""
    entity_type_id, _key_id, _value_id = await _group(db_session, cardinality="one")
    singleton = await _instance(db_session, entity_type_id, "Study summary")
    entries = await _entries(db_session, 2)

    with pytest.raises(EntryNotRepeatingError):
        await delete_entries(db_session, instance_ids=[*entries, singleton], **COORD)

    assert await _surviving(db_session, [*entries, singleton]) == 3


async def test_deleting_an_entry_takes_its_children_with_it(
    db_session: AsyncSession,
) -> None:
    """The cascade is what makes a partial batch expensive, so it is pinned
    here rather than assumed: the child goes with its parent."""
    parent_type, _k, _v = await _group(db_session)
    child_type, _ck, _cv = await _group(db_session, parent=parent_type, label="Validations")
    parent = await _instance(db_session, parent_type, "Cox Model")
    child = await _instance(db_session, child_type, "Internal", parent=parent)

    assert await _surviving(db_session, [child]) == 1

    await delete_entries(db_session, instance_ids=[parent], **COORD)

    assert await _surviving(db_session, [parent, child]) == 0


# --- somebody who is not a manager ---------------------------------------
# The reviewer removes what they added by mistake. Every refusal is the same
# error with the same words: which cause it was would tell a blinded person
# what a colleague did.

ME = SEED.reviewer_profile
COLLEAGUE = SEED.primary_profile


async def _decide(
    db: AsyncSession, run_id: UUID, instance_id: UUID, field_id: UUID, reviewer: UUID
) -> None:
    await ExtractionReviewService(db).record_decision(
        run_id=run_id,
        instance_id=instance_id,
        field_id=field_id,
        reviewer_id=reviewer,
        decision="edit",
        value={"value": "0.81"},
    )


async def _refused(db: AsyncSession, ids: list[UUID]) -> None:
    before = await _surviving(db, ids)
    with pytest.raises(EntryNotYoursToRemoveError) as exc:
        await delete_entries(db, instance_ids=ids, **{**COORD, "only_own_of": ME})
    assert str(exc.value) == "You cannot remove this entry. Ask a manager to remove it."
    assert await _surviving(db, ids) == before


async def test_the_person_who_added_an_entry_removes_it_with_their_answers(
    db_session: AsyncSession,
) -> None:
    group, _key, value = await _group(db_session)
    child_group, _ck, _cv = await _group(
        db_session, parent=group, label="Summary", cardinality="one"
    )
    run = await _run_in_extract(db_session)
    mine = await _instance(db_session, group, "Mine", created_by=ME)
    # Scaffolding made by whoever opened the form first does not count as theirs.
    child = await _instance(db_session, child_group, "Summary", parent=mine, created_by=COLLEAGUE)
    await _decide(db_session, run.id, mine, value, ME)

    await delete_entries(db_session, instance_ids=[mine], **{**COORD, "only_own_of": ME})

    assert await _surviving(db_session, [mine, child]) == 0


async def test_an_entry_somebody_else_added_is_refused_with_the_whole_batch(
    db_session: AsyncSession,
) -> None:
    group, _key, _value = await _group(db_session)
    await _run_in_extract(db_session)
    mine = await _instance(db_session, group, "Mine", created_by=ME)
    theirs = await _instance(db_session, group, "Theirs", created_by=COLLEAGUE)

    await _refused(db_session, [mine, theirs])


async def test_an_entry_a_colleague_answered_in_is_refused(db_session: AsyncSession) -> None:
    group, _key, value = await _group(db_session)
    run = await _run_in_extract(db_session)
    mine = await _instance(db_session, group, "Mine", created_by=ME)
    await _decide(db_session, run.id, mine, value, COLLEAGUE)

    await _refused(db_session, [mine])


async def test_a_colleagues_answer_or_entry_below_it_is_refused(db_session: AsyncSession) -> None:
    group, _key, _value = await _group(db_session)
    nested_group, _nk, nested_value = await _group(db_session, parent=group, label="Validations")
    run = await _run_in_extract(db_session)

    answered = await _instance(db_session, group, "Answered below", created_by=ME)
    nested = await _instance(db_session, nested_group, "Internal", parent=answered, created_by=ME)
    await _decide(db_session, run.id, nested, nested_value, COLLEAGUE)
    await _refused(db_session, [answered])

    extended = await _instance(db_session, group, "Extended below", created_by=ME)
    await _instance(db_session, nested_group, "External", parent=extended, created_by=COLLEAGUE)
    await _refused(db_session, [extended])


async def test_past_extraction_only_a_manager_removes(db_session: AsyncSession) -> None:
    group, _key, _value = await _group(db_session)
    run = await _run_in_extract(db_session)
    mine = await _instance(db_session, group, "Mine", created_by=ME)
    run.stage = ExtractionRunStage.CONSENSUS.value
    await db_session.flush()

    await _refused(db_session, [mine])

    assert await delete_entries(db_session, instance_ids=[mine], **COORD) == 1
