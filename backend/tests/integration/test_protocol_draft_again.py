"""Whose text each protocol field is, and when an idea draft may be drawn again."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.project_repository import ProjectRepository
from app.schemas.protocol import ProtocolFieldsWrite
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_again import Basis, again_basis
from app.services.protocol_page_service import read_protocol, restore_version, save_protocol
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from tests.integration.conftest import SEED
from tests.integration.helpers.protocol_drafted import (
    FILLED,
    PASTED,
    QUESTION,
    QUESTION_KEY,
    REPLY,
    drafted,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio

_AUTHOR = SEED.primary_profile
_INCLUSION = "picots.population.inclusion"
_OTHER_QUESTION = "Does cycling improve balance in adults after a stroke?"


async def _basis(
    db: AsyncSession, pid: UUID, user: UUID = _AUTHOR, draft_id: UUID | None = None
) -> Any:
    return await again_basis(db, pid, user_id=user, draft_id=draft_id)


async def _save(db: AsyncSession, pid: UUID, fields: dict[str, Any], user: UUID = _AUTHOR) -> None:
    base = (await read_protocol(db, pid, can_edit=True)).base_version
    await save_protocol(
        db,
        pid,
        user_id=user,
        base_version=base,
        fields=ProtocolFieldsWrite.model_validate(fields),
        note=None,
        keep=[],
    )


async def _write(db: AsyncSession, pid: UUID, **columns: Any) -> None:
    project = await ProjectRepository(db).lock_for_update(pid)
    assert project is not None
    await write_project_columns(db, project, columns=columns)


async def _as_agent(db: AsyncSession, pid: UUID, **columns: Any) -> None:
    actor = VersionActor(
        user_id=_AUTHOR, origin="agent", agent_connection_id=uuid4(), agent_name="Agent"
    )
    await versioned_write(db, pid, actor=actor, write=lambda: _write(db, pid, **columns))


async def _restore(db: AsyncSession, pid: UUID, number: int) -> None:
    base = (await read_protocol(db, pid, can_edit=True)).base_version
    await restore_version(db, pid, number=number, user_id=_AUTHOR, base_version=base)


async def _latest(db: AsyncSession, pid: UUID) -> int:
    number = await latest_version_number(db, pid)
    assert number is not None
    return number


async def _metadata(db: AsyncSession, pid: UUID, **keys: str) -> dict[str, Any]:
    project = await ProjectRepository(db).get_fresh(pid)
    assert project is not None
    return {**project.protocol_metadata, **keys}


async def _manager(db: AsyncSession, pid: UUID) -> UUID:
    return await add_member(db, pid, "manager")


async def test_offered_to_the_author_of_the_last_idea_draft(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await drafted(db_session, pid)

    for named in (None, draft_id):
        basis = await _basis(db_session, pid, draft_id=named)

        assert isinstance(basis, Basis)
        assert basis.draft.id == draft_id
        assert basis.draft.created_by == _AUTHOR
        assert basis.draft.question == QUESTION
        assert basis.draft.version == await _latest(db_session, pid)
        assert basis.idea_fields == FILLED
        assert basis.state.project.id == pid


async def _not_the_author(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    return {"user": await _manager(db, pid)}


async def _no_draft(_db: AsyncSession, _pid: UUID) -> dict[str, Any]:
    return {}


async def _only_pasted(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid, body=PASTED)
    return {}


async def _older_id(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    first = await drafted(db, pid)
    await _save(db, pid, {"condition_studied": ""})
    await drafted(db, pid)
    return {"draft_id": first}


async def _unknown_id(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    return {"draft_id": uuid4()}


async def _question_saved(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    await _save(db, pid, {"protocol_metadata": {"review_question": _OTHER_QUESTION}})
    return {}


async def _question_saved_by_colleague(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    colleague = await _manager(db, pid)
    await _save(db, pid, {"protocol_metadata": {"review_question": _OTHER_QUESTION}}, colleague)
    return {}


async def _question_saved_by_agent(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    changed = await _metadata(db, pid, review_question=_OTHER_QUESTION)
    await _as_agent(db, pid, protocol_metadata=changed)
    return {}


async def _question_changed_outside(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    changed = await _metadata(db, pid, review_question=_OTHER_QUESTION)
    await _write(db, pid, protocol_metadata=changed)
    return {}


async def _question_retyped(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    """Word for word what the draft proposed, but a person's now."""
    await drafted(db, pid)
    for question in (_OTHER_QUESTION, QUESTION):
        await _save(db, pid, {"protocol_metadata": {"review_question": question}})
    return {}


