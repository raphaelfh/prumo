"""The LLM engine is frozen ONCE per attempt and every delivery reuses it.

``run_section_extraction_task`` retries up to 3 times with the SAME payload,
and the model is not in that payload, so the attempt holds the engine: a retry
must not follow a changed setting, and a person's new request must.

The run names the engine of its last attempt at
``run.results["provenance"]["engine"]``, which only the server writes.
``run.parameters`` is client-writable — a project reviewer can hand-write it —
so it can never hold provenance.

Only the model is faked (``RecordedLlm``) and ``build_model`` — the one
place the engine and its credentials reach the wire — records what it was
handed; the run row, the attempt and the provenance merge are real Postgres.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm import verify
from app.llm.extractor import LlmUsage
from app.models.extraction import ExtractionRun
from app.models.extraction_attempt import ExtractionAttempt
from app.schemas.extraction import SectionExtractionRequest
from app.schemas.llm_target import LlmTarget
from app.services.ai_extraction import _pipeline as wire
from app.services.engine_credentials import EngineCredentials
from app.services.llm_connection_service import KeyScope
from app.services.run_engine_freeze import (
    build_proposal_engine,
)
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.ai_extraction import (
    extraction,
    kickoff,
    request,
    seed_article_text,
)

#: Stands in for real key material. It must never reach the run row.
_SECRET_KEY = "sk-must-never-be-recorded"

#: What the tests treat as "the setting changed under a retry".
_OTHER_PROVIDER = "anthropic"
_OTHER_MODEL = "claude-sonnet-5"


#: The canned answer: one field, found with a null value — the real
#: provenance merge runs without needing evidence anchors or the judge.
_ANSWER = {
    "sample_size": {
        "value": None,
        "confidence": 0.0,
        "reasoning": "not reported",
        "status": "found",
    }
}


def _llm(*, fields: dict[str, Any] | None = None, verify_ok: bool = True) -> RecordedLlm:
    """The model: extraction costs 1+1 tokens, a verify pass 3+2 and confirms
    every proposal — or, with ``verify_ok=False``, fails (the verifier then
    degrades to fast BY DESIGN, so a verified test must assert it ran)."""
    return RecordedLlm(
        fields=fields or _ANSWER,
        verdicts={"sample_size": "confirmed"},
        usage=LlmUsage(prompt_tokens=1, completion_tokens=1),
        usages={verify.NAME: LlmUsage(prompt_tokens=3, completion_tokens=2)},
        fail={} if verify_ok else {verify.NAME: RuntimeError("verify flaked")},
    )


def _stub_llm_seams(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """Record every model construction; return the (provider, model) log.

    ``build_model`` is the single place the engine reaches the wire, so its
    arguments are the ground truth for "which engine actually ran".
    """
    calls: list[tuple[str, str]] = []

    def _fake_build_model(provider: str, model_name: str, **_kw: Any) -> MagicMock:
        calls.append((provider, model_name))
        return MagicMock()

    monkeypatch.setattr(wire, "build_model", _fake_build_model)
    return calls


async def _proposal_values(db: AsyncSession, run_id: UUID) -> list[dict[str, Any]]:
    """Every ``proposed_value`` bag written for *run_id*."""
    rows = await db.execute(
        text("SELECT proposed_value FROM public.extraction_proposal_records WHERE run_id = :rid"),
        {"rid": str(run_id)},
    )
    return list(rows.scalars().all())


async def _run_with_verified_project_engine(db: AsyncSession) -> ExtractionRun:
    """A fresh EXTRACT-stage run that executes Verified on the env-default pair.

    Set on the PROJECT engine, not written onto the run: a kickoff re-pins
    from the manager's choice, so a hand-written run pin would be overwritten
    by the first attempt and these tests would pass while running Fast.
    """
    await engine_setup.set_project_engine(
        db, settings.LLM_PROVIDER, settings.LLM_DEFAULT_MODEL, mode="verified"
    )
    return await engine_setup.run_in_extract(db)


def _request(run: ExtractionRun) -> SectionExtractionRequest:
    return request(entity_type_id=SEED.primary_entity_type, run_id=run.id)


async def _extract_once(
    db: AsyncSession,
    run: ExtractionRun,
    *,
    key_scope: KeyScope | None = None,
    llm: RecordedLlm | None = None,
    attempt: ExtractionAttempt | None = None,
) -> RecordedLlm:
    """One delivery against ``run``: of a request made now, or — with
    ``attempt`` — of that attempt (a second one is a RETRY). Returns the
    model fake it ran on."""
    llm = llm or _llm()
    await seed_article_text(db, "ARTICLE BODY")
    await extraction(
        db,
        llm,
        attempt_id=attempt.id if attempt is not None else None,
        credentials=EngineCredentials(
            api_key=_SECRET_KEY,
            key_scope=key_scope,
            base_url=None,
            connection_id=None,
            output_mode=None,
        ),
    ).run_from_request(_request(run))
    return llm


def _section_provenance(run: ExtractionRun, entity_type_id: UUID) -> dict[str, Any]:
    """One section's provenance snapshot off the run row."""
    provenance = (run.results or {}).get("provenance") or {}
    return (provenance.get("sections") or {}).get(str(entity_type_id)) or {}


