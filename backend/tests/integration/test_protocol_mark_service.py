"""Mark as final, record an amendment, withdraw: the write under the project lock."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.error_handler import AppError
from app.repositories.project_repository import ProjectRepository
from app.schemas.protocol import ProtocolFieldsWrite, ProtocolRead
from app.schemas.protocol_mark import ProtocolMarkRequest
from app.schemas.screening import ScreeningPolicyWrite
from app.services import protocol_page_service
from app.services.protocol_mark_service import mark_protocol
from app.services.protocol_page_service import (
    confirm_review_type,
    read_protocol,
    restore_version,
    save_protocol,
)
from app.services.screening_policy_service import ScreeningPolicyService
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project

session_factory = committed_project.session_factory
project_id = committed_project.project_id

_MANAGER = SEED.primary_profile
#: A second author. The service checks no role: the endpoint has passed the gate.
_OTHER = SEED.reviewer_profile
_CHANGED = "PROTOCOL_CHANGED"
_NOT_POSSIBLE = "PROTOCOL_MARK_NOT_POSSIBLE"


async def _read(db: AsyncSession, pid: UUID) -> ProtocolRead:
    return await read_protocol(db, pid, can_edit=True)


async def _save(db: AsyncSession, pid: UUID, **fields: Any) -> None:
    await save_protocol(
        db,
        pid,
        user_id=_MANAGER,
        base_version=(await _read(db, pid)).base_version,
        fields=ProtocolFieldsWrite.model_validate(fields),
        note=None,
        keep=[],
    )


async def _body(
    db: AsyncSession, pid: UUID, kind: str, reason: str | None = None
) -> ProtocolMarkRequest:
    """A request from the current page."""
    page = await _read(db, pid)
    assert page.marks is not None
    return ProtocolMarkRequest.model_validate(
        {
            "kind": kind,
            "base_version": page.base_version,
            "last_mark": page.marks.last,
            "reason": reason,
        }
    )


async def _send(
    db: AsyncSession, pid: UUID, body: ProtocolMarkRequest, author: UUID = _MANAGER
) -> None:
    await mark_protocol(db, pid, author_id=author, body=body)


async def _mark(db: AsyncSession, pid: UUID, kind: str, reason: str | None = None) -> None:
    await _send(db, pid, await _body(db, pid, kind, reason))


async def _refusal(
    db: AsyncSession, pid: UUID, body: ProtocolMarkRequest, author: UUID = _MANAGER
) -> str:
    with pytest.raises(AppError) as raised:
        await _send(db, pid, body, author)
    assert (raised.value.status_code, raised.value.details) == (409, None)
    return raised.value.code


async def _rows(db: AsyncSession, pid: UUID) -> list[dict[str, Any]]:
    rows = await db.execute(
        text("SELECT * FROM public.protocol_marks WHERE project_id = :p ORDER BY number"),
        {"p": str(pid)},
    )
    return [dict(row) for row in rows.mappings()]


async def _origins(db: AsyncSession, pid: UUID) -> list[str]:
    return [version["origin"] for version in await versions_of(db, pid)]


async def _saved_project(db: AsyncSession) -> UUID:
    """A project with a saved protocol: a starting point and one edit."""
    pid = await make_project(db)
    await _save(db, pid, review_title="A")
    return pid


async def _outside(db: AsyncSession, pid: UUID, title: str) -> None:
    """A change no version records."""
    await db.execute(
        text("UPDATE public.projects SET review_title = :t WHERE id = :p"),
        {"t": title, "p": str(pid)},
    )


async def _answered(db: AsyncSession, pid: UUID) -> tuple[UUID, UUID, UUID]:
    """An article with one answer; the article, its assignment and the decision."""
    article = await make_screening_article(db, pid)
    [assignment] = await enroll_articles(db, pid, [article], by=_MANAGER)
    decision = await add_decision(db, assignment, _MANAGER, "include")
    return article, assignment, decision


async def _begin_screening(db: AsyncSession, pid: UUID, how: str) -> None:
    if how == "choice":
        await set_policy(db, pid, title_abstract="one_person")
        return
    _, assignment, decision = await _answered(db, pid)
    if how == "withdrawn_answer":
        await withdraw_decision(db, assignment, _MANAGER, decision)


@pytest.mark.asyncio
async def test_marking_a_saved_protocol(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    versions = await versions_of(db_session, pid)

    await _mark(db_session, pid, "final")

    [row] = await _rows(db_session, pid)
    assert (row["number"], row["kind"], row["version"]) == (1, "final", versions[-1]["number"])
    assert (row["author_id"], row["reason"], row["screening_begun"]) == (_MANAGER, None, False)
    assert await versions_of(db_session, pid) == versions
    missing = [need.key for need in (await _read(db_session, pid)).needs if need.missing]
    assert row["open_fields"] == missing
    assert {"review_type", "condition_studied", "protocol_metadata.funding"} <= set(missing)
    assert "review_title" not in missing


@pytest.mark.asyncio
async def test_marking_with_no_version_records_the_starting_point(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _outside(db_session, pid, "Older than versions")

    await _mark(db_session, pid, "final")

    assert await _origins(db_session, pid) == ["baseline"]
    assert [row["version"] for row in await _rows(db_session, pid)] == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["final", "amendment"])
async def test_an_outside_change_is_recorded_first(db_session: AsyncSession, step: str) -> None:
    pid = await _saved_project(db_session)
    if step == "amendment":
        await _mark(db_session, pid, "final")
    await _outside(db_session, pid, "Outside")

    await _mark(db_session, pid, step)

    assert await _origins(db_session, pid) == ["baseline", "edit", "external"]
    row = (await _rows(db_session, pid))[-1]
    assert (row["kind"], row["version"]) == (step, 3)


@pytest.mark.asyncio
async def test_marking_does_not_choose_the_review_type(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _outside(db_session, pid, "Older than versions")

    await _mark(db_session, pid, "final")

    page = await _read(db_session, pid)
    assert page.review_type_chosen is False
    assert [need.missing for need in page.needs if need.key == "review_type"] == [True]
    [row] = await _rows(db_session, pid)
    assert "review_type" in row["open_fields"]


@pytest.mark.asyncio
@pytest.mark.parametrize("began", [None, "choice", "answer"])
async def test_the_mark_says_whether_screening_had_begun(
    db_session: AsyncSession, began: str | None
) -> None:
    pid = await _saved_project(db_session)
    if began:
        await _begin_screening(db_session, pid, began)

    await _mark(db_session, pid, "final")
    await _save(db_session, pid, review_title="B")
    await _mark(db_session, pid, "amendment")

    said = [row["screening_begun"] for row in await _rows(db_session, pid)]
    assert said == [began is not None] * 2
    marks = (await _read(db_session, pid)).marks
    assert marks is not None and marks.final is not None
    assert marks.final.screening_begun is (began is not None)


@pytest.mark.asyncio
async def test_the_mark_keeps_what_it_said(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    article, _, _ = await _answered(db_session, pid)
    await _mark(db_session, pid, "final")

    await db_session.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": str(article)})

    page = await _read(db_session, pid)
    assert page.screening_began_at is None
    assert page.marks is not None and page.marks.final is not None
    assert page.marks.final.screening_begun is True
    assert page.marks.can_withdraw is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reason", "stored"),
    [("  Two arms added.  ", "  Two arms added.  "), ("", None), ("   ", None)],
    ids=["text", "empty", "spaces"],
)
async def test_an_amendment_marks_the_live_text(
    db_session: AsyncSession, reason: str, stored: str | None
) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    numbers: list[int | None] = []

    for title in ("B", "C"):
        await _save(db_session, pid, review_title=title)
        await _mark(db_session, pid, "amendment", reason)
        marks = (await _read(db_session, pid)).marks
        assert marks is not None and marks.final is not None
        numbers.append(marks.final.amendment)
        assert marks.final.changed == []
        assert marks.final.version == (await _read(db_session, pid)).version

    assert numbers == [1, 2]
    assert [row["reason"] for row in await _rows(db_session, pid)] == [None, stored, stored]


async def _two_fields(db: AsyncSession, pid: UUID) -> None:
    await _save(db, pid, review_title="B", study_design={"types": ["RCT", "Cohort"]})


async def _put_back(db: AsyncSession, pid: UUID) -> None:
    await _save(db, pid, review_title="B")
    await _save(db, pid, review_title="A")


async def _restore(db: AsyncSession, pid: UUID, number: int) -> None:
    await restore_version(
        db,
        pid,
        number=number,
        user_id=_MANAGER,
        base_version=(await _read(db, pid)).base_version,
    )


async def _restore_the_marked(db: AsyncSession, pid: UUID) -> None:
    await _save(db, pid, review_title="B")
    await _restore(db, pid, 2)


async def _restore_another(db: AsyncSession, pid: UUID) -> None:
    await _restore(db, pid, 1)


async def _change_outside(db: AsyncSession, pid: UUID) -> None:
    await _outside(db, pid, "Outside")


async def _registration(db: AsyncSession, pid: UUID) -> None:
    await _save(db, pid, protocol_metadata={"funding": "None", "country": "Brazil"})


async def _switch(db: AsyncSession, pid: UUID) -> None:
    await _save(db, pid, picots_enabled=False)


async def _confirm(db: AsyncSession, pid: UUID) -> None:
    page = await confirm_review_type(db, pid, user_id=_MANAGER, seen="interventional")
    assert page.review_type_chosen is True


async def _nothing(_db: AsyncSession, _pid: UUID) -> None:
    return None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("change", "expected"),
    [
        (_two_fields, ["review_title", "study_design.types"]),
        (_put_back, []),
        (_restore_the_marked, []),
        (_restore_another, ["review_title"]),
        (_change_outside, ["review_title"]),
        (_registration, []),
        (_switch, []),
        (_confirm, []),
    ],
)
async def test_the_count(db_session: AsyncSession, change: Any, expected: list[str]) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")

    await change(db_session, pid)

    marks = (await _read(db_session, pid)).marks
    assert marks is not None and marks.final is not None
    assert marks.final.changed == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [_nothing, _registration, _switch, _put_back])
async def test_nothing_to_amend_is_refused(db_session: AsyncSession, change: Any) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    await change(db_session, pid)

    code = await _refusal(db_session, pid, await _body(db_session, pid, "amendment"))

    assert code == _NOT_POSSIBLE
    assert len(await _rows(db_session, pid)) == 1


@pytest.mark.asyncio
async def test_withdraw_and_mark_again(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    await _save(db_session, pid, review_title="B")
    await _outside(db_session, pid, "Outside")
    versions = await versions_of(db_session, pid)

    await _mark(db_session, pid, "withdrawn")

    assert await versions_of(db_session, pid) == versions
    marks = (await _read(db_session, pid)).marks
    assert marks is not None
    assert (marks.last, marks.final, marks.can_withdraw) == (2, None, False)

    await _mark(db_session, pid, "final")

    rows = await _rows(db_session, pid)
    assert [(row["number"], row["kind"], row["version"]) for row in rows] == [
        (1, "final", 2),
        (2, "withdrawn", 2),
        (3, "final", 4),
    ]
    assert (rows[1]["open_fields"], rows[1]["screening_begun"]) == ([], False)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("steps", "step"),
    [
        (None, "final"),
        (("final",), "final"),
        ((), "amendment"),
        ((), "withdrawn"),
        (("final", "withdrawn"), "amendment"),
        (("final", "withdrawn"), "withdrawn"),
        (("final", "amendment"), "withdrawn"),
        (("final", "amendment", "screening"), "withdrawn"),
    ],
    ids=[
        "empty_protocol",
        "final_twice",
        "amend_never_marked",
        "withdraw_never_marked",
        "amend_withdrawn",
        "withdraw_twice",
        "withdraw_after_amendment",
        "withdraw_after_amendment_and_screening",
    ],
)
async def test_not_possible(
    db_session: AsyncSession, steps: tuple[str, ...] | None, step: str
) -> None:
    pid = await make_project(db_session)
    if steps is not None:
        await _save(db_session, pid, review_title="A")
        for index, before in enumerate(steps):
            if before == "screening":
                await _begin_screening(db_session, pid, "choice")
                continue
            if before == "amendment":
                await _save(db_session, pid, review_title=f"B{index}")
            await _mark(db_session, pid, before)
        if step == "amendment":
            await _save(db_session, pid, review_title="Changed")
    rows = await _rows(db_session, pid)

    code = await _refusal(db_session, pid, await _body(db_session, pid, step))

    assert code == _NOT_POSSIBLE
    assert await _rows(db_session, pid) == rows


@pytest.mark.asyncio
@pytest.mark.parametrize("began", ["choice", "answer", "withdrawn_answer"])
async def test_withdraw_after_screening_began_is_refused(
    db_session: AsyncSession, began: str
) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    await _begin_screening(db_session, pid, began)

    code = await _refusal(db_session, pid, await _body(db_session, pid, "withdrawn"))

    assert code == "SCREENING_BEGUN"
    assert len(await _rows(db_session, pid)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("old", ["base_version", "last_mark"])
@pytest.mark.parametrize(
    ("steps", "step"),
    [
        ((), "final"),
        (("final",), "amendment"),
        (("final",), "withdrawn"),
        (("final",), "final"),
        ((), "withdrawn"),
    ],
    ids=["final", "amendment", "withdrawn", "final_impossible", "withdrawn_impossible"],
)
async def test_an_old_version_or_an_old_mark_is_refused(
    db_session: AsyncSession, steps: tuple[str, ...], step: str, old: str
) -> None:
    pid = await _saved_project(db_session)
    for before in steps:
        await _mark(db_session, pid, before)
    if step == "amendment":
        await _save(db_session, pid, review_title="Changed")
    body = await _body(db_session, pid, step)
    # Not null for a last mark: after one mark, null would be the first request again.
    stale = {"base_version": body.base_version - 1, "last_mark": 7}
    rows = await _rows(db_session, pid)

    code = await _refusal(db_session, pid, body.model_copy(update={old: stale[old]}))

    assert code == _CHANGED
    assert await _rows(db_session, pid) == rows


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["final", "amendment", "withdrawn"])
async def test_the_same_request_again_adds_nothing(db_session: AsyncSession, step: str) -> None:
    pid = await _saved_project(db_session)
    other = await add_member(db_session, pid, "manager")
    if step != "final":
        await _mark(db_session, pid, "final")
        # A withdrawal then names another version than the text on screen has.
        await _save(db_session, pid, review_title="Changed")
    body = await _body(db_session, pid, step, "why" if step == "amendment" else None)
    await _send(db_session, pid, body)
    page = await _read(db_session, pid)
    rows = await _rows(db_session, pid)

    await _send(db_session, pid, body)

    assert await _read(db_session, pid) == page
    assert await _rows(db_session, pid) == rows
    assert await _refusal(db_session, pid, body, other) == _CHANGED
    assert await _rows(db_session, pid) == rows


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("step", "other"),
    [
        ("final", {"kind": "withdrawn"}),
        ("final", {"base_version": 3}),
        ("amendment", {"reason": "another"}),
        ("amendment", {"base_version": 2}),
    ],
    ids=["kind", "version", "reason", "amendment_version"],
)
async def test_another_request_is_not_the_same_one(
    db_session: AsyncSession, step: str, other: dict[str, Any]
) -> None:
    pid = await _saved_project(db_session)
    if step == "amendment":
        await _mark(db_session, pid, "final")
        await _save(db_session, pid, review_title="Changed")
    body = await _body(db_session, pid, step)
    await _send(db_session, pid, body)

    code = await _refusal(db_session, pid, body.model_copy(update=other))

    assert code == _CHANGED


@pytest.mark.asyncio
async def test_an_old_request_is_not_the_same_one(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    first = await _body(db_session, pid, "final")
    await _send(db_session, pid, first)
    await _mark(db_session, pid, "withdrawn")
    await _mark(db_session, pid, "final")

    assert await _refusal(db_session, pid, first) == _CHANGED


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["changed", "not_possible"])
async def test_a_refused_step_records_no_version(db_session: AsyncSession, why: str) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    await _outside(db_session, pid, "Outside")
    body = await _body(db_session, pid, "amendment" if why == "changed" else "final")
    if why == "changed":
        body = body.model_copy(update={"last_mark": None})

    code = await _refusal(db_session, pid, body)

    assert code == (_CHANGED if why == "changed" else _NOT_POSSIBLE)
    assert await _origins(db_session, pid) == ["baseline", "edit"]


@pytest.mark.asyncio
async def test_a_mark_that_lands_during_a_read_is_left_for_the_next_one(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await _saved_project(db_session)
    body = await _body(db_session, pid, "final")
    real = protocol_page_service.live_state

    async def then_a_mark(db: AsyncSession, project: UUID) -> Any:
        state = await real(db, project)
        await _send(db, project, body)
        return state

    with monkeypatch.context() as patched:
        patched.setattr(protocol_page_service, "live_state", then_a_mark)
        during = (await _read(db_session, pid)).marks
    after = (await _read(db_session, pid)).marks

    assert during is not None and after is not None
    assert (during.last, during.final) == (None, None)
    assert after.last == 1


# --- two real sessions ---


async def _committed_text(
    factory: async_sessionmaker[AsyncSession], pid: UUID, *steps: str
) -> None:
    async with factory() as db:
        await _save(db, pid, review_title="A")
        for step in steps:
            await _mark(db, pid, step)
        await db.commit()


async def _coded(
    db: AsyncSession, pid: UUID, body: ProtocolMarkRequest, author: UUID, refused: list[str]
) -> None:
    try:
        await _send(db, pid, body, author)
    except AppError as error:
        refused.append(error.code)


@pytest.mark.asyncio
async def test_two_managers_mark_at_once_one_wins(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
) -> None:
    await _committed_text(session_factory, project_id)
    async with session_factory() as db:
        body = await _body(db, project_id, "final")
    refused: list[str] = []

    async def first(db: AsyncSession) -> None:
        await _send(db, project_id, body)

    async def second(db: AsyncSession) -> None:
        await _coded(db, project_id, body, _OTHER, refused)

    await committed_project.race(session_factory, first, second)

    assert refused == [_CHANGED]
    async with session_factory() as db:
        assert [row["author_id"] for row in await _rows(db, project_id)] == [_MANAGER]


@pytest.mark.asyncio
@pytest.mark.parametrize("ahead", ["save", "mark"])
async def test_a_save_and_a_mark_at_once(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    ahead: str,
) -> None:
    await _committed_text(session_factory, project_id)
    async with session_factory() as db:
        body = await _body(db, project_id, "final")
    refused: list[str] = []

    async def save(db: AsyncSession) -> None:
        await save_protocol(
            db,
            project_id,
            user_id=_MANAGER,
            base_version=body.base_version,
            fields=ProtocolFieldsWrite(review_title="B"),
            note=None,
            keep=[],
        )

    async def mark(db: AsyncSession) -> None:
        await _coded(db, project_id, body, _MANAGER, refused)

    first, second = (save, mark) if ahead == "save" else (mark, save)
    await committed_project.race(session_factory, first, second)

    async with session_factory() as db:
        marks = (await _read(db, project_id)).marks
    assert marks is not None
    if ahead == "save":
        assert (refused, marks.last) == ([_CHANGED], None)
    else:
        assert refused == []
        assert marks.final is not None and marks.final.changed == ["review_title"]


@pytest.mark.asyncio
@pytest.mark.parametrize("ahead", ["withdrawal", "screening"])
@pytest.mark.parametrize("what", ["choice", "answer"])
async def test_screening_waits_for_a_withdrawal(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    what: str,
    ahead: str,
) -> None:
    await _committed_text(session_factory, project_id, "final")
    async with session_factory() as db:
        body = await _body(db, project_id, "withdrawn")
        article = await make_screening_article(db, project_id)
        [assignment] = await enroll_articles(db, project_id, [article], by=_MANAGER)
        await db.commit()
    refused: list[str] = []

    async def withdraw(db: AsyncSession) -> None:
        await _coded(db, project_id, body, _MANAGER, refused)

    async def screen(db: AsyncSession) -> None:
        if what == "choice":
            await ScreeningPolicyService(db).set(
                project_id,
                _MANAGER,
                ScreeningPolicyWrite(
                    title_abstract="one_person",
                    full_text="none",
                    expected_title_abstract_id=None,
                    expected_full_text_id=None,
                ),
            )
            return
        # The answer's lock and insert. ``decide`` needs a stored choice, which by itself
        # would already refuse the withdrawal.
        await ProjectRepository(db).settings_for_share(project_id)
        await add_decision(db, assignment, _MANAGER, "include")

    first, second = (withdraw, screen) if ahead == "withdrawal" else (screen, withdraw)
    await committed_project.race(session_factory, first, second)

    async with session_factory() as db:
        kinds = [row["kind"] for row in await _rows(db, project_id)]
        began = (await _read(db, project_id)).screening_began_at
    assert began is not None
    if ahead == "withdrawal":
        assert (refused, kinds) == ([], ["final", "withdrawn"])
    else:
        assert (refused, kinds) == (["SCREENING_BEGUN"], ["final"])
