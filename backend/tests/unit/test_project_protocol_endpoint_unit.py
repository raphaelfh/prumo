"""The GET /projects/{id}/protocol handler coroutine, called directly.

httpx ASGITransport registers no coverage for handler lines; the route end to
end is ``test_protocol_page_read``.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import TypeAdapter
from pydantic import ValidationError as PydanticValidationError
from structlog.testing import capture_logs

from app.api.v1.endpoints import project_protocol as pp
from app.core.error_handler import AppError
from app.schemas.protocol import (
    ProtocolClash,
    ProtocolDocument,
    ProtocolFieldsWrite,
    ProtocolRead,
    ProtocolRefusalCode,
    ProtocolRestore,
    ProtocolSave,
    ProtocolSearchSave,
    ProtocolStrategyChangedError,
    ProtocolTypeConfirm,
    ProtocolVersionDetail,
    ProtocolVersionPage,
    ProtocolVersionRead,
)
from app.schemas.protocol_facts import ProtocolCriteriaWrite
from app.schemas.protocol_mark import ProtocolMarkRequest, ProtocolMarks
from app.services.exports.protocol.docx_file import Text
from app.services.protocol_facts_service import facts_of
from app.services.protocol_page_service import ProtocolConflictError
from app.services.protocol_word_service import WordFile
from app.services.search.strategy import StrategyChangedError

#: The handlers without ``@limiter.limit``'s wrapper, which refuses a non-starlette request.
_handler = pp.read_project_protocol.__wrapped__
_save_handler = pp.save_project_protocol.__wrapped__
_list_handler = pp.list_protocol_versions.__wrapped__
_detail_handler = pp.read_protocol_version.__wrapped__
_restore_handler = pp.restore_protocol_version.__wrapped__
_facts_handler = pp.read_protocol_facts.__wrapped__
_criteria_handler = pp.set_protocol_criteria.__wrapped__
_confirm_handler = pp.confirm_protocol_review_type.__wrapped__
_mark_handler = pp.mark_project_protocol.__wrapped__
_search_handler = pp.save_protocol_search.__wrapped__

_FACTS = facts_of({}, version=None, revision=1, history=[])


def _page(can_edit: bool) -> ProtocolRead:
    return ProtocolRead(
        document=ProtocolDocument(),
        version=None,
        base_version=1,
        revision=0,
        can_edit=can_edit,
        is_empty=True,
        is_unstarted=True,
        ai_fields=[],
        labels={},
        preview=None,
        needs=[],
        screening_began_at=None,
        review_type_chosen=False,
        more_slots=[],
        marks=ProtocolMarks(last=None, final=None, can_withdraw=False),
        word=False,
    )


_DETAIL = ProtocolVersionDetail(
    version=ProtocolVersionRead(
        number=1,
        origin="baseline",
        author_id=None,
        author_name=None,
        author_is_member=False,
        agent_connection_id=None,
        agent_name=None,
        note=None,
        restored_from=None,
        protocol_revision=1,
        changed_fields=[],
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    ),
    document=ProtocolDocument(),
    changes=[],
)


@pytest.fixture
def collaborators(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    ns = SimpleNamespace(
        manager=AsyncMock(return_value=True),
        read=AsyncMock(side_effect=lambda _db, _pid, *, can_edit: _page(can_edit)),
        save=AsyncMock(return_value=_page(True)),
        versions=AsyncMock(
            return_value=ProtocolVersionPage(
                items=[], next_before=None, screening_began_at=None, marks=[]
            )
        ),
        detail=AsyncMock(return_value=_DETAIL),
        restore=AsyncMock(return_value=_page(True)),
        confirm=AsyncMock(return_value=_page(True)),
        facts=AsyncMock(return_value=_FACTS),
        set_criteria=AsyncMock(return_value=_FACTS),
        mark=AsyncMock(return_value=None),
        save_search=AsyncMock(return_value=_page(True)),
        db=SimpleNamespace(commit=AsyncMock()),
    )
    monkeypatch.setattr(pp, "versions_with_marks", ns.versions)
    monkeypatch.setattr(pp, "version_detail", ns.detail)
    monkeypatch.setattr(pp, "restore_version", ns.restore)
    monkeypatch.setattr(pp, "is_project_manager", ns.manager)
    monkeypatch.setattr(pp, "read_protocol", ns.read)
    monkeypatch.setattr(pp, "save_protocol", ns.save)
    monkeypatch.setattr(pp, "protocol_facts", ns.facts)
    monkeypatch.setattr(pp, "set_criteria", ns.set_criteria)
    monkeypatch.setattr(pp, "confirm_review_type", ns.confirm)
    monkeypatch.setattr(pp, "mark_protocol", ns.mark)
    monkeypatch.setattr(pp, "save_to_protocol", ns.save_search)
    return ns


@pytest.mark.asyncio
@pytest.mark.parametrize("is_manager", [True, False])
async def test_can_edit_follows_the_manager_role(
    collaborators: SimpleNamespace, is_manager: bool
) -> None:
    collaborators.manager.return_value = is_manager
    project_id, user = uuid4(), uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t1"))

    response = await _handler(project_id, request, collaborators.db, user)

    collaborators.manager.assert_awaited_once_with(collaborators.db, project_id, user)
    collaborators.read.assert_awaited_once_with(collaborators.db, project_id, can_edit=is_manager)
    assert response.ok is True
    assert response.data.can_edit is is_manager
    assert response.trace_id == "t1"
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_save_passes_the_caller_and_commits_once(collaborators: SimpleNamespace) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolSave(
        base_version=3,
        fields=ProtocolFieldsWrite(review_title="A"),
        note="  first  ",
        keep=[ProtocolClash(key="review_title", current="X")],
    )
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t2"))

    response = await _save_handler(project_id, body, request, collaborators.db, user)

    collaborators.save.assert_awaited_once_with(
        collaborators.db,
        project_id,
        user_id=user,
        base_version=3,
        fields=body.fields,
        note=body.note,
        keep=body.keep,
    )
    collaborators.db.commit.assert_awaited_once()
    assert response.ok is True
    assert response.data == _page(True)
    assert response.trace_id == "t2"


@pytest.mark.asyncio
async def test_a_conflict_is_neither_committed_nor_swallowed(
    collaborators: SimpleNamespace,
) -> None:
    clash = ProtocolClash(key="review_title", current="A")
    collaborators.save.side_effect = ProtocolConflictError(
        code=ProtocolRefusalCode.FIELD_CLASH, base_version=2, clashes=[clash]
    )
    body = ProtocolSave(base_version=1, fields=ProtocolFieldsWrite(review_title="B"))
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t3"))

    with pytest.raises(ProtocolConflictError) as raised:
        await _save_handler(uuid4(), body, request, collaborators.db, uuid4())

    assert raised.value.status_code == 409
    assert raised.value.code == "FIELD_CLASH"
    assert raised.value.details == {
        "base_version": 2,
        "clashes": [{"key": "review_title", "current": "A"}],
    }
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_list_passes_the_paging_and_does_not_commit(
    collaborators: SimpleNamespace,
) -> None:
    project_id = uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t4"))

    response = await _list_handler(project_id, request, collaborators.db, 7, 5)

    collaborators.versions.assert_awaited_once_with(collaborators.db, project_id, before=7, limit=5)
    assert response.ok is True
    assert response.data.items == []
    assert response.trace_id == "t4"
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_version_detail_passes_the_number_and_does_not_commit(
    collaborators: SimpleNamespace,
) -> None:
    project_id = uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t5"))

    response = await _detail_handler(project_id, request, collaborators.db, 3)

    collaborators.detail.assert_awaited_once_with(collaborators.db, project_id, 3)
    assert response.data == _DETAIL
    assert response.trace_id == "t5"
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_restore_passes_the_caller_and_commits_once(
    collaborators: SimpleNamespace,
) -> None:
    project_id, user = uuid4(), uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t6"))

    response = await _restore_handler(
        project_id, request, ProtocolRestore(base_version=4), collaborators.db, 2, user
    )

    collaborators.restore.assert_awaited_once_with(
        collaborators.db, project_id, number=2, user_id=user, base_version=4
    )
    collaborators.db.commit.assert_awaited_once()
    assert response.data == _page(True)
    assert response.trace_id == "t6"


@pytest.mark.asyncio
async def test_a_refused_restore_is_not_committed(collaborators: SimpleNamespace) -> None:
    collaborators.restore.side_effect = ProtocolConflictError(
        code=ProtocolRefusalCode.STALE_VERSION, base_version=5, clashes=[]
    )
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t7"))

    with pytest.raises(ProtocolConflictError):
        await _restore_handler(
            uuid4(), request, ProtocolRestore(base_version=4), collaborators.db, 1, uuid4()
        )

    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("version", [None, 3, "final"])
async def test_the_facts_pass_the_version_and_do_not_commit(
    collaborators: SimpleNamespace, version: int | str | None
) -> None:
    project_id = uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t8"))

    response = await _facts_handler(project_id, request, collaborators.db, version)

    collaborators.facts.assert_awaited_once_with(collaborators.db, project_id, at=version)
    assert response.data == _FACTS
    assert response.trace_id == "t8"
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_criteria_pass_the_caller_and_commit_once(
    collaborators: SimpleNamespace,
) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolCriteriaWrite(include=["Adults"])
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t9"))

    response = await _criteria_handler(project_id, body, request, collaborators.db, user)

    collaborators.set_criteria.assert_awaited_once_with(
        collaborators.db, project_id, body, user_id=user
    )
    collaborators.db.commit.assert_awaited_once()
    assert response.data == _FACTS
    assert response.trace_id == "t9"


@pytest.mark.asyncio
async def test_refused_criteria_are_not_committed(collaborators: SimpleNamespace) -> None:
    refusal = AppError(code="PROTOCOL_HAS_CRITERIA", message="x", status_code=409)
    collaborators.set_criteria.side_effect = refusal
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t10"))

    with pytest.raises(AppError) as raised:
        await _criteria_handler(
            uuid4(), ProtocolCriteriaWrite(include=["A"]), request, collaborators.db, uuid4()
        )

    assert raised.value is refusal
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_confirm_passes_the_manager_and_the_type_and_commits_once(
    collaborators: SimpleNamespace,
) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolTypeConfirm(review_type="diagnostic")
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t11"))

    response = await _confirm_handler(project_id, body, request, collaborators.db, user)

    collaborators.confirm.assert_awaited_once_with(
        collaborators.db, project_id, user_id=user, seen="diagnostic"
    )
    collaborators.db.commit.assert_awaited_once()
    assert response.data == _page(True)
    assert response.trace_id == "t11"


@pytest.mark.asyncio
async def test_a_mark_passes_the_caller_and_the_body_and_commits_once(
    collaborators: SimpleNamespace,
) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolMarkRequest(kind="final", base_version=3, last_mark=None)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t12"))

    response = await _mark_handler(project_id, body, request, collaborators.db, user)

    collaborators.mark.assert_awaited_once_with(
        collaborators.db, project_id, author_id=user, body=body
    )
    collaborators.read.assert_awaited_once_with(collaborators.db, project_id, can_edit=True)
    collaborators.db.commit.assert_awaited_once()
    assert response.data == _page(True)
    assert response.trace_id == "t12"


@pytest.mark.asyncio
async def test_a_refused_mark_is_not_committed(collaborators: SimpleNamespace) -> None:
    refusal = AppError(code="PROTOCOL_CHANGED", message="x", status_code=409)
    collaborators.mark.side_effect = refusal
    body = ProtocolMarkRequest(kind="withdrawn", base_version=3, last_mark=1)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t13"))

    with pytest.raises(AppError) as raised:
        await _mark_handler(uuid4(), body, request, collaborators.db, uuid4())

    assert raised.value is refusal
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("refused", [False, True], ids=["saved", "refused"])
async def test_save_protocol_search_handler(collaborators: SimpleNamespace, refused: bool) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolSearchSave(base_version=3, fields=ProtocolFieldsWrite(), strategy_version=2)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t14"))

    if refused:
        refusal = AppError(code="STRATEGY_CHANGED", message="x", status_code=409)
        collaborators.save_search.side_effect = refusal
        with pytest.raises(AppError) as raised:
            await _search_handler(project_id, body, request, collaborators.db, user)
        assert raised.value is refusal
        collaborators.db.commit.assert_not_awaited()
    else:
        response = await _search_handler(project_id, body, request, collaborators.db, user)
        assert response.data == _page(True)
        assert response.trace_id == "t14"
        collaborators.db.commit.assert_awaited_once()
    collaborators.save_search.assert_awaited_once_with(
        collaborators.db, project_id, user_id=user, body=body
    )


_word_handler = pp.download_protocol_word.__wrapped__
_MARKER = "zz-word-marker"


def _word(version: int | None) -> WordFile:
    name = "protocol.docx" if version is None else f"protocol-v{version}.docx"
    blocks = (Text(_MARKER, label="Population"),)
    return WordFile(title=_MARKER, blocks=blocks, filename=name, version=version)


@pytest.mark.asyncio
@pytest.mark.parametrize(("version", "name"), [(14, "protocol-v14.docx"), (None, "protocol.docx")])
async def test_the_word_route_commits_before_it_renders(
    version: int | None, name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    db = SimpleNamespace(commit=AsyncMock(side_effect=lambda: calls.append("commit")))
    read = AsyncMock(return_value=_word(version))
    monkeypatch.setattr(pp, "protocol_word", read)

    def fake_render(*_args: object, **_kwargs: object) -> bytes:
        calls.append("render")
        return b"bytes"

    monkeypatch.setattr(pp, "render", fake_render)
    project_id = uuid4()

    response = await _word_handler(project_id, SimpleNamespace(), db)

    assert calls == ["commit", "render"]
    assert read.await_args.args == (db, project_id)
    assert response.body == b"bytes"
    assert response.media_type == (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-disposition"] == f'attachment; filename="{name}"'


@pytest.mark.asyncio
async def test_nothing_of_the_text_is_logged_or_traced(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(pp, "protocol_word", AsyncMock(return_value=_word(3)))
    db = SimpleNamespace(commit=AsyncMock())
    project_id = uuid4()

    with capture_logs() as logs:
        response = await _word_handler(project_id, SimpleNamespace(), db)

    [line] = [entry for entry in logs if entry["event"] == "protocol_word_made"]
    assert set(line) == {"event", "log_level", "project_id", "version", "bytes", "ms"}
    assert (line["project_id"], line["version"]) == (str(project_id), 3)
    assert line["bytes"] == len(response.body)
    assert _MARKER not in repr(logs) + caplog.text + repr(response.headers)


def test_every_409_of_the_search_save_fits_its_declared_model() -> None:
    [route] = [r for r in pp.router.routes if getattr(r, "name", "") == "save_protocol_search"]
    declared = TypeAdapter(route.responses[409]["model"])  # type: ignore[attr-defined]
    changed = StrategyChangedError()
    typed = ProtocolConflictError(
        code=ProtocolRefusalCode.STRATEGY_TEXT_TYPED, base_version=2, clashes=[]
    )

    def read(error: AppError) -> Any:
        sent = {"code": error.code, "message": error.message, "details": error.details}
        return declared.validate_python({"ok": False, "error": sent}).error

    assert isinstance(read(changed), ProtocolStrategyChangedError)
    assert read(typed).details.base_version == 2
    with pytest.raises(PydanticValidationError):
        declared.validate_python(
            {"ok": False, "error": {"code": "FIELD_CLASH", "message": "x", "details": None}}
        )
