"""An attempt's frozen engine + provenance snapshot helpers.

Shared by ``app.services.ai_extraction`` and the worker tasks. The engine is
frozen on the attempt; the run names the engine of its last attempt at
``run.results["provenance"]["engine"]`` (server-only; ``run.parameters`` is
client-writable and must never hold provenance).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.adapters import timeout_for
from app.llm.extractor import OUTPUT_RETRIES_DEFAULT, LlmUsage, recorded_settings
from app.schemas.llm_target import LlmTarget
from app.schemas.prompt_composition import PromptComposition

if TYPE_CHECKING:
    from app.services.llm_connection_service import KeyScope


def build_proposal_engine(
    snapshot: dict[str, Any] | None, engine: LlmTarget
) -> dict[str, Any] | None:
    """Engine identity for ONE proposal row — how THIS value was produced.

    Derived from the section snapshot rather than rebuilt, so the per-row record
    and the run record can never disagree about how the call executed. ``None``
    when no snapshot exists (no LLM ran), which reads as "unattributed".

    Deliberately NOT the snapshot itself. That record is per-section and
    LAST-WRITE-WINS, and its first key is ``ran_by_user_id``. Two consequences
    make it the wrong thing to store on a proposal: it is relabelled whenever the
    section is re-extracted, so an older version would inherit a newer run's
    execution record; and the blind-review scrub only walks dicts read from
    ``extraction_runs.results``, so a proposal row carrying identity would never
    be visited by it and would hand a peer's user id to a blind reviewer.

    Identity is therefore excluded at the WRITE — the guarantee is "never
    stored", not "scrubbed on read" — along with ``prompt_composition`` (which
    would duplicate the full rendered prompt on every row) and ``tokens`` (a
    per-section LLM-call fact that would be a lie per field). Those keep flowing
    from the run snapshot, which readers merge underneath this.

    ``connection_id`` is recorded here and nowhere else: ``build_run_provenance``
    does not capture it, so host-connection runs otherwise carry no engine
    identity beyond a bare model string. ``deviation`` rides along so a reader
    can tell a pin that departed from the project default apart from one that
    followed it.
    """
    if snapshot is None:
        return None
    return {
        "provider": engine.provider,
        "model": engine.model,
        "connection_id": engine.connection_id,
        "deviation": engine.deviation,
        "key_scope": snapshot.get("key_scope"),
        "mode_requested": snapshot.get("mode_requested"),
        "mode_executed": snapshot.get("mode_executed"),
        "passes": snapshot.get("passes", 1),
    }


def build_run_provenance(
    *,
    ran_by_user_id: str,
    engine: LlmTarget,
    key_scope: KeyScope | None,
    prompt_name: str,
    prompt_version: str,
    usage: LlmUsage | None = None,
    prompt_composition: PromptComposition | None = None,
    mode_requested: str | None = None,
    mode_executed: str | None = None,
    passes: int = 1,
) -> dict[str, Any]:
    """Per-section snapshot of how a section's suggestions were generated.

    Engine, key scope and params come from the run-frozen target and the
    single-source extractor constants, so a later ``settings`` change cannot
    rewrite what this run reports. The key itself is never recorded (§5.2).

    ``mode_requested``/``mode_executed``/``passes`` are this section's
    execution truth (§5 design 3): a verify-pass failure records
    ``mode_executed: "fast", passes: 1`` while ``mode_requested`` keeps the
    ask. They default off the engine (a request-echo) and ``passes=1`` so
    legacy callers keep working; the Verified glue passes the real outcome.
    """
    snapshot: dict[str, Any] = {
        "ran_by_user_id": ran_by_user_id,
        "provider": engine.provider,
        "model": engine.model,
        "key_scope": key_scope.value if key_scope is not None else None,
        "strategy": prompt_name,
        "prompt_version": prompt_version,
        "mode_requested": mode_requested if mode_requested is not None else engine.mode_requested,
        "mode_executed": mode_executed if mode_executed is not None else engine.mode_executed,
        "passes": passes,
        "params": {
            **recorded_settings(engine.provider, engine.model),
            "output_retries": OUTPUT_RETRIES_DEFAULT,
            "timeout_seconds": timeout_for(engine.provider, engine.model),
        },
    }
    if usage is not None:
        snapshot["tokens"] = {
            "prompt": usage.prompt_tokens,
            "completion": usage.completion_tokens,
            "total": usage.total_tokens,
        }
    if prompt_composition is not None:
        snapshot["prompt_composition"] = prompt_composition.model_dump()
    return snapshot


async def freeze_attempt_engine(
    db: AsyncSession, attempt_id: UUID, candidate: LlmTarget
) -> LlmTarget:
    """First writer wins; caller commits this BEFORE execution ownership."""
    from app.repositories.extraction_attempt_repository import ExtractionAttemptRepository

    attempt = await ExtractionAttemptRepository(db).lock(attempt_id)
    if attempt is None:
        raise ValueError(f"Attempt {attempt_id} not found")
    await db.refresh(attempt)
    if attempt.engine is None:
        attempt.engine = candidate.model_dump(mode="json")
        await db.flush()
    return LlmTarget.model_validate(attempt.engine)


async def read_attempt_engine(db: AsyncSession, attempt_id: UUID) -> LlmTarget:
    """Read-only under ownership: domain sessions must never update the attempt."""
    from app.models.extraction_attempt import ExtractionAttempt

    attempt = await db.get(ExtractionAttempt, attempt_id)
    if attempt is None or attempt.engine is None:
        raise ValueError(f"Attempt {attempt_id} has no frozen engine")
    return LlmTarget.model_validate(attempt.engine)


async def validate_attempt_engine(db: AsyncSession, target: LlmTarget, owner_id: UUID) -> None:
    """Retry keeps its target but current catalogue/connection access still applies."""
    from app.llm.catalog import find_entry
    from app.models.llm_connection import UserProjectEngine
    from app.services.llm_engine_service import EngineRetiredError, user_row_is_retired

    if target.connection_id is not None:
        row = UserProjectEngine(
            user_id=owner_id,
            provider=target.provider,
            model=target.model,
            connection_id=UUID(target.connection_id),
        )
        retired = await user_row_is_retired(db, row)
    else:
        retired = find_entry(target.provider, target.model) is None
    if retired:
        raise EngineRetiredError("This attempt's engine is no longer available. Pick a new engine.")
