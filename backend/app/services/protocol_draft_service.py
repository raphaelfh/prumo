"""Start an AI draft of the protocol, read its state, close one that was never queued.

``start_draft`` is flush-only and never kicks the worker: the endpoint commits first. The
role guard and the engine choice (``protocol_draft_engine.draft_engine``) run in the
endpoint, which hands this service the engine. The text is private: it reaches the draft
row and, on the state read, its author; never a log line or an error.

A draft on the deployment's key takes one of its author's uses, in the start's own
transaction. The locks are always the project row, then the person (``protocol_draft_uses``),
so two starts never wait for each other. The person's old uses go last, so none is locked
while the start still waits for something.

The state read has two sides. The author keeps their own draft that gave back nothing
(failed, nothing, or past its deadline) for ``TEXT_KEPT_FOR``, whatever happened since,
until they start another. Questions asked of the author, by their draft or by the one a
failed draft was chosen from, stay with the idea until the protocol is saved; a save of
the search part alone is not one for them. The idea stays ``TEXT_KEPT_FOR`` from that
save. Everybody else sees only the project's latest draft, never a text or a question. A
running one, a suggestion included, shows that it runs and whose it is; an ended one shows
only until the protocol is saved again, and never if it was a suggestion or ended with
questions.

While another question is offered (``again_basis``), the state says so in ``again``, with
the idea and the newest suggestions: both live there only, and the text of a suggestion or
a redraw is given back once the offer ends, and not while a draft runs.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from uuid import UUID

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError
from app.core.integrity import violates_constraint
from app.core.logging import get_logger
from app.llm.catalog import find_entry
from app.llm.prompts import protocol_draft as prompt
from app.llm.prompts import protocol_question as question_prompt
from app.repositories.project_repository import ProjectRepository
from app.repositories.protocol_draft_repository import (
    TEXT_KEPT_FOR,
    AskedDraft,
    LatestDraft,
    ProtocolDraftRepository,
)
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.common import ApiErrorCode
from app.schemas.protocol_draft import (
    DraftErrorCode,
    DraftKind,
    EngineProblem,
    ProtocolDraftAgain,
    ProtocolDraftAsk,
    ProtocolDraftChoice,
    ProtocolDraftEngine,
    ProtocolDraftRead,
    ProtocolDraftState,
)
from app.services.ai_job import engine_problem
from app.services.llm_connection_service import ConnectionUnavailableError, MissingCredentialError
from app.services.llm_engine_service import EngineRetiredError
from app.services.profile_names import profile_names
from app.services.protocol_draft_again import RefusedAgain, again_basis
from app.services.protocol_draft_engine import DraftEngine, draft_engine
from app.services.protocol_draft_fields import source_of
from app.services.protocol_draft_uses import limit_of, locked_full_until
from app.services.protocol_fields import SEARCH_KEYS
from app.services.protocol_version_service import latest_version_number, saved_after
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError

#: How long a draft may wait for a worker before it counts as stopped.
QUEUE_SECONDS = 300

logger = get_logger(__name__)


def _already_running() -> AppError:
    return AppError(
        code=ApiErrorCode.PROTOCOL_DRAFT_ACTIVE,
        message="A draft is already running for this project.",
        status_code=409,
    )


def _limit_reached(until: datetime) -> AppError:
    return AppError(
        code=ApiErrorCode.PROTOCOL_DRAFT_LIMIT,
        message="You have used today's AI drafts.",
        status_code=429,
        details={"limit_until": until.isoformat()},
    )


def _question_limit_reached(until: datetime) -> AppError:
    return AppError(
        code=ApiErrorCode.PROTOCOL_QUESTION_LIMIT,
        message="You have used today's question suggestions.",
        status_code=429,
        details={"limit_until": until.isoformat()},
    )


_REFUSED_AGAIN: Mapping[RefusedAgain, str] = {
    "DRAFTED_AGAIN": "The protocol was drafted again since.",
    "QUESTION_CHANGED": "The review question changed since the draft.",
    "SCREENING_BEGUN": "Screening has begun.",
    "PROTOCOL_FINAL": "The protocol is marked as final.",
}


def _not_offered(why: RefusedAgain) -> AppError:
    return AppError(code=ApiErrorCode(why), message=_REFUSED_AGAIN[why], status_code=409)


def _questions_gone() -> NotFoundError:
    return NotFoundError("Questions", message="Those questions are no longer there.")


async def owned_asked_draft(
    db: AsyncSession, project_id: UUID, draft_id: UUID, *, user_id: UUID
) -> AskedDraft:
    """The guard of a draft id a client sends: ``user_id``'s draft of the project that
    ended ``asked``. Missing, foreign, another person's and not asked are one answer."""
    asked = await ProtocolDraftRepository(db).asked(project_id, draft_id, created_by=user_id)
    if asked is None:
        raise _questions_gone()
    return asked