@pytest.mark.asyncio
async def test_fresh_run_resolves_engine_from_settings_and_persists_it(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A run with no engine recorded resolves from settings and stores it."""
    calls = _stub_llm_seams(monkeypatch)
    run = await engine_setup.run_in_extract(db_session)

    await _extract_once(db_session, run)
    await db_session.refresh(run)

    assert engine_setup.pinned_engine_of(run) == {
        "provider": settings.LLM_PROVIDER,
        "model": settings.LLM_DEFAULT_MODEL,
        "mode_requested": "fast",
        "mode_executed": "fast",
        "connection_id": None,
        "deviation": False,
    }, f"engine not frozen on the run: results={run.results}"
    assert calls, "build_model was never called — the stub is not wired"
    assert calls[0] == (settings.LLM_PROVIDER, settings.LLM_DEFAULT_MODEL)


@pytest.mark.asyncio
async def test_retry_after_settings_change_keeps_the_first_engine(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One delivery runs, the setting changes, a retry re-enters with the same
    payload: it must run the attempt's engine, not the new setting."""
    calls = _stub_llm_seams(monkeypatch)
    original_provider = settings.LLM_PROVIDER
    original_model = settings.LLM_DEFAULT_MODEL

    run = await engine_setup.run_in_extract(db_session)
    attempt = await kickoff(db_session, _request(run))
    await _extract_once(db_session, run, attempt=attempt)

    # The setting changes between the two deliveries.
    monkeypatch.setattr(settings, "LLM_PROVIDER", _OTHER_PROVIDER)
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", _OTHER_MODEL)
    calls.clear()

    await _extract_once(db_session, run, attempt=attempt)
    await db_session.refresh(run)

    assert calls, "the retry never reached build_model"
    assert calls == [(original_provider, original_model)] * len(calls), (
        f"attempt 2 ran a different engine than attempt 1: {calls}"
    )
    assert engine_setup.pinned_engine_of(run) == {
        "provider": original_provider,
        "model": original_model,
        "mode_requested": "fast",
        "mode_executed": "fast",
        "connection_id": None,
        "deviation": False,
    }


@pytest.mark.asyncio
async def test_fresh_run_freezes_the_project_engine(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C1b: a project WITH ``llm_engine`` set freezes THAT pair, not the env
    default — asserted on the run row AND on what reached ``build_model``.
    Without this, the #609 regression guard stops guarding the real path."""
    calls = _stub_llm_seams(monkeypatch)
    await engine_setup.set_project_engine(db_session, "openai", "gpt-5.6-terra")
    run = await engine_setup.run_in_extract(db_session)

    await _extract_once(db_session, run)
    await db_session.refresh(run)

    assert engine_setup.pinned_engine_of(run) == {
        "provider": "openai",
        "model": "gpt-5.6-terra",
        "mode_requested": "fast",
        "mode_executed": "fast",
        "connection_id": None,
        "deviation": False,
    }, f"the project engine was not frozen: results={run.results}"
    assert calls, "build_model was never called — the stub is not wired"
    assert calls == [("openai", "gpt-5.6-terra")] * len(calls)


@pytest.mark.asyncio
async def test_retry_after_set_for_project_flip_keeps_attempt_1_pair(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A manager flips the PROJECT engine between two deliveries of one
    attempt: the retry must stay on the attempt's frozen pair."""
    calls = _stub_llm_seams(monkeypatch)
    await engine_setup.set_project_engine(db_session, "openai", "gpt-5.6-terra")
    run = await engine_setup.run_in_extract(db_session)
    attempt = await kickoff(db_session, _request(run))
    await _extract_once(db_session, run, attempt=attempt)

    await engine_setup.set_project_engine(db_session, "anthropic", "claude-haiku-4-5")
    calls.clear()

    await _extract_once(db_session, run, attempt=attempt)
    await db_session.refresh(run)

    assert calls, "attempt 2 never reached build_model"
    assert calls == [("openai", "gpt-5.6-terra")] * len(calls), (
        f"attempt 2 followed the flipped project engine: {calls}"
    )
    assert engine_setup.pinned_engine_of(run) == {
        "provider": "openai",
        "model": "gpt-5.6-terra",
        "mode_requested": "fast",
        "mode_executed": "fast",
        "connection_id": None,
        "deviation": False,
    }


@pytest.mark.asyncio
async def test_human_kickoff_after_project_flip_runs_the_new_engine(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A manager's new model must reach the extraction.

    The manager picks a different model in the engine popover after a first
    request, and clicks an AI control on that SAME run. The second request is
    an attempt of its own: it runs the NEW pair, and the run names it.
    """
    calls = _stub_llm_seams(monkeypatch)
    await engine_setup.set_project_engine(db_session, "openai", "gpt-5.6-terra")
    run = await engine_setup.run_in_extract(db_session)
    await _extract_once(db_session, run)

    await engine_setup.set_project_engine(db_session, "anthropic", "claude-haiku-4-5")
    calls.clear()

    await _extract_once(db_session, run)
    await db_session.refresh(run)

    assert calls, "the second kickoff never reached build_model"
    assert calls == [("anthropic", "claude-haiku-4-5")] * len(calls), (
        f"the manager's new model never reached the extraction: {calls}"
    )
    assert engine_setup.pinned_engine_of(run) == {
        "provider": "anthropic",
        "model": "claude-haiku-4-5",
        "mode_requested": "fast",
        "mode_executed": "fast",
        "connection_id": None,
        "deviation": False,
    }, f"the run was not re-pinned to the new engine: results={run.results}"


@pytest.mark.asyncio
async def test_section_provenance_records_the_frozen_provider(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Provenance must report what ran, not a later re-read of ``settings``:
    provenance that can lie is worse than none (§5.2)."""
    _stub_llm_seams(monkeypatch)
    original_provider = settings.LLM_PROVIDER
    original_model = settings.LLM_DEFAULT_MODEL

    run = await engine_setup.run_in_extract(db_session)
    attempt = await kickoff(db_session, _request(run))

    # The env var moves before the delivery — the snapshot must not follow it.
    monkeypatch.setattr(settings, "LLM_PROVIDER", _OTHER_PROVIDER)
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", _OTHER_MODEL)
    await _extract_once(db_session, run, attempt=attempt)
    await db_session.refresh(run)

    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot, f"no section provenance was written: results={run.results}"
    assert snapshot["provider"] == original_provider
    assert snapshot["model"] == original_model


@pytest.mark.asyncio
async def test_provenance_records_the_key_scope_and_never_the_key(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """§5.2 wants to know WHOSE key paid, and must never store the key.

    ``get_key_for_provider`` used to return a bare string, so both branches —
    the reviewer's own stored key and prumo's shared one — looked identical to
    the caller and no run could say which one it ran on. The scope now travels
    beside the key; only the scope is recorded.

    The second assertion is the one that matters if this ever regresses: the
    whole run row is searched for the key material, not just the field we
    expect it in.
    """
    _stub_llm_seams(monkeypatch)
    run = await engine_setup.run_in_extract(db_session)

    await _extract_once(db_session, run, key_scope=KeyScope.USER_BYOK)
    await db_session.refresh(run)

    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot.get("key_scope") == KeyScope.USER_BYOK.value

    assert _SECRET_KEY not in json.dumps(run.results or {}), (
        "key material reached the run row — provenance must carry the scope only"
    )


@pytest.mark.asyncio
async def test_provenance_key_scope_is_null_when_the_caller_did_not_resolve_one(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unknown scope is recorded as null, never guessed.

    Only the caller knows which lookup branch won, so a service built without
    one must not invent ``global_service`` — a wrong attribution is worse than
    an absent one when the record is what an auditor reads.
    """
    _stub_llm_seams(monkeypatch)
    run = await engine_setup.run_in_extract(db_session)

    await _extract_once(db_session, run)
    await db_session.refresh(run)

    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot, "no section provenance was written"
    assert snapshot.get("key_scope") is None


# ---------------------------------------------------------------------------
# Verified mode — the verify pass + the section snapshot's execution truth.
# Execution truth lives ONLY in provenance.sections[et_id] (design 3): the
# frozen engine dict's mode fields are a request-echo, never an execution
# claim. Verified is set up via the run PIN (LlmTarget's bare-str modes);
# the stored-project path lands with the T3 widening.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_verified_pin_runs_verify_and_annotates_proposals(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A run pinned to Verified gets the second pass: the verifier runs once
    for the section, verdict annotations land on the proposal rows, the
    SECTION snapshot records verified/2, and the verify usage sums into the
    section token totals."""
    _stub_llm_seams(monkeypatch)
    run = await _run_with_verified_project_engine(db_session)

    llm = await _extract_once(db_session, run)
    verify_log = llm.prompts(verify.NAME)
    await db_session.refresh(run)

    assert len(verify_log) == 1, "the verifier must run exactly once per section"
    # F6a: the verify prompt grounds in the entity's human LABEL, not the name.
    assert 'ENTITY: "Participants"' in verify_log[0]
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_requested"] == "verified"
    assert snapshot["mode_executed"] == "verified"
    assert snapshot["passes"] == 2
    # extract (1+1) + verify (3+2): the verify usage is IN the run's totals.
    assert snapshot["tokens"] == {"prompt": 4, "completion": 3, "total": 7}
    values = await _proposal_values(db_session, run.id)
    assert values, "no proposal rows were written"
    assert all(pv.get("verification") == {"verdict": "confirmed"} for pv in values), (
        f"verdict annotation missing on proposal rows: {values}"
    )


@pytest.mark.asyncio
async def test_fresh_run_freezes_the_stored_verified_mode(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T3: a project whose STORED engine says verified freezes that mode into
    the engine dict (exact dict — a request-echo) and the section snapshot
    records the executed verify pass."""
    _stub_llm_seams(monkeypatch)
    await engine_setup.set_project_engine(db_session, "openai", "gpt-5.6-terra", mode="verified")
    run = await engine_setup.run_in_extract(db_session)

    llm = await _extract_once(db_session, run)
    verify_log = llm.prompts(verify.NAME)
    await db_session.refresh(run)

    assert engine_setup.pinned_engine_of(run) == {
        "provider": "openai",
        "model": "gpt-5.6-terra",
        "mode_requested": "verified",
        "mode_executed": "verified",
        "connection_id": None,
        "deviation": False,
    }, f"the stored verified mode was not frozen: results={run.results}"
    assert len(verify_log) == 1
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_executed"] == "verified"
    assert snapshot["passes"] == 2


@pytest.mark.asyncio
async def test_verified_pin_verify_failure_degrades_to_fast(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Design 3: the verify pass degrades, honestly recorded — proposals land
    UNANNOTATED and the section snapshot says mode_executed fast, passes 1,
    while mode_requested still records the ask."""
    _stub_llm_seams(monkeypatch)
    run = await _run_with_verified_project_engine(db_session)

    llm = await _extract_once(db_session, run, llm=_llm(verify_ok=False))
    verify_log = llm.prompts(verify.NAME)
    await db_session.refresh(run)

    assert len(verify_log) == 1
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_requested"] == "verified"
    assert snapshot["mode_executed"] == "fast"
    assert snapshot["passes"] == 1
    # No verify tokens on the degrade path — extract usage only.
    assert snapshot["tokens"] == {"prompt": 1, "completion": 1, "total": 2}
    values = await _proposal_values(db_session, run.id)
    assert values, "no proposal rows were written"
    assert all("verification" not in pv for pv in values), (
        f"a flaked verify must leave proposals unannotated: {values}"
    )


@pytest.mark.asyncio
async def test_fast_run_never_calls_the_verifier(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fast project: the verify seam is NEVER reached (must-not-be-called
    guard) and the section snapshot records fast/1."""
    _stub_llm_seams(monkeypatch)
    run = await engine_setup.run_in_extract(db_session)

    llm = await _extract_once(db_session, run)
    verify_log = llm.prompts(verify.NAME)
    await db_session.refresh(run)

    assert verify_log == [], f"the verifier ran on a fast project: {verify_log}"
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_requested"] == "fast"
    assert snapshot["mode_executed"] == "fast"
    assert snapshot["passes"] == 1


@pytest.mark.asyncio
async def test_verified_no_info_proposal_carries_no_verification_key(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No-info proposals are NOT verified — there is no value to check. F5:
    an all-no-info section never invokes the verifier at all, and its
    snapshot says verified/1 — ``passes`` counts LLM passes that RAN, and
    "nothing needed verifying" is not a degrade."""
    _stub_llm_seams(monkeypatch)
    run = await _run_with_verified_project_engine(db_session)

    llm = await _extract_once(
        db_session,
        run,
        llm=_llm(
            fields={
                "sample_size": {"value": None, "reasoning": "not stated", "status": "not_found"}
            }
        ),
    )
    verify_log = llm.prompts(verify.NAME)
    await db_session.refresh(run)

    # Zero found fields -> the verify pass is skipped BEFORE any call.
    assert verify_log == [], f"the verifier ran on an all-no-info section: {verify_log}"
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_requested"] == "verified"
    assert snapshot["mode_executed"] == "verified"
    assert snapshot["passes"] == 1
    # Zero verify tokens — extract usage only.
    assert snapshot["tokens"] == {"prompt": 1, "completion": 1, "total": 2}
    values = await _proposal_values(db_session, run.id)
    assert values == [{"value": None, "absent_reason": "no_information"}]


@pytest.mark.asyncio
async def test_verified_qa_run_skips_the_verifier(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """F4: the verify prompt judges whether the TEXT states a value —
    inapplicable to evaluative QA judgments, which would draw systematic
    amber chips on legitimate assessments. A ``quality_assessment`` run on a
    verified engine skips the pass: verifier never called, proposals
    unannotated, snapshot says requested-verified / executed-fast / 1 pass,
    under the DISTINCT ``verify_skipped_qa_kind`` log (never confusable
    with a flake)."""
    from structlog.testing import capture_logs

    _stub_llm_seams(monkeypatch)
    # Flip the TEMPLATE to the QA kind BEFORE the run exists: create_run
    # derives run.kind from the template, and the composite FK
    # fk_extraction_runs_template_kind_coherence forbids flipping either
    # side once the pair is referenced.
    await db_session.execute(
        text(
            "UPDATE public.project_extraction_templates "
            "SET kind = 'quality_assessment' WHERE id = :tid"
        ),
        {"tid": str(SEED.primary_template)},
    )
    run = await _run_with_verified_project_engine(db_session)
    assert run.kind == "quality_assessment", "the run must derive the QA kind"

    with capture_logs() as entries:
        llm = await _extract_once(db_session, run)
    await db_session.refresh(run)
    verify_log = llm.prompts(verify.NAME)

    assert verify_log == [], f"the verifier ran on a QA run: {verify_log}"
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_requested"] == "verified"
    assert snapshot["mode_executed"] == "fast"
    assert snapshot["passes"] == 1
    values = await _proposal_values(db_session, run.id)
    assert values, "no proposal rows were written"
    assert all("verification" not in pv for pv in values)
    assert any(e["event"] == "verify_skipped_qa_kind" for e in entries), (
        "the QA skip must be logged under its own event, distinct from a flake"
    )


async def _provenance_by_value(db: AsyncSession, run_id: UUID) -> dict[Any, dict[str, Any] | None]:
    """Each proposal's OWN engine record, keyed by the value that proposal holds.

    Deliberately NOT ordered by ``created_at``: it defaults to ``now()``, which is
    the TRANSACTION start time, so same-transaction inserts tie and the order
    collapses to a random-UUID tiebreak. The value is the stable identity here.
    """
    rows = (
        await db.execute(
            text(
                "SELECT proposed_value, provenance FROM public.extraction_proposal_records "
                "WHERE run_id = :rid"
            ),
            {"rid": str(run_id)},
        )
    ).all()
    return {(pv or {}).get("value"): prov for pv, prov in rows}


async def _proposal_provenances(db: AsyncSession, run_id: UUID) -> list[dict[str, Any] | None]:
    """Every proposal's OWN engine record on a run (unordered)."""
    rows = (
        await db.execute(
            text("SELECT provenance FROM public.extraction_proposal_records WHERE run_id = :rid"),
            {"rid": str(run_id)},
        )
    ).scalars()
    return list(rows)


@pytest.mark.asyncio
async def test_each_proposal_keeps_its_own_execution_record(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Slice 0a: re-extracting a section must not relabel the older version.

    The section snapshot is LAST-WRITE-WINS, so before 0a the run held exactly
    one execution record per (run, entity_type) and every version of that
    coordinate rendered with it. A verify pass that DEGRADES on attempt 1 and
    SUCCEEDS on attempt 2 therefore rewrote attempt 1's history: its proposal
    was retroactively shown as verified/2.

    Per-proposal provenance makes each version carry its own truth. The section
    snapshot legitimately keeps only the latest — that is its job.
    """
    _stub_llm_seams(monkeypatch)
    # Attempt 1: the verifier fails and degrades, so the run executes fast/1
    # even though verified was requested.
    run = await _run_with_verified_project_engine(db_session)
    await _extract_once(db_session, run, llm=_llm(verify_ok=False))

    # Attempt 2: a genuinely different value (so it appends rather than hitting
    # the idempotent early return) and a verify pass that succeeds.
    await _extract_once(
        db_session,
        run,
        llm=_llm(fields={"sample_size": {"value": 412, "confidence": 0.9, "reasoning": "table 2"}}),
    )

    by_value = await _provenance_by_value(db_session, run.id)
    assert len(by_value) == 2, f"expected two appended versions, got: {by_value}"
    # Identify each version by the value it holds, never by insertion order.
    first, second = by_value[None], by_value[412]
    assert first is not None and second is not None

    # THE POINT: attempt 1 still reports the degrade it actually ran.
    assert first["mode_executed"] == "fast", first
    assert first["passes"] == 1, first
    assert second["mode_executed"] == "verified", second
    assert second["passes"] == 2, second

    # Both requested verified, and both name the run's pinned engine.
    assert first["mode_requested"] == "verified"
    assert second["mode_requested"] == "verified"
    assert first["provider"] == second["provider"] == settings.LLM_PROVIDER

    # The section snapshot is last-write-wins by design and holds only the latest.
    await db_session.refresh(run)
    snapshot = _section_provenance(run, SEED.primary_entity_type)
    assert snapshot["mode_executed"] == "verified"

    # Identity is never copied onto a proposal row — it stays run-level, where
    # the blind-review scrub can reach it.
    assert "ran_by_user_id" not in first
    assert "ran_by_user_id" not in second
    assert snapshot["ran_by_user_id"] == str(SEED.primary_profile)


@pytest.mark.asyncio
async def test_ai_proposals_always_record_an_engine(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bound the legacy fallback: a proposal written when an LLM ran is never NULL.

    Without this, the read-side fallback to the section snapshot would silently
    absorb any future regression in the write-path threading, and a missing
    engine would read as "legacy" forever instead of as a bug.
    """
    _stub_llm_seams(monkeypatch)
    run = await _run_with_verified_project_engine(db_session)
    await _extract_once(db_session, run)

    provenances = await _proposal_provenances(db_session, run.id)
    assert provenances, "the extraction must have written at least one proposal"
    assert all(p is not None for p in provenances), provenances
    assert all(p and p.get("model") for p in provenances), provenances


def test_legacy_shared_endpoint_key_scope_is_read_through_untouched() -> None:
    """§7.4: the retired ``shared_endpoint`` provenance value is never
    enum-parsed on read — it passes through ``build_proposal_engine`` as the
    string it was stored as, and ``KeyScope`` has no member for it."""
    snapshot = {"key_scope": "shared_endpoint", "mode_requested": "fast", "mode_executed": "fast"}
    engine = LlmTarget.model_validate(
        {
            "provider": "openai_compatible",
            "model": "m",
            "endpoint_id": "x",
            "key_scope": "shared_endpoint",
        }
    )
    assert engine.connection_id is None
    proposal = build_proposal_engine(snapshot, engine)
    assert proposal is not None and proposal["key_scope"] == "shared_endpoint"
    assert proposal["connection_id"] is None and "endpoint_id" not in proposal
    assert "shared_endpoint" not in {member.value for member in KeyScope}
