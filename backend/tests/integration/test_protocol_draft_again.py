"""Whose text each protocol field is, and when an idea draft may be drawn again."""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.repositories.project_repository import ProjectRepository
from app.schemas.llm_target import LlmTarget
from app.schemas.protocol import ProtocolFieldsWrite
from app.schemas.protocol_draft import ProtocolDraftState
from app.services import protocol_draft_service, protocol_draft_uses
from app.services.project_protocol import write_project_columns
from app.services.protocol_draft_again import Basis, again_basis
from app.services.protocol_draft_engine import DraftEngine
from app.services.protocol_draft_service import draft_state
from app.services.protocol_page_service import read_protocol, restore_version, save_protocol
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from app.worker import queue_health
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.conftest import SEED
from tests.integration.helpers.protocol_drafted import (
    FILLED,
    IDEA,
    PASTED,
    QUESTION,
    QUESTION_KEY,
    REPLY,
    drafted,
    ran,
    started,
)
from tests.integration.helpers.protocol_marked import marked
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


async def _marked_final(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await drafted(db, pid)
    await marked(db, pid)
    return {}


async def _amended(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await _marked_final(db, pid)
    await _save(db, pid, {"condition_studied": "Aphasia"})
    await marked(db, pid, "amendment")
    return {}


async def _final_and_screening_begun(db: AsyncSession, pid: UUID) -> dict[str, Any]:
    await _marked_final(db, pid)
    await set_policy(db, pid, title_abstract="one_person")
    return {}


_NOT_OFFERED = [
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
    (_marked_final, "PROTOCOL_FINAL"),
    (_amended, "PROTOCOL_FINAL"),
    (_final_and_screening_begun, "SCREENING_BEGUN"),
]


@pytest.mark.parametrize(("change", "code"), _NOT_OFFERED)
async def test_not_offered(db_session: AsyncSession, change: Any, code: str) -> None:
    pid = await make_project(db_session)
    asked = await change(db_session, pid)

    assert await _basis(db_session, pid, **asked) == code


async def test_a_withdrawal_brings_the_offer_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _marked_final(db_session, pid)
    assert await _basis(db_session, pid) == "PROTOCOL_FINAL"

    await marked(db_session, pid, "withdrawn")

    assert isinstance(await _basis(db_session, pid), Basis)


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


# --- What the state read says of it ---

_SUGGEST_TEXT = "SUGGEST-TEXT: does walking help after a stroke?"
_REDRAW_TEXT = "REDRAW-TEXT: does walking help after a stroke?"


def _candidate(question: str) -> dict[str, Any]:
    return {
        "question": question,
        "review_type": "interventional",
        "choose_if": "whether walking helps",
        "assumes": "That you want to test an action.",
        "condition": "Stroke",
        "keywords": ["walking"],
    }


_FIRST = "Does walking speed up gait after a stroke?"
_SECOND = "How is walking measured after a stroke?"


def _offering(*questions: str) -> RecordedLlm:
    candidates = [_candidate(question) for question in questions or (_FIRST, _SECOND)]
    return RecordedLlm(question={"answerable": False, "candidates": candidates})


#: A redraw's reply that changes something.
_REDRAWN = {**REPLY, "review_title": "Gait after stroke: a systematic review"}


class _Broken:
    async def __call__(self, **_kwargs: Any) -> Any:
        raise RuntimeError("the provider failed")


@pytest.fixture
def alive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)


def _engine_of_the_state(monkeypatch: pytest.MonkeyPatch, *, deployment_key: bool) -> None:
    async def engine(*_args: Any, **_kwargs: Any) -> DraftEngine:
        target = LlmTarget(provider="openai", model="gpt-test")
        return DraftEngine(target, deployment_key=deployment_key)

    monkeypatch.setattr(protocol_draft_service, "draft_engine", engine)


async def _state(db: AsyncSession, pid: UUID, user: UUID = _AUTHOR) -> ProtocolDraftState:
    return await draft_state(db, pid, user_id=user)


async def _suggested(
    db: AsyncSession,
    pid: UUID,
    basis: UUID,
    *,
    body: str = _SUGGEST_TEXT,
    llm: Any = None,
    **more: Any,
) -> UUID:
    draft_id = await started(db, pid, again=basis, body=body, kind="suggest", **more)
    await ran(db, draft_id, llm or _offering())
    return draft_id


async def _redrawn(
    db: AsyncSession,
    pid: UUID,
    basis: UUID,
    *,
    llm: Any = None,
    body: str = _REDRAW_TEXT,
    **more: Any,
) -> UUID:
    draft_id = await started(db, pid, again=basis, body=body, **more)
    await ran(db, draft_id, llm or RecordedLlm(draft=_REDRAWN))
    return draft_id


async def _outcome(db: AsyncSession, draft_id: UUID) -> str:
    return await db.scalar(
        text("SELECT outcome FROM public.protocol_drafts WHERE id = :id"), {"id": str(draft_id)}
    )


def _questions(state: ProtocolDraftState) -> tuple[UUID, list[str]]:
    assert state.again is not None and state.again.ask is not None
    return state.again.ask.draft_id, [item.question for item in state.again.ask.candidates]


async def test_the_state_offers_it_with_the_kept_idea(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)

    state = await _state(db_session, pid)

    assert state.again is not None and state.draft is not None
    assert state.again.model_dump() == {
        "draft_id": basis,
        "version": await _latest(db_session, pid),
        "idea": IDEA,
        "ask": None,
        "questions_until": None,
    }
    assert (state.draft.replaces, state.draft.kept_fields) == (False, [])


@pytest.mark.parametrize(
    ("change", "code"),
    # A start names a draft and the state read takes the last one, so no id cases.
    [case for case in _NOT_OFFERED if case[0] not in (_older_id, _unknown_id)],
)
async def test_each_reason_not_to_offer_reads_null(
    db_session: AsyncSession, change: Any, code: str
) -> None:
    del code  # the read gives no reason
    pid = await make_project(db_session)
    asked = await change(db_session, pid)

    state = await _state(db_session, pid, asked.get("user", _AUTHOR))

    assert state.again is None


@pytest.mark.usefixtures("alive")
async def test_it_stays_while_my_suggestion_runs_and_goes_while_a_draft_does(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    colleague = await _manager(db_session, pid)

    suggestion = await started(db_session, pid, again=basis, kind="suggest")
    mine = await _state(db_session, pid)
    theirs = await _state(db_session, pid, colleague)

    assert mine.draft is not None and (mine.draft.status, mine.draft.kind) == (
        "running",
        "suggest",
    )
    assert mine.again is not None and mine.again.draft_id == basis
    assert (mine.draft.replaces, theirs.again) == (False, None)

    await ran(db_session, suggestion, _offering())
    await started(db_session, pid, again=basis)
    redrawing = await _state(db_session, pid)
    seen = await _state(db_session, pid, colleague)

    assert redrawing.again is None
    assert redrawing.draft is not None and seen.draft is not None
    assert (redrawing.draft.replaces, seen.draft.replaces) == (True, True)


@pytest.mark.usefixtures("alive")
async def test_it_goes_while_a_colleagues_draft_runs(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await drafted(db_session, pid)
    colleague = await _manager(db_session, pid)
    await started(db_session, pid, again=None, user=colleague, kind="draft")

    assert (await _state(db_session, pid)).again is None


@pytest.mark.usefixtures("alive")
async def test_suggestions_are_in_again_only(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    colleague = await _manager(db_session, pid)
    suggestion = await _suggested(db_session, pid, basis)

    state = await _state(db_session, pid)

    assert _questions(state) == (suggestion, [_FIRST, _SECOND])
    assert state.again is not None and state.again.ask is not None
    assert state.again.ask.version == await _latest(db_session, pid)
    assert state.again.idea == _SUGGEST_TEXT
    assert state.draft is not None
    assert (state.draft.kind, state.draft.ask, state.draft.input_text) == ("suggest", None, None)

    failed = await started(db_session, pid, again=None, user=colleague, body=PASTED)
    await ran(db_session, failed, _Broken())
    state = await _state(db_session, pid)

    assert state.kept is not None and state.kept.id == suggestion
    assert (state.kept.ask, state.kept.input_text) == (None, None)
    assert _questions(state) == (suggestion, [_FIRST, _SECOND])


@pytest.mark.usefixtures("alive")
async def test_a_save_of_another_field_keeps_the_suggestions(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    suggestion = await _suggested(db_session, pid, basis)

    await _save(db_session, pid, {"review_title": "My own title"})
    state = await _state(db_session, pid)

    assert _questions(state) == (suggestion, [_FIRST, _SECOND])
    assert state.again is not None
    assert (state.again.idea, state.again.version) == (
        _SUGGEST_TEXT,
        await _latest(db_session, pid),
    )


@pytest.mark.usefixtures("alive")
async def test_a_failed_redraw_brings_the_same_suggestions_back(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    suggestion = await _suggested(db_session, pid, basis)

    redraw = await _redrawn(
        db_session, pid, basis, llm=_Broken(), body=None, choice=(suggestion, 1)
    )
    state = await _state(db_session, pid)

    assert await _outcome(db_session, redraw) == "failed"
    assert _questions(state) == (suggestion, [_FIRST, _SECOND])
    assert state.draft is not None
    assert (state.draft.id, state.draft.replaces) == (redraw, True)
    assert (state.draft.ask, state.draft.input_text) == (None, None)

    later = await _suggested(db_session, pid, basis, body="A later text", llm=_offering())
    failed = await _suggested(db_session, pid, basis, body="The last text", llm=_Broken())
    state = await _state(db_session, pid)

    assert await _outcome(db_session, failed) == "failed"
    assert _questions(state) == (later, [_FIRST, _SECOND])
    assert state.again is not None and state.again.idea == "The last text"


@pytest.mark.usefixtures("alive")
async def test_a_done_redraw_ends_them(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    await _suggested(db_session, pid, basis)

    redraw = await _redrawn(db_session, pid, basis)
    state = await _state(db_session, pid)

    assert await _outcome(db_session, redraw) == "done"
    assert state.again is not None
    assert (state.again.draft_id, state.again.ask, state.again.idea) == (redraw, None, _REDRAW_TEXT)
    assert state.draft is not None and state.draft.replaces


async def _asked_suggestion(db: AsyncSession, pid: UUID, basis: UUID) -> str:
    await _suggested(db, pid, basis)
    return _SUGGEST_TEXT


async def _failed_redraw(db: AsyncSession, pid: UUID, basis: UUID) -> str:
    await _redrawn(db, pid, basis, llm=_Broken())
    return _REDRAW_TEXT


async def _empty_redraw(db: AsyncSession, pid: UUID, basis: UUID) -> str:
    redraw = await _redrawn(db, pid, basis, llm=RecordedLlm(draft={}))
    assert await _outcome(db, redraw) == "nothing"
    return _REDRAW_TEXT


@pytest.mark.parametrize("end", [_asked_suggestion, _failed_redraw, _empty_redraw])
@pytest.mark.usefixtures("alive")
async def test_an_unused_text_comes_back_when_the_offer_ends(
    db_session: AsyncSession, end: Any
) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    typed = await end(db_session, pid, basis)

    offered = await _state(db_session, pid)

    assert offered.again is not None and offered.again.idea == typed
    assert offered.draft is not None and offered.draft.input_text is None

    await _save(db_session, pid, {"protocol_metadata": {"review_question": _OTHER_QUESTION}})
    ended = await _state(db_session, pid)

    assert ended.again is None
    assert ended.draft is not None and ended.draft.input_text == typed

    await db_session.execute(
        text(
            "UPDATE public.protocol_drafts SET deadline = clock_timestamp() - interval '8 days' "
            "WHERE project_id = :p"
        ),
        {"p": str(pid)},
    )
    late = await _state(db_session, pid)

    assert (late.draft, late.kept) == (None, None)


@pytest.mark.usefixtures("alive")
async def test_a_colleagues_running_draft_does_not_give_the_text_back_yet(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    suggestion = await started(db_session, pid, again=basis, kind="suggest", body="My own words")
    await ran(db_session, suggestion, _offering())
    colleague = await _manager(db_session, pid)
    running = await started(db_session, pid, again=None, user=colleague, kind="draft")

    waiting = await _state(db_session, pid)

    assert waiting.again is None
    assert waiting.kept is not None and waiting.kept.input_text is None

    await ran(db_session, running, RecordedLlm(draft={}))
    after = await _state(db_session, pid)

    assert after.again is not None and after.again.idea == "My own words"
    assert after.kept is not None and after.kept.input_text is None


@pytest.mark.usefixtures("alive")
async def test_no_question_left_says_until_when(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(protocol_draft_uses, "QUESTION_DAILY_LIMIT", 1)
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 10)
    await db_session.execute(
        text("DELETE FROM public.protocol_draft_uses WHERE user_id = :u"), {"u": str(_AUTHOR)}
    )
    _engine_of_the_state(monkeypatch, deployment_key=True)
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    before = await _state(db_session, pid)

    suggestion = await started(db_session, pid, again=basis, kind="suggest", deployment_key=True)
    await ran(db_session, suggestion, _offering(), key_scope="global_service")
    full = await _state(db_session, pid)
    _engine_of_the_state(monkeypatch, deployment_key=False)
    own = await _state(db_session, pid)

    used = await db_session.scalar(
        text(
            "SELECT created_at FROM public.protocol_draft_uses "
            "WHERE draft_id = :d AND kind = 'question'"
        ),
        {"d": str(suggestion)},
    )
    assert before.again is not None and before.again.questions_until is None
    assert full.again is not None and full.again.questions_until == used + timedelta(hours=24)
    assert own.again is not None and own.again.questions_until is None


@pytest.mark.usefixtures("alive")
async def test_kept_fields_survive_a_reload_until_the_next_save(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    await _save(db_session, pid, {"condition_studied": "Aphasia"})
    redraw = await _redrawn(db_session, pid, basis)

    first, reloaded = await _state(db_session, pid), await _state(db_session, pid)

    for state in (first, reloaded):
        assert state.draft is not None
        assert (state.draft.id, state.draft.status) == (redraw, "done")
        assert state.draft.kept_fields == ["condition_studied"]

    await _save(db_session, pid, {"review_title": "My own title"})

    assert (await _state(db_session, pid)).draft is None


@pytest.mark.usefixtures("alive")
async def test_a_redraw_that_changed_nothing_names_no_kept_field(
    db_session: AsyncSession,
) -> None:
    """The fields it would keep are stored all the same; the page is not told of them."""
    pid = await make_project(db_session)
    basis = await drafted(db_session, pid)
    await _save(db_session, pid, {"condition_studied": "Aphasia"})
    redraw = await _redrawn(
        db_session, pid, basis, llm=RecordedLlm(draft={"condition_studied": "Stroke"})
    )

    state = await _state(db_session, pid)

    stored = await db_session.scalar(
        text("SELECT result->'kept' FROM public.protocol_drafts WHERE id = :id"),
        {"id": str(redraw)},
    )
    assert stored == ["condition_studied"]
    assert state.draft is not None
    assert (state.draft.status, state.draft.kept_fields) == ("nothing", [])


@pytest.mark.usefixtures("alive")
async def test_another_projects_suggestions_are_not_mine_here(db_session: AsyncSession) -> None:
    mine, other = await make_project(db_session), await make_project(db_session)
    mine_basis = await drafted(db_session, mine)
    suggestion = await _suggested(db_session, mine, mine_basis)
    other_basis = await drafted(db_session, other)

    await _suggested(
        db_session,
        other,
        other_basis,
        body="Another project's text",
        llm=_offering("Another project's question?", "Its second question?"),
    )
    state = await _state(db_session, mine)

    assert state.again is not None
    assert (state.again.draft_id, state.again.idea) == (mine_basis, _SUGGEST_TEXT)
    assert _questions(state) == (suggestion, [_FIRST, _SECOND])