async def _seen_version(db: AsyncSession, project_id: UUID) -> int:
    return await latest_version_number(db, project_id) or 0


async def start_draft(
    db: AsyncSession,
    project_id: UUID,
    *,
    user_id: UUID,
    request_id: UUID,
    text: str | None,
    engine: DraftEngine,
    kind: DraftKind = "draft",
    choice: ProtocolDraftChoice | None = None,
    again: UUID | None = None,
) -> UUID | None:
    """One open draft for the project, to be queued (flush only). It takes ``text``, already
    cleaned, or ``choice``: then it drafts from the idea that was asked and the question
    chosen from it. ``again``: the idea draft it reconsiders; it starts only while that is
    offered (``again_basis``), and may then replace idea text.

    A ``suggest`` start takes no draft use and is refused only while its author has no
    question use left; the run takes that one.

    The same request again makes no other: it answers with its draft while that one still
    waits for a worker, as its message may be lost, and with ``None`` once a worker took it
    or it is over. A draft queued twice runs once: a worker takes it once.
    """
    # The project row first: it orders two starts, and it is the writer's lock order.
    if await ProjectRepository(db).lock_for_update(project_id) is None:
        raise NotFoundError("Project")
    drafts = ProtocolDraftRepository(db)
    made = await drafts.latest(project_id, created_by=user_id, request_id=request_id)
    if made is not None:
        waits = made.draft.claimed_at is None and made.draft.outcome is None and not made.expired
        return made.draft.id if waits else None
    # After the repeat: its answer never depends on the offer or the choice still being there.
    if again is not None:
        basis = await again_basis(db, project_id, user_id=user_id, draft_id=again)
        if isinstance(basis, str):
            raise _not_offered(basis)
    stored_choice = None
    if choice is not None:
        asked = await owned_asked_draft(db, project_id, choice.draft_id, user_id=user_id)
        if choice.index >= len(asked.candidates):
            raise _questions_gone()
        text = asked.input_text
        stored_choice = {
            "draft_id": str(asked.id),
            "index": choice.index,
            "candidate": asked.candidates[choice.index].model_dump(mode="json"),
        }
    assert text is not None  # the request model takes exactly one of text and choice
    seen = await _seen_version(db, project_id)
    found = await drafts.latest(project_id)
    if found is not None and found.draft.outcome is None:
        if not found.expired:
            raise _already_running()
        await drafts.finish(
            project_id, found.draft.id, outcome="failed", error_code="STOPPED", seen_version=seen
        )
    # A draft expires in the queue, so one that nobody would take is refused at once.
    if not await queue_health.worker_alive():
        raise QueueUnavailableError
    uses = ProtocolDraftUseRepository(db)
    suggesting = kind == "suggest"
    if engine.deployment_key:
        until = await locked_full_until(db, user_id, kind="question" if suggesting else "draft")
        if until is not None:
            raise _question_limit_reached(until) if suggesting else _limit_reached(until)
    # A choice was asked as an idea, however long it is.
    source = "idea" if choice is not None else source_of(text)
    try:
        draft = await drafts.add(
            project_id=project_id,
            created_by=user_id,
            request_id=request_id,
            source=source,
            input_text=text,
            engine=engine.target.model_dump(mode="json"),
            # A suggestion's row holds no system prompt: a worker that does not know the
            # kind would draft it, and stops at the missing one before any call.
            prompt={"name": question_prompt.NAME, "version": question_prompt.SUGGEST_VERSION}
            if suggesting
            else {
                "name": prompt.NAME,
                "version": prompt.VERSION,
                "system_prompt": prompt.system_prompt(source, chosen=choice is not None),
            },
            deployment_key=engine.deployment_key,
            seen_version=seen,
            queue_seconds=QUEUE_SECONDS,
            kind=kind,
            choice=stored_choice,
            may_replace=again is not None,
        )
    except DBAPIError as error:
        # The database's error quotes the row, text included: it goes no further.
        if isinstance(error, IntegrityError) and violates_constraint(
            error, "uq_protocol_drafts_one_open"
        ):
            raise _already_running() from None
        logger.error(
            "protocol_draft_insert_failed",
            project_id=str(project_id),
            error_type=type(error).__name__,
        )
        raise AppError(
            code=ApiErrorCode.UNEXPECTED_ERROR,
            message="The draft could not be saved.",
            status_code=500,
        ) from None
    if engine.deployment_key and not suggesting:
        await uses.add(user_id, draft.id, kind="draft")
    return draft.id