async def _question_put_back_by_agent(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    """The draft's exact question stands again, so only whose text it is can refuse."""
    await drafted(db, pid)
    for question in (_OTHER_QUESTION, QUESTION):
        changed = await _metadata(db, pid, review_question=question)
        await _as_agent(db, pid, protocol_metadata=changed)
    return {}


async def _question_put_back_outside(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    await _save(db, pid, {"protocol_metadata": {"review_question": _OTHER_QUESTION}})
    changed = await _metadata(db, pid, review_question=QUESTION)
    await _write(db, pid, protocol_metadata=changed)
    return {}


async def _choice_stored(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    await set_policy(db, pid, title_abstract="one_person")
    return {}


async def _answer_without_a_choice(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    article = await make_screening_article(db, pid)
    (assignment,) = await enroll_articles(db, pid, [article], by=_AUTHOR)
    await add_decision(db, assignment, _AUTHOR, "include")
    return {}


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (_not_the_author, "DRAFTED_AGAIN"),
        (_no_draft, "DRAFTED_AGAIN"),
        (_only_pasted, "DRAFTED_AGAIN"),
        (_older_id, "DRAFTED_AGAIN"),
        (_unknown_id, "DRAFTED_AGAIN"),
        (_question_saved, "QUESTION_CHANGED"),
        (_question_saved_by_colleague, "QUESTION_CHANGED"),
        (_question_saved_by_agent, "QUESTION_CHANGED"),
        (_question_changed_outside, "QUESTION_CHANGED"),
        (_question_retyped, "QUESTION_CHANGED"),
        (_question_put_back_by_agent, "QUESTION_CHANGED"),
        (_question_put_back_outside, "QUESTION_CHANGED"),
        (_choice_stored, "SCREENING_BEGUN"),
        (_answer_without_a_choice, "SCREENING_BEGUN"),
    ],
)
async def test_not_offered(db_session: AsyncSession, change: Any, code: str) -> None:
    pid = await make_project(db_session)
    asked = await change(db_session, pid)

    assert await _basis(db_session, pid, **asked) == code


async def test_a_record_only_enrolled_leaves_the_offer(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    article = await make_screening_article(db_session, pid)
    await enroll_articles(db_session, pid, [article], by=_AUTHOR)

    assert isinstance(await _basis(db_session, pid), Basis)


async def test_another_projects_drafts_count_for_nothing(db_session: AsyncSession) -> None:
    mine, other = await make_project(db_session), await make_project(db_session)
    mine_id = await drafted(db_session, mine)
    other_id = await drafted(db_session, other)

    basis = await _basis(db_session, mine)

    assert isinstance(basis, Basis)
    assert (basis.draft.id, basis.idea_fields) == (mine_id, FILLED)
    assert await _basis(db_session, mine, draft_id=other_id) == "DRAFTED_AGAIN"


async def _author_saves(db: AsyncSession, pid: UUID) -> str:
    await _save(db, pid, {"condition_studied": "Aphasia"})
    return "condition_studied"


async def _colleague_saves(db: AsyncSession, pid: UUID) -> str:
    await _save(db, pid, {"condition_studied": "Aphasia"}, await _manager(db, pid))
    return "condition_studied"


async def _one_item_saved(db: AsyncSession, pid: UUID) -> str:
    slot = {"inclusion": ["Aged 18 or over", "Had two strokes"]}
    await _save(db, pid, {"picots": {"population": slot}})
    return _INCLUSION


async def _agent_writes(db: AsyncSession, pid: UUID) -> str:
    await _as_agent(db, pid, condition_studied="Aphasia")
    return "condition_studied"


async def _pasted_fills(db: AsyncSession, pid: UUID) -> str:
    await _save(db, pid, {"condition_studied": ""})
    draft_id = await drafted(db, pid, body=PASTED)
    # Or the field would be the person's only because this draft wrote nothing.
    row = (
        await db.execute(
            text("SELECT outcome, filled FROM public.protocol_drafts WHERE id = :id"),
            {"id": str(draft_id)},
        )
    ).one()
    assert row.outcome == "done"
    assert "condition_studied" in row.filled
    return "condition_studied"


async def _an_idea_fills_again(db: AsyncSession, pid: UUID) -> str:
    await _save(db, pid, {"condition_studied": ""})
    await drafted(db, pid)
    return "condition_studied"


async def _changed_outside(db: AsyncSession, pid: UUID) -> str:
    await _write(db, pid, condition_studied="Aphasia")
    return "condition_studied"


async def _outside_then_a_version(db: AsyncSession, pid: UUID) -> str:
    await _write(db, pid, condition_studied="Aphasia")
    await _save(db, pid, {"review_rationale": "Because."})
    return "condition_studied"


async def _restored_to_the_draft(db: AsyncSession, pid: UUID) -> str:
    number = await _latest(db, pid)
    await _save(db, pid, {"condition_studied": "Aphasia"})
    await _restore(db, pid, number)
    return "condition_studied"


async def _restored_to_a_persons(db: AsyncSession, pid: UUID) -> str:
    await _save(db, pid, {"condition_studied": "Aphasia"})
    number = await _latest(db, pid)
    await _save(db, pid, {"condition_studied": ""})
    await drafted(db, pid)
    await _restore(db, pid, number)
    return "condition_studied"


@pytest.mark.parametrize(
    ("change", "field_stays_idea_text"),
    [
        (_author_saves, False),
        (_colleague_saves, False),
        (_one_item_saved, False),
        (_agent_writes, False),
        (_pasted_fills, False),
        (_an_idea_fills_again, True),
        (_changed_outside, False),
        (_outside_then_a_version, False),
        (_restored_to_the_draft, True),
        (_restored_to_a_persons, False),
    ],
)
async def test_whose_text_it_is(
    db_session: AsyncSession, change: Any, field_stays_idea_text: bool
) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)

    field = await change(db_session, pid)
    basis = await _basis(db_session, pid)

    assert isinstance(basis, Basis)
    assert (field in basis.idea_fields) is field_stays_idea_text
    assert "review_title" in basis.idea_fields  # untouched by every change


async def test_a_field_only_in_the_starting_point_is_nobodys(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _write(db_session, pid, review_title="Typed before any version")
    await drafted(db_session, pid)

    basis = await _basis(db_session, pid)

    assert isinstance(basis, Basis)
    assert basis.idea_fields == FILLED - {"review_title"}


async def test_a_restore_to_an_older_question_is_not_offered(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    first = await _latest(db_session, pid)
    await _save(db_session, pid, {"protocol_metadata": {"review_question": ""}})
    other = {**REPLY, "protocol_metadata__review_question": _OTHER_QUESTION}
    await drafted(db_session, pid, reply=other)
    second = await _latest(db_session, pid)

    await _restore(db_session, pid, first)
    refused = await _basis(db_session, pid)
    await _restore(db_session, pid, second)
    restored_back = await _basis(db_session, pid)

    assert refused == "QUESTION_CHANGED"
    assert isinstance(restored_back, Basis)
    assert QUESTION_KEY in restored_back.idea_fields


async def test_the_same_question_drawn_again_is_offered(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    await _save(db_session, pid, {"protocol_metadata": {"review_question": ""}})
    again = await drafted(db_session, pid)

    basis = await _basis(db_session, pid)

    assert isinstance(basis, Basis)
    assert (basis.draft.id, basis.draft.question) == (again, QUESTION)


async def test_another_edited_field_leaves_the_offer(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    await _save(db_session, pid, {"review_title": "My own title"})

    basis = await _basis(db_session, pid)

    assert isinstance(basis, Basis)
    assert basis.idea_fields == FILLED - {"review_title"}


async def test_only_a_draft_that_wrote_counts(db_session: AsyncSession) -> None:
    """A draft that ended with nothing is not the last idea draft."""
    pid = await make_project(db_session)
    draft_id = await drafted(db_session, pid)
    colleague = await _manager(db_session, pid)
    await drafted(db_session, pid, user=colleague)  # nothing is empty: it writes nothing
    outcomes = await db_session.scalars(
        text("SELECT outcome FROM public.protocol_drafts WHERE project_id = :p ORDER BY 1"),
        {"p": str(pid)},
    )
    assert list(outcomes) == ["done", "nothing"]

    basis = await _basis(db_session, pid)

    assert isinstance(basis, Basis)
    assert basis.draft.id == draft_id