async def _engine(
    db: AsyncSession, project_id: UUID, user_id: UUID
) -> tuple[ProtocolDraftEngine | None, EngineProblem | None, datetime | None, bool]:
    """What the caller's next draft runs on, why it cannot start now, until when if only
    time helps, and whether it runs on the deployment's key."""
    try:
        engine = await draft_engine(db, project_id=project_id, user_id=user_id)
    except (MissingCredentialError, EngineRetiredError, ConnectionUnavailableError) as error:
        return None, engine_problem(error), None, False
    entry = find_entry(engine.target.provider, engine.target.model)
    shown = ProtocolDraftEngine(
        model=entry.label if entry else engine.target.model,
        daily_limit=limit_of("draft") if engine.deployment_key else None,
    )
    if engine.deployment_key:
        until = await ProtocolDraftUseRepository(db).full_until(
            user_id, limit_of("draft"), kind="draft"
        )
        if until is not None:
            return shown, "PROTOCOL_DRAFT_LIMIT", until, engine.deployment_key
    return shown, None, None, engine.deployment_key


def _status(found: LatestDraft) -> tuple[str, DraftErrorCode | str | None]:
    """The status and error code a reader sees."""
    if found.draft.outcome is not None:
        return found.draft.outcome, found.draft.error_code
    # Past its deadline it is over for the reader, before anything writes that.
    return ("failed", "STOPPED") if found.expired else ("running", None)


def _redraws(found: LatestDraft) -> bool:
    """A suggestion or a redraw: a step of "try another question"."""
    return found.draft.kind == "suggest" or found.draft.may_replace


def _gave_nothing(found: LatestDraft) -> bool:
    return _status(found)[0] in ("failed", "nothing")


@dataclass(frozen=True, slots=True)
class _Left:
    """What an author's ended draft still holds for them: the idea, and perhaps questions."""

    ask: ProtocolDraftAsk | None


async def _left(
    db: AsyncSession, project_id: UUID, found: LatestDraft, user_id: UUID
) -> _Left | None:
    """What ``user_id``'s own ended draft still holds for them; ``None``: nothing.

    Questions stand while nothing outside the search part was saved after them, however old
    they are; their ``version`` is then the latest one. The save that ends them starts
    ``TEXT_KEPT_FOR`` for the idea; a draft that gave back nothing also keeps it that long
    past its own deadline. So does a suggestion, whose questions are never held here: they
    are in ``again``.
    """
    if found.draft.created_by != user_id:
        return None
    asked_id: UUID | None
    if _status(found)[0] == "asked" and found.draft.kind == "suggest":
        asked_id, kept = None, found.recent
    elif _status(found)[0] == "asked":
        asked_id, kept = found.draft.id, False
    elif _gave_nothing(found):
        asked_id, kept = found.chosen_from, found.recent
    else:
        return None
    asked = None
    if asked_id is not None:
        asked = await ProtocolDraftRepository(db).asked(project_id, asked_id, created_by=user_id)
    if asked is not None and asked.kind != "suggest":
        # Read before the saves are looked for: a save that lands between is past it.
        latest = await _seen_version(db, project_id)
        # ``seen_version`` was set under the project lock: a later version that changed
        # something outside the search part is a save.
        fresh = await saved_after(
            db, project_id, asked.seen_version, within=TEXT_KEPT_FOR, outside=SEARCH_KEYS
        )
        if fresh is None:
            return _Left(
                ProtocolDraftAsk(draft_id=asked.id, candidates=asked.candidates, version=latest)
            )
        kept = kept or fresh
    return _Left(None) if kept else None


async def _read(
    db: AsyncSession,
    project_id: UUID,
    found: LatestDraft,
    user_id: UUID,
    left: _Left | None,
    *,
    withheld: bool,
) -> ProtocolDraftRead:
    """``withheld``: the text of a suggestion or a redraw is not given back now."""
    draft = found.draft
    status, error_code = _status(found)
    mine = draft.created_by == user_id
    names = await profile_names(db, {draft.created_by})
    input_text = None
    if mine and not (withheld and _redraws(found)) and (left is not None or _gave_nothing(found)):
        input_text = await ProtocolDraftRepository(db).input_text(project_id, draft.id)
    return ProtocolDraftRead.model_validate(
        {
            "id": draft.id,
            "request_id": draft.request_id if mine else None,
            "status": status,
            "kind": draft.kind,
            "reading": mine
            and status == "running"
            and draft.kind == "ask"
            and draft.source == "idea"
            and found.unasked,
            "source": draft.source,
            "mine": mine,
            "author_name": names.get(draft.created_by),
            "created_at": draft.created_at,
            "error_code": error_code,
            "version": draft.seen_version if status == "done" else None,
            "filled": draft.filled,
            "skipped": [
                {"key": item["key"], "reason": item.get("reason")} for item in found.skipped
            ],
            "input_text": input_text,
            "ask": left.ask if left else None,
            # A suggestion's row may replace too, and writes nothing.
            "replaces": draft.may_replace and draft.kind != "suggest",
            # Stored on a redraw that changed nothing too, where there is nothing to check.
            "kept_fields": found.kept if mine and status == "done" else [],
        }
    )


async def _is_news(
    db: AsyncSession, project_id: UUID, found: LatestDraft, user_id: UUID, left: _Left | None
) -> bool:
    """Whether the project's latest draft is still shown to this caller."""
    status = _status(found)[0]
    if status == "running" or left is not None:
        return True
    # Their own with nothing left, and questions or suggestions that are not the caller's:
    # nothing to show.
    if (
        status == "asked"
        or found.draft.kind == "suggest"
        or (found.draft.created_by == user_id and _gave_nothing(found))
    ):
        return False
    return found.draft.seen_version >= await _seen_version(db, project_id)


async def _again(
    db: AsyncSession,
    project_id: UUID,
    latest: LatestDraft | None,
    *,
    user_id: UUID,
    deployment_key: bool,
) -> ProtocolDraftAgain | None:
    """What the caller may reconsider now. The cheap answers come first: a page polls this."""
    if latest is None:
        return None
    # A running draft ends the offer, but their own suggestion: the panel waits for it.
    own_suggestion = latest.draft.kind == "suggest" and latest.draft.created_by == user_id
    if _status(latest)[0] == "running" and not own_suggestion:
        return None
    basis = await again_basis(db, project_id, user_id=user_id, draft_id=None)
    if isinstance(basis, str):
        return None
    assert basis.state.latest is not None  # an idea draft wrote a version
    drafts = ProtocolDraftRepository(db)
    suggested = await drafts.suggested(project_id, created_by=user_id, after=basis.draft.created_at)
    until = None
    if deployment_key:
        until = await ProtocolDraftUseRepository(db).full_until(
            user_id, limit_of("question"), kind="question"
        )
    return ProtocolDraftAgain(
        draft_id=basis.draft.id,
        version=basis.state.latest.number,
        idea=await drafts.idea_again(project_id, created_by=user_id, basis=basis.draft),
        ask=suggested,
        questions_until=until,
    )


async def draft_state(
    db: AsyncSession, project_id: UUID, *, user_id: UUID, request_id: UUID | None = None
) -> ProtocolDraftState:
    """What the caller sees: why they could not start, the latest draft, their unused text.

    ``request_id``: the answer to a start. It always shows the draft that request made, as
    ``kept`` when it is no longer the one shown.
    """
    drafts = ProtocolDraftRepository(db)
    latest = await drafts.latest(project_id)
    engine, problem, until, deployment_key = await _engine(db, project_id, user_id)
    again = await _again(db, project_id, latest, user_id=user_id, deployment_key=deployment_key)
    # While another question is offered, the idea of its steps lives in ``again`` alone. A
    # running draft only suspends the offer: whether it ends shows when that draft does.
    withheld = again is not None or (latest is not None and _status(latest)[0] == "running")
    read = partial(_read, db, project_id, user_id=user_id, withheld=withheld)
    draft = kept = None
    if latest is not None:
        left = await _left(db, project_id, latest, user_id)
        if await _is_news(db, project_id, latest, user_id, left):
            draft = await read(found=latest, left=left)
        if latest.draft.created_by != user_id:
            own = await drafts.latest(project_id, created_by=user_id)
            if own is not None:
                left = await _left(db, project_id, own, user_id)
                if left is not None:
                    kept = await read(found=own, left=left)
    if request_id is not None and (draft is None or draft.request_id != request_id):
        made = await drafts.latest(project_id, created_by=user_id, request_id=request_id)
        if made is not None:
            left = await _left(db, project_id, made, user_id)
            kept = await read(found=made, left=left)
    return ProtocolDraftState(
        asks=True,
        engine_problem=problem,
        engine=engine,
        limit_until=until,
        draft=draft,
        kept=kept,
        again=again,
    )


async def close_unqueued(db: AsyncSession, project_id: UUID, draft_id: UUID) -> bool:
    """The enqueue failed: the draft stops and gives its use back. False when a worker already
    took it (flush only)."""
    closed = await ProtocolDraftRepository(db).finish(
        project_id,
        draft_id,
        outcome="failed",
        error_code="STOPPED",
        seen_version=await _seen_version(db, project_id),
        unclaimed=True,
    )
    if closed:
        await ProtocolDraftUseRepository(db).remove_draft_use(draft_id)
    return closed
